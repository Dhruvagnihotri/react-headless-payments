// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentProvider } from '../PaymentProvider';
import { usePayments } from '../hooks/usePayments';
import { useBilling } from '../hooks/useBilling';
import type { PaymentContextValue } from '../PaymentContext';

const API = 'https://api.example.com';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const PRO_SUB = { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 'sub_1', is_subscribed: true };
const BOB_SUB = { plan_name: 'free', plan_status: 'active', stripe_subscription_id: null, is_subscribed: true };

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let ctx: PaymentContextValue;

/** Records what a child effect sees on every commit, tagged with the auth props of that render. */
type Seen = { tag: string; loading: boolean; plan: string | null; access: boolean };
function Recorder({ tag, seen }: { tag: string; seen: Seen[] }) {
  ctx = usePayments();
  const { subscriptionLoading, subscription, hasActiveAccess } = ctx;
  useEffect(() => {
    seen.push({ tag, loading: subscriptionLoading, plan: subscription?.plan_name ?? null, access: hasActiveAccess });
  });
  return null;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('auth transitions are visible in the same render', () => {
  it('sign-in: children never see "loaded, no access" before the fetch lands', async () => {
    const pending = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => pending.promise));
    const seen: Seen[] = [];
    const Tree = ({ authed }: { authed: boolean }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} isAuthenticated={authed}>
        <Recorder tag={authed ? 'in' : 'out'} seen={seen} />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree authed={false} />);
    rerender(<Tree authed />);
    await flush();
    // Every commit where the child knows the user is signed in, before the
    // response, must report loading.
    const signedIn = seen.filter((s) => s.tag === 'in');
    expect(signedIn.length).toBeGreaterThan(0);
    expect(signedIn.every((s) => s.loading)).toBe(true);

    await act(async () => { pending.resolve(json({ subscription: PRO_SUB })); });
    await waitFor(() => expect(ctx.hasActiveAccess).toBe(true));
    expect(ctx.subscriptionLoading).toBe(false);
  });

  it('logout and user switch: children never see the previous user subscription', async () => {
    const subs: Record<string, unknown> = { alice: PRO_SUB, bob: BOB_SUB };
    let current = 'alice';
    const bob = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => (current === 'bob' ? bob.promise : Promise.resolve(json({ subscription: subs[current] })))));
    const seen: Seen[] = [];
    const Tree = ({ user }: { user: string | null }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} autoFetchOnMount userKey={user}>
        <Recorder tag={user ?? 'none'} seen={seen} />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree user="alice" />);
    await waitFor(() => expect(ctx.hasActiveAccess).toBe(true));

    current = 'bob';
    rerender(<Tree user="bob" />);
    await flush();
    const bobCommits = seen.filter((s) => s.tag === 'bob');
    expect(bobCommits.length).toBeGreaterThan(0);
    expect(bobCommits.every((s) => s.plan === null && !s.access)).toBe(true);
    await act(async () => { bob.resolve(json({ subscription: BOB_SUB })); });
    await waitFor(() => expect(ctx.subscription?.plan_name).toBe('free'));

    rerender(<Tree user={null} />);
    await flush();
    expect(seen.filter((s) => s.tag === 'none').every((s) => s.plan === null)).toBe(true);
  });

  it('userKey={user?.id}: a value going back to undefined clears (logout), undefined -> value fetches', async () => {
    const fetchMock = vi.fn(async () => json({ subscription: PRO_SUB }));
    vi.stubGlobal('fetch', fetchMock);
    const Tree = ({ id }: { id?: number }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} userKey={id}>
        <Recorder tag="x" seen={[]} />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree />);
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(<Tree id={7} />);
    await waitFor(() => expect(ctx.hasActiveAccess).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    rerender(<Tree />);
    expect(ctx.subscription).toBeNull();
    await flush();
    expect(ctx.subscription).toBeNull();
    expect(ctx.hasActiveAccess).toBe(false);
  });

  it('fetches once when isAuthenticated flips true before userKey resolves, and clears loading immediately on logout', async () => {
    const firstFetch = deferred<Response>();
    const fetchMock = vi.fn(() => firstFetch.promise);
    vi.stubGlobal('fetch', fetchMock);
    const seen: Seen[] = [];
    const Tree = ({ authed, id }: { authed: boolean; id?: number | null }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} isAuthenticated={authed} userKey={id ?? null} autoFetchOnMount={false}>
        <Recorder tag={`${authed}:${id ?? 'null'}`} seen={seen} />
      </PaymentProvider>
    );

    const { rerender } = render(<Tree authed={false} id={null} />);
    expect(fetchMock).not.toHaveBeenCalled();

    // Render 1: isAuthenticated flips true while userKey is still null.
    rerender(<Tree authed={true} id={null} />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Render 2: userKey resolves for that same sign-in -> must NOT double-fetch.
    rerender(<Tree authed={true} id={7} />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Mid-fetch logout must clear visible subscriptionLoading on the same render.
    rerender(<Tree authed={false} id={null} />);
    const outCommits = seen.filter((s) => s.tag === 'false:null').slice(1);
    expect(outCommits.some((s) => s.loading === false)).toBe(true);
    expect(ctx.subscriptionLoading).toBe(false);

    // Cleanly settle the deferred promise and test userKey change while signed out.
    await act(async () => { firstFetch.resolve(json({ subscription: PRO_SUB })); });
    rerender(<Tree authed={false} id={8} />);
    expect(seen.filter((s) => s.tag === 'false:8').every((s) => !s.loading)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('handlers passed straight to onClick (1.5.x had no arguments)', () => {
  function withLocation(run: (assign: ReturnType<typeof vi.fn>) => Promise<void>) {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, origin: 'https://app.example.com', set href(v: string) { assign(v); } },
    });
    return run(assign).finally(() => {
      Object.defineProperty(window, 'location', { configurable: true, value: original });
    });
  }

  it('openBillingPortal(event) and openPortal(event) use the configured return URL', () =>
    withLocation(async (assign) => {
      const bodies: any[] = [];
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return json({ url: 'https://billing.stripe.com/p/1' });
      }));
      let billing!: ReturnType<typeof useBilling>;
      function Probe() {
        ctx = usePayments();
        billing = useBilling();
        return null;
      }
      render(
        <PaymentProvider config={{ apiBaseUrl: API, portalUrl: '/account', navigationTimeoutMs: 1 }} authTokenGetter={() => 'tok'}>
          <Probe />
        </PaymentProvider>
      );
      const click = new MouseEvent('click') as any;
      await act(async () => { await billing.openBillingPortal(click); });
      await act(async () => { await ctx.openPortal(click); });
      expect(bodies).toEqual([
        { return_url: 'https://app.example.com/account' },
        { return_url: 'https://app.example.com/account' },
      ]);
      expect(assign).toHaveBeenCalledTimes(2);
      expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/1');
    }));

  it('cancelSubscription(event) cancels at period end', async () => {
    const calls: { path: string; body?: any }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname.replace('/api/payments', '');
      calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return path === '/cancel' ? json({ message: 'ok' }) : json({ subscription: PRO_SUB });
    }));
    const onCancel = vi.fn();
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} onCancel={onCancel}>
        <Recorder tag="x" seen={[]} />
      </PaymentProvider>
    );
    await act(async () => { await ctx.cancelSubscription(new MouseEvent('click') as any); });
    expect(calls[0]).toEqual({ path: '/cancel', body: { at_period_end: true } });
    expect(onCancel).toHaveBeenCalledWith({ atPeriodEnd: true });
  });
});
