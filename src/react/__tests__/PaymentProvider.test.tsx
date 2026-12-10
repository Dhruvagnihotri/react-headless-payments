// @vitest-environment jsdom
import React, { StrictMode } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentProvider } from '../PaymentProvider';
import { usePayments } from '../hooks/usePayments';
import { useCheckout } from '../hooks/useCheckout';
import type { PaymentContextValue } from '../PaymentContext';

const PLANS = {
  free: { name: 'Free', price: 0, currency: 'usd', interval: 'month', features: [] },
  pro: { name: 'Pro', price: 799, currency: 'usd', interval: 'month', features: ['export'], limits: { files: 10, api: -1 } },
  business: { name: 'Business', price: 1999, currency: 'usd', interval: 'month', features: ['export', 'sso'] },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

let ctx: PaymentContextValue;
function Probe() {
  ctx = usePayments();
  return null;
}

function routeFetch(handlers: Record<string, () => Promise<Response> | Response>) {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: string) => {
    const path = new URL(url).pathname.replace('/api/payments', '');
    calls.push(path);
    const handler = handlers[path];
    if (!handler) return json({ error: 'not mocked' }, 404);
    return handler();
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, calls };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PaymentProvider', () => {
  it('normalizes the plan map so feature/limit/upgrade helpers work, and gates on access not recurrence', async () => {
    routeFetch({
      '/plans': () => json({ plans: PLANS }),
      '/subscription': () => json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: null, is_subscribed: true } }),
    });
    render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'} autoFetchOnMount>
        <Probe />
      </PaymentProvider>
    );
    await waitFor(() => expect(ctx.plansLoading || ctx.subscriptionLoading).toBe(false));

    expect(ctx.plans.map((p) => p.id)).toEqual(['free', 'pro', 'business']);
    // Pass holder on a pre-0.3.0 backend: access yes, subscription no.
    expect(ctx.hasSubscription).toBe(false);
    expect(ctx.hasActiveAccess).toBe(true);
    expect(ctx.accessType).toBe('non_recurring');
    expect(ctx.subscription?.plan).toBe('pro');
    expect(ctx.hasFeature('export')).toBe(true);
    expect(ctx.hasFeature('sso')).toBe(false);
    expect(ctx.isWithinLimit('files', 9)).toBe(true);
    expect(ctx.isWithinLimit('files', 10)).toBe(false);
    expect(ctx.isWithinLimit('api', 1_000_000)).toBe(true);
    expect(ctx.canUpgrade('business')).toBe(true);
    expect(ctx.canUpgrade('free')).toBe(false);
  });

  it('does not rebuild the client or refetch when config/getter are inline literals', async () => {
    const { calls } = routeFetch({
      '/plans': () => json({ plans: PLANS }),
      '/subscription': () => json({ subscription: null }),
    });
    const Tree = ({ n }: { n: number }) => (
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'} autoFetchOnMount>
        <Probe />
        <span>{n}</span>
      </PaymentProvider>
    );
    const { rerender } = render(<Tree n={1} />);
    await waitFor(() => expect(calls.length).toBe(2));
    const firstRefresh = ctx.refreshSubscription;
    rerender(<Tree n={2} />);
    rerender(<Tree n={3} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual(['/plans', '/subscription']);
    expect(ctx.refreshSubscription).toBe(firstRefresh);
  });

  it('discards an in-flight subscription response after logout', async () => {
    const slow = deferred<Response>();
    let token: string | null = 'tok';
    routeFetch({ '/plans': () => json({ plans: {} }), '/subscription': () => slow.promise });
    const getter = () => token;
    const { rerender } = render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={getter} autoFetchOnMount>
        <Probe />
      </PaymentProvider>
    );
    token = null;
    rerender(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={getter} autoFetchOnMount>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => {
      slow.resolve(json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 'sub_prev' } }));
      await slow.promise;
    });
    expect(ctx.subscription).toBeNull();
    expect(ctx.hasSubscription).toBe(false);
  });

  it('a newer refresh wins over an older one that resolves later', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const queue = [first, second];
    routeFetch({ '/subscription': () => queue.shift()!.promise });
    render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'}>
        <Probe />
      </PaymentProvider>
    );
    let p1: Promise<void>, p2: Promise<void>;
    act(() => { p1 = ctx.refreshSubscription(); });
    act(() => { p2 = ctx.refreshSubscription(); });
    await act(async () => {
      second.resolve(json({ subscription: { plan_name: 'business', plan_status: 'active', stripe_subscription_id: 'sub_new' } }));
      await p2;
      first.resolve(json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 'sub_old' } }));
      await p1;
    });
    expect(ctx.subscription?.plan).toBe('business');
  });

  const jwt = (sub: string, n = 0) =>
    `${btoa(JSON.stringify({ alg: 'HS256' }))}.${btoa(JSON.stringify({ sub, n })).replace(/=+$/, '')}.sig`;

  it('keeps the subscription across re-renders with an inline getter and across token rotation', async () => {
    routeFetch({ '/subscription': () => json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 's' } }) });
    let token = jwt('user-1', 0);
    const Tree = ({ n }: { n: number }) => (
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => token}>
        <Probe />
        <span>{n}</span>
      </PaymentProvider>
    );
    const { rerender } = render(<Tree n={1} />);
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.hasSubscription).toBe(true);
    rerender(<Tree n={2} />);
    token = jwt('user-1', 1); // refreshed access token, same user
    rerender(<Tree n={3} />);
    expect(ctx.hasSubscription).toBe(true);
  });

  it('clears subscription when the token subject changes (user switch)', async () => {
    routeFetch({ '/subscription': () => json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 's' } }) });
    const onChange = vi.fn();
    let token = jwt('user-a');
    const getter = () => token;
    const Tree = ({ n }: { n: number }) => (
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={getter} onSubscriptionChange={onChange}>
        <Probe />
        <span>{n}</span>
      </PaymentProvider>
    );
    const { rerender } = render(<Tree n={1} />);
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.hasSubscription).toBe(true);
    token = jwt('user-b');
    rerender(<Tree n={2} />);
    expect(ctx.subscription).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('clears subscription when the userKey prop changes', async () => {
    routeFetch({ '/subscription': () => json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 's' } }) });
    const getter = () => 'opaque-token';
    const { rerender } = render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={getter} userKey={1}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.hasSubscription).toBe(true);
    rerender(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={getter} userKey={null}>
        <Probe />
      </PaymentProvider>
    );
    expect(ctx.subscription).toBeNull();
  });

  it('fires onSubscriptionChange once per change under StrictMode', async () => {
    routeFetch({ '/subscription': () => json({ subscription: { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 's' } }) });
    const onChange = vi.fn();
    render(
      <StrictMode>
        <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'} onSubscriptionChange={onChange}>
          <Probe />
        </PaymentProvider>
      </StrictMode>
    );
    await act(async () => { await ctx.refreshSubscription(); });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('createCheckout surfaces errors, resets hook loading, and sends the interval', async () => {
    const { fetchMock } = routeFetch({ '/checkout': () => json({ error: 'already_subscribed' }, 409) });
    let hook: ReturnType<typeof useCheckout>;
    const onError = vi.fn();
    function CheckoutProbe() {
      hook = useCheckout({ onError });
      return null;
    }
    render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'}>
        <CheckoutProbe />
      </PaymentProvider>
    );
    await act(async () => { await hook.createCheckout('pro', { billingInterval: 'year' }); });
    expect(hook!.loading).toBe(false);
    // Not the literal code any more (finding 9).
    expect(hook!.error).toBe('You already have an active subscription.');
    expect(onError).toHaveBeenCalledWith('You already have an active subscription.');
    const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
    expect(body.billing_interval).toBe('year');
    expect(body.trial_days).toBeUndefined();
  });

  it('createCheckout reports the checkout URL to the hook and redirects', async () => {
    routeFetch({ '/checkout': () => json({ url: 'https://checkout.stripe.com/c/abc' }) });
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, origin: 'https://app.example.com', set href(v: string) { assign(v); } },
    });
    let hook: ReturnType<typeof useCheckout>;
    const onSuccess = vi.fn();
    function CheckoutProbe() {
      hook = useCheckout({ onSuccess });
      return null;
    }
    try {
      render(
        <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'}>
          <CheckoutProbe />
        </PaymentProvider>
      );
      act(() => { void hook.createCheckout('pro'); });
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/abc'));
      expect(onSuccess).toHaveBeenCalledWith('https://checkout.stripe.com/c/abc');
      expect(hook!.loading).toBe(true); // held through navigation
      // Back button restores the page from the bfcache: loading settles.
      await act(async () => {
        const evt = new Event('pageshow') as any;
        evt.persisted = true;
        window.dispatchEvent(evt);
      });
      await waitFor(() => expect(hook!.loading).toBe(false));
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    }
  });

  it('refreshes subscription even when cancel fails', async () => {
    const { calls } = routeFetch({
      '/cancel': () => json({ error: 'No active subscription found' }, 400),
      '/subscription': () => json({ subscription: null }),
    });
    render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => {
      await expect(ctx.cancelSubscription()).rejects.toMatchObject({ statusCode: 400 });
    });
    expect(calls).toEqual(['/cancel', '/subscription']);
  });

  it('treats a 401 as signed out without logging an error', async () => {
    routeFetch({ '/subscription': () => json({ msg: 'Token has expired' }, 401) });
    render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.subscription).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('does not start in a loading state when autoFetchOnMount is false', () => {
    routeFetch({});
    render(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }}>
        <Probe />
      </PaymentProvider>
    );
    expect(ctx.plansLoading).toBe(false);
    expect(ctx.subscriptionLoading).toBe(false);
  });
});
