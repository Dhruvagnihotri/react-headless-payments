// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentProvider } from '../PaymentProvider';
import { usePayments } from '../hooks/usePayments';
import { useCheckout } from '../hooks/useCheckout';
import { useBilling } from '../hooks/useBilling';
import { useSubscription } from '../hooks/useSubscription';
import { useCheckoutStatus } from '../hooks/useCheckoutStatus';
import { navigateAndHold, stableStringify } from '../internal';
import type { PaymentContextValue } from '../PaymentContext';
import type { Plan, Subscription } from '../../core/types';

const API = 'https://api.example.com';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const PLANS = {
  free: { name: 'Free', price: 0, currency: 'usd', features: ['basic'], limits: { files: 3 } },
  pro: { name: 'Pro', price: 799, currency: 'usd', features: ['basic', 'export'], limits: { files: 100 } },
  pass: { name: 'Day pass', price: 299, currency: 'usd', mode: 'payment', access_days: 1, features: ['export'] },
};
const PRO_SUB = { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 'sub_1', is_subscribed: true };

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

type Handler = (init: RequestInit) => Promise<Response> | Response;
function routeFetch(handlers: Record<string, Handler>) {
  const calls: { path: string; init: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace('/api/payments', '');
    calls.push({ path, init });
    const handler = handlers[path];
    if (!handler) return json({ error: 'not mocked' }, 404);
    return handler(init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, calls, paths: () => calls.map((c) => c.path) };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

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

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('finding 1: fetch on sign-in', () => {
  it('userKey null -> value fetches the subscription even with autoFetchOnMount={false}', async () => {
    const { paths } = routeFetch({ '/subscription': () => json({ subscription: PRO_SUB }) });
    const Tree = ({ user }: { user: number | null }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => (user ? 'tok' : null)} autoFetchOnMount={false} userKey={user}>
        <Probe />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree user={null} />);
    await flush();
    expect(paths()).toEqual([]);
    rerender(<Tree user={7} />);
    await waitFor(() => expect(ctx.hasSubscription).toBe(true));
    expect(paths()).toEqual(['/subscription']);
  });

  it('userKey null -> value does not discard a fetch started at login', async () => {
    const slow = deferred<Response>();
    routeFetch({ '/subscription': () => slow.promise });
    const Tree = ({ user }: { user: number | null }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} userKey={user} autoFetchOnAuth={false}>
        <Probe />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree user={null} />);
    let pending!: Promise<void>;
    act(() => { pending = ctx.refreshSubscription(); });
    rerender(<Tree user={7} />);
    await act(async () => {
      slow.resolve(json({ subscription: PRO_SUB }));
      await pending;
    });
    expect(ctx.subscription?.plan).toBe('pro');
  });

  it('a sync token appearing after mount fetches (PDFCourt shape); autoFetchOnAuth={false} opts out', async () => {
    for (const autoFetchOnAuth of [true, false]) {
      const { paths } = routeFetch({ '/subscription': () => json({ subscription: PRO_SUB }) });
      let token: string | null = null;
      const getter = () => token;
      const Tree = ({ n }: { n: number }) => (
        <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={getter} autoFetchOnMount={false} autoFetchOnAuth={autoFetchOnAuth}>
          <Probe />
          <span>{n}</span>
        </PaymentProvider>
      );
      const { rerender, unmount } = render(<Tree n={1} />);
      token = 'tok';
      rerender(<Tree n={2} />);
      await flush();
      expect(paths()).toEqual(autoFetchOnAuth ? ['/subscription'] : []);
      unmount();
    }
  });

  it('userKey -> null clears; switching users clears then refetches', async () => {
    let n = 0;
    const subs = [PRO_SUB, { ...PRO_SUB, plan_name: 'business', stripe_subscription_id: 'sub_2' }];
    const { paths } = routeFetch({ '/subscription': () => json({ subscription: subs[n++] }) });
    const Tree = ({ user }: { user: string | null }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'opaque'} userKey={user}>
        <Probe />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree user="a" />);
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.subscription?.plan).toBe('pro');
    rerender(<Tree user="b" />);
    expect(ctx.subscription).toBeNull();
    await waitFor(() => expect(ctx.subscription?.plan).toBe('business'));
    rerender(<Tree user={null} />);
    expect(ctx.subscription).toBeNull();
    await flush();
    expect(paths()).toEqual(['/subscription', '/subscription']);
  });
});

describe('finding 2: cookie sessions and async getters', () => {
  it('isAuthenticated decides: true fetches with a null getter, false never fetches', async () => {
    const { calls, paths } = routeFetch({ '/subscription': () => json({ subscription: PRO_SUB }) });
    const Tree = ({ authed }: { authed: boolean }) => (
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => null} isAuthenticated={authed} autoFetchOnMount>
        <Probe />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree authed={false} />);
    await flush();
    expect(paths()).toEqual(['/plans']);
    expect(ctx.subscriptionLoading).toBe(false);
    rerender(<Tree authed />);
    await waitFor(() => expect(ctx.subscription?.plan).toBe('pro'));
    const subCall = calls.find((c) => c.path === '/subscription')!;
    expect((subCall.init.headers as any).Authorization).toBeUndefined();
    expect(subCall.init.credentials).toBe('include');
    // Sign out clears.
    rerender(<Tree authed={false} />);
    expect(ctx.subscription).toBeNull();
  });

  it('authMode="cookie" fetches without a token and treats a 401 as signed out', async () => {
    localStorage.setItem('auth_access_token', 'stale');
    try {
      const { calls } = routeFetch({ '/subscription': () => json({ msg: 'Missing cookie "access_token_cookie"' }, 401) });
      render(
        <PaymentProvider config={{ apiBaseUrl: API }} authMode="cookie">
          <Probe />
        </PaymentProvider>
      );
      await act(async () => { await ctx.refreshSubscription(); });
      expect(calls.map((c) => c.path)).toEqual(['/subscription']);
      expect((calls[0].init.headers as any).Authorization).toBeUndefined();
      expect(ctx.subscription).toBeNull();
      expect(console.error).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem('auth_access_token');
    }
  });

  it('supports an async token getter (react-headless-auth getAccessToken)', async () => {
    const { calls } = routeFetch({ '/subscription': () => json({ subscription: PRO_SUB }) });
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={async () => 'async-tok'} autoFetchOnMount>
        <Probe />
      </PaymentProvider>
    );
    await waitFor(() => expect(ctx.subscription?.plan).toBe('pro'));
    expect((calls.find((c) => c.path === '/subscription')!.init.headers as any).Authorization).toBe('Bearer async-tok');
  });

  it('an async getter resolving to null means signed out (no request)', async () => {
    const { paths } = routeFetch({});
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={async () => null}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshSubscription(); });
    expect(paths()).toEqual([]);
    expect(ctx.subscriptionLoading).toBe(false);
  });
});

describe('finding 5: config key', () => {
  it('stableStringify sorts nested keys and ignores function identity', () => {
    expect(stableStringify({ b: 1, a: { d: 1, c: 2 } })).toBe(stableStringify({ a: { c: 2, d: 1 }, b: 1 }));
    expect(stableStringify({ h: { 'X-Tenant': 'a' } })).not.toBe(stableStringify({ h: { 'X-Tenant': 'b' } }));
    expect(stableStringify({ fetch: () => 1 })).toBe(stableStringify({ fetch: () => 2 }));
  });

  it('a customHeaders change reaches the next request', async () => {
    const { calls } = routeFetch({ '/plans': () => json({ plans: {} }) });
    const Tree = ({ tenant }: { tenant: string }) => (
      <PaymentProvider config={{ apiBaseUrl: API, customHeaders: { 'X-Tenant': tenant } }}>
        <Probe />
      </PaymentProvider>
    );
    const { rerender } = render(<Tree tenant="a" />);
    await act(async () => { await ctx.refreshPlans(); });
    rerender(<Tree tenant="b" />);
    await act(async () => { await ctx.refreshPlans(); });
    expect(calls.map((c) => (c.init.headers as any)['X-Tenant'])).toEqual(['a', 'b']);
  });

  it('an inline fetch override is used without rebuilding the client', async () => {
    const custom = vi.fn(async () => json({ plans: {} }));
    const Tree = ({ n }: { n: number }) => (
      <PaymentProvider config={{ apiBaseUrl: API, fetch: (...args) => (custom as any)(...args) }}>
        <Probe />
        <span>{n}</span>
      </PaymentProvider>
    );
    const { rerender } = render(<Tree n={1} />);
    const first = ctx.refreshPlans;
    rerender(<Tree n={2} />);
    expect(ctx.refreshPlans).toBe(first);
    await act(async () => { await ctx.refreshPlans(); });
    expect(custom).toHaveBeenCalledTimes(1);
  });
});

describe('finding 6: gating on the effective plan', () => {
  async function mountWith(sub: unknown) {
    routeFetch({ '/plans': () => json({ plans: PLANS }), '/subscription': () => json({ subscription: sub }) });
    let hook!: ReturnType<typeof useSubscription>;
    function SubProbe() {
      hook = useSubscription();
      return null;
    }
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} autoFetchOnMount>
        <Probe />
        <SubProbe />
      </PaymentProvider>
    );
    await waitFor(() => expect(ctx.plansLoading || ctx.subscriptionLoading).toBe(false));
    return () => hook;
  }

  it('free users get the free plan features and limits', async () => {
    const hook = await mountWith({ plan_name: 'free', plan_status: 'active', stripe_subscription_id: null, is_subscribed: true });
    expect(ctx.hasActiveAccess).toBe(false);
    expect(ctx.effectivePlanId).toBe('free');
    expect(ctx.hasFeature('basic')).toBe(true);
    expect(ctx.hasFeature('export')).toBe(false);
    expect(ctx.isWithinLimit('files', 2)).toBe(true);
    expect(ctx.isWithinLimit('files', 3)).toBe(false);
    expect(hook().isFree).toBe(true);
    expect(hook().isPro).toBe(false);
  });

  it('a canceled pro user falls back to the free plan', async () => {
    const hook = await mountWith({ ...PRO_SUB, plan_status: 'canceled' });
    expect(ctx.effectivePlanId).toBe('free');
    expect(ctx.hasFeature('export')).toBe(false);
    expect(ctx.isWithinLimit('files', 50)).toBe(false);
    expect(ctx.isOnPlan('free')).toBe(true);
    expect(ctx.isOnPlan('pro')).toBe(false);
    expect(hook().isPro).toBe(false);
    expect(hook().isFree).toBe(true);
    expect(hook().currentPlan).toBe('pro'); // stored plan, for display
    expect(ctx.canUpgrade('pro')).toBe(true);
  });

  it('an active pro user, with server entitlements preferred for hasEntitlement', async () => {
    const hook = await mountWith({ ...PRO_SUB, entitlements: ['export', 'priority'] });
    expect(hook().isPro).toBe(true);
    expect(ctx.isOnPlan('pro')).toBe(true);
    expect(ctx.hasFeature('export')).toBe(true);
    expect(ctx.hasEntitlement('priority')).toBe(true);
    expect(ctx.hasFeature('priority')).toBe(false);
    expect(ctx.isWithinLimit('files', 99)).toBe(true);
  });
});

describe('finding 7: navigation that never happens', () => {
  it('settles after the timeout when the page is still visible, and removes its listeners', async () => {
    vi.useFakeTimers();
    try {
      await withLocation(async (assign) => {
        const removeWindow = vi.spyOn(window, 'removeEventListener');
        const removeDocument = vi.spyOn(document, 'removeEventListener');
        let settled = false;
        void navigateAndHold('https://checkout.stripe.com/x', 5000).then(() => { settled = true; });
        expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/x');
        await vi.advanceTimersByTimeAsync(4999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        expect(removeWindow).toHaveBeenCalledWith('pageshow', expect.any(Function));
        expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits while the tab is hidden and settles once it is visible again', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      await withLocation(async () => {
        let settled = false;
        void navigateAndHold('https://checkout.stripe.com/x', 100).then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(200);
        expect(settled).toBe(false);
        visibility.mockReturnValue('visible');
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(true);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('useCheckout and useBilling loading reset when a beforeunload prompt cancels the navigation', async () => {
    routeFetch({
      '/checkout': () => json({ url: 'https://checkout.stripe.com/c/1' }),
      '/portal': () => json({ url: 'https://billing.stripe.com/p/1' }),
    });
    await withLocation(async (assign) => {
      let checkout!: ReturnType<typeof useCheckout>;
      let billing!: ReturnType<typeof useBilling>;
      function Hooks() {
        checkout = useCheckout();
        billing = useBilling();
        return null;
      }
      render(
        <PaymentProvider config={{ apiBaseUrl: API, navigationTimeoutMs: 20 }} authTokenGetter={() => 'tok'}>
          <Hooks />
        </PaymentProvider>
      );
      act(() => { void checkout.createCheckout('pro'); });
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/1'));
      await waitFor(() => expect(checkout.loading).toBe(false));
      act(() => { void billing.openBillingPortal(); });
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://billing.stripe.com/p/1'));
      await waitFor(() => expect(billing.loading).toBe(false));
    });
  });
});

describe('finding 10 and C6: checkout and upgrade requests', () => {
  it('upgrade keeps the current billing interval (server value, or derived for old backends)', async () => {
    const yearly = {
      ...PRO_SUB, current_period_start: '2026-01-01T00:00:00', current_period_end: '2027-01-01T00:00:00',
    };
    for (const sub of [{ ...PRO_SUB, billing_interval: 'year' }, yearly]) {
      const { calls } = routeFetch({ '/subscription': () => json({ subscription: sub }), '/upgrade': () => json({ success: true }) });
      const { unmount } = render(
        <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
          <Probe />
        </PaymentProvider>
      );
      await act(async () => { await ctx.refreshSubscription(); });
      expect(ctx.billingInterval).toBe('year');
      await act(async () => { await ctx.upgradeSubscription('business'); });
      const body = JSON.parse(calls.find((c) => c.path === '/upgrade')!.init.body as string);
      expect(body).toEqual({ plan: 'business', billing_interval: 'year' });
      unmount();
    }
  });

  it('sends promoCode as promo_code and drops billing_interval for one-time plans', async () => {
    const { calls } = routeFetch({
      '/plans': () => json({ plans: PLANS }),
      '/checkout': () => json({ url: 'https://checkout.stripe.com/c/1' }),
    });
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshPlans(); });
    await withLocation(async () => {
      act(() => { void ctx.createCheckout('pass', { billingInterval: 'year', promoCode: 'SPRING' }); });
      await waitFor(() => expect(calls.some((c) => c.path === '/checkout')).toBe(true));
    });
    const body = JSON.parse(calls.find((c) => c.path === '/checkout')!.init.body as string);
    expect(body.promo_code).toBe('SPRING');
    expect(body.billing_interval).toBeUndefined();
    expect(body.plan).toBe('pass');
  });

  it('embedded checkout resolves with the client secret and does not redirect', async () => {
    const { calls } = routeFetch({ '/checkout': () => json({ client_secret: 'cs_secret_1', session_id: 'cs_1' }) });
    await withLocation(async (assign) => {
      let hook!: ReturnType<typeof useCheckout>;
      function CheckoutProbe() {
        hook = useCheckout();
        return null;
      }
      render(
        <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
          <CheckoutProbe />
        </PaymentProvider>
      );
      let result: unknown;
      await act(async () => { result = await hook.createCheckout('pro', { uiMode: 'embedded' }); });
      expect(result).toEqual({ clientSecret: 'cs_secret_1', sessionId: 'cs_1' });
      expect(assign).not.toHaveBeenCalled();
      expect(hook.loading).toBe(false);
      expect(JSON.parse(calls[0].init.body as string).ui_mode).toBe('embedded');
    });
  });

  it('embedded checkout without a client secret is a CHECKOUT_ERROR', async () => {
    routeFetch({ '/checkout': () => json({ url: 'https://checkout.stripe.com/c/1' }) });
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => {
      await expect(ctx.createCheckout('pro', { uiMode: 'embedded' })).rejects.toMatchObject({ code: 'CHECKOUT_ERROR' });
    });
  });
});

describe('finding 13: change detection, locale, labels', () => {
  it('onSubscriptionChange fires only when the content changes', async () => {
    let plan = 'pro';
    routeFetch({ '/subscription': () => json({ subscription: { ...PRO_SUB, plan_name: plan } }) });
    const onChange = vi.fn();
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} onSubscriptionChange={onChange}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshSubscription(); });
    const first = ctx.subscription;
    await act(async () => { await ctx.refreshSubscription(); });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(ctx.subscription).toBe(first); // same object, no consumer re-render
    plan = 'business';
    await act(async () => { await ctx.refreshSubscription(); });
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('periodEndFormatted uses config.locale, and statusLabel takes a labels map', async () => {
    routeFetch({ '/subscription': () => json({ subscription: { ...PRO_SUB, plan_status: 'past_due', current_period_end: '2026-02-01T12:00:00' } }) });
    let hook!: ReturnType<typeof useSubscription>;
    function SubProbe() {
      hook = useSubscription({ labels: { past_due: 'Zahlung offen' } });
      return null;
    }
    render(
      <PaymentProvider config={{ apiBaseUrl: API, locale: 'de-DE' }} authTokenGetter={() => 'tok'}>
        <Probe />
        <SubProbe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshSubscription(); });
    expect(hook.periodEndFormatted).toBe('1.2.2026');
    expect(hook.status).toBe('past_due');
    expect(hook.statusLabel).toBe('Zahlung offen');
    expect(hook.statusColor).toBe('bg-yellow-100 text-yellow-700');
  });
});

describe('finding 14: callbacks, logger, polling, generics', () => {
  it('fires analytics callbacks and onError with the operation', async () => {
    routeFetch({
      '/cancel': () => json({ success: true }),
      '/upgrade': () => json({ error: 'Card declined', code: 'payment_failed' }, 402),
      '/subscription': () => json({ subscription: null }),
      '/portal': () => json({ url: 'https://billing.stripe.com/p/1' }),
      '/checkout': () => json({ client_secret: 's', session_id: 'cs' }),
    });
    const onCheckoutStart = vi.fn();
    const onPortalOpen = vi.fn();
    const onCancel = vi.fn();
    const onUpgrade = vi.fn();
    const onError = vi.fn();
    render(
      <PaymentProvider
        config={{ apiBaseUrl: API, navigationTimeoutMs: 1 }}
        authTokenGetter={() => 'tok'}
        onCheckoutStart={onCheckoutStart}
        onPortalOpen={onPortalOpen}
        onCancel={onCancel}
        onUpgrade={onUpgrade}
        onError={onError}
      >
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.createCheckout('pro', { uiMode: 'embedded' }); });
    expect(onCheckoutStart).toHaveBeenCalledWith({ plan: 'pro', options: { uiMode: 'embedded' } });
    await act(async () => { await ctx.cancelSubscription({ atPeriodEnd: false }); });
    expect(onCancel).toHaveBeenCalledWith({ atPeriodEnd: false });
    await act(async () => {
      await expect(ctx.upgradeSubscription('business', 'month')).rejects.toMatchObject({ serverCode: 'payment_failed' });
    });
    expect(onUpgrade).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Card declined' }), { operation: 'upgrade' });
    await withLocation(async () => {
      await act(async () => { await ctx.openPortal(); });
    });
    expect(onPortalOpen).toHaveBeenCalledWith({ url: 'https://billing.stripe.com/p/1' });
  });

  it('logs through the logger option instead of console', async () => {
    routeFetch({ '/plans': () => json({ error: 'boom' }, 500) });
    const logger = { error: vi.fn() };
    render(
      <PaymentProvider config={{ apiBaseUrl: API, logger }}>
        <Probe />
      </PaymentProvider>
    );
    await act(async () => { await ctx.refreshPlans(); });
    expect(logger.error).toHaveBeenCalledWith('[PaymentProvider] Failed to fetch plans:', expect.anything());
    expect(console.error).not.toHaveBeenCalled();
  });

  it('useCheckoutStatus polls with backoff until ready, then refreshes the subscription', async () => {
    let polls = 0;
    const { paths } = routeFetch({
      '/checkout/status': () => {
        polls += 1;
        return json(polls < 3
          ? { status: 'complete', ready: false, plan: 'free', has_subscription: false }
          : { status: 'complete', ready: true, plan: 'pro', has_subscription: true });
      },
      '/subscription': () => json({ subscription: PRO_SUB }),
    });
    const onReady = vi.fn(() => {
      // refreshSubscription() must have already populated ctx before onReady fires.
      expect(ctx.hasSubscription).toBe(true);
    });
    let state!: ReturnType<typeof useCheckoutStatus>;
    function StatusProbe() {
      state = useCheckoutStatus('cs_1', { intervalMs: 5, backoff: 2, onReady });
      return null;
    }
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
        <Probe />
        <StatusProbe />
      </PaymentProvider>
    );
    await waitFor(() => expect(state.ready).toBe(true));
    expect(ctx.hasSubscription).toBe(true);
    expect(polls).toBe(3);
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(state.loading).toBe(false);
    expect(paths().filter((p) => p === '/checkout/status')).toHaveLength(3);
  });

  it('useCheckoutStatus stops on a non-retryable error, times out, and aborts on unmount', async () => {
    routeFetch({ '/checkout/status': () => json({ error: 'Session not found' }, 404) });
    let state!: ReturnType<typeof useCheckoutStatus>;
    function StatusProbe({ id }: { id: string }) {
      state = useCheckoutStatus(id, { intervalMs: 5 });
      return null;
    }
    const { unmount } = render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
        <StatusProbe id="cs_x" />
      </PaymentProvider>
    );
    await waitFor(() => expect(state.loading).toBe(false));
    expect((state.error as any).statusCode).toBe(404);
    unmount();

    routeFetch({ '/checkout/status': () => json({ ready: false, status: 'open', plan: 'free', has_subscription: false }) });
    let timed!: ReturnType<typeof useCheckoutStatus>;
    function TimeoutProbe() {
      timed = useCheckoutStatus('cs_y', { intervalMs: 5, timeoutMs: 30 });
      return null;
    }
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
        <TimeoutProbe />
      </PaymentProvider>
    );
    await waitFor(() => expect(timed.timedOut).toBe(true));

    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      signals.push(init.signal!);
      return new Promise<Response>(() => {});
    }));
    function HangProbe() {
      useCheckoutStatus('cs_z');
      return null;
    }
    const hung = render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'}>
        <HangProbe />
      </PaymentProvider>
    );
    await waitFor(() => expect(signals).toHaveLength(1));
    hung.unmount();
    expect(signals[0].aborted).toBe(true);
  });

  it('generic provider and hooks type custom plan and subscription fields', async () => {
    interface MyPlan extends Plan { seats: number }
    interface MySub extends Subscription { team_id: string }
    routeFetch({
      '/plans': () => json({ plans: { team: { name: 'Team', price: 5000, currency: 'usd', seats: 10 } } }),
      '/subscription': () => json({ subscription: { ...PRO_SUB, team_id: 't1' } }),
    });
    let typed!: PaymentContextValue<MyPlan, MySub>;
    function TypedProbe() {
      typed = usePayments<MyPlan, MySub>();
      return null;
    }
    const onChange = vi.fn((sub: MySub | null) => sub?.team_id);
    render(
      <PaymentProvider<MyPlan, MySub> config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} autoFetchOnMount onSubscriptionChange={onChange}>
        <TypedProbe />
      </PaymentProvider>
    );
    await waitFor(() => expect(typed.subscription?.team_id).toBe('t1'));
    const seats: number | undefined = typed.plans[0]?.seats;
    expect(seats).toBe(10);
    expect(onChange).toHaveReturnedWith('t1');
  });
});

describe('transient subscription fetch failures', () => {
  it('keeps the last known subscription on a 503 and clears it on a 401', async () => {
    let mode: 'ok' | '503' | '401' = 'ok';
    routeFetch({
      '/subscription': () =>
        mode === 'ok' ? json({ subscription: PRO_SUB })
          : mode === '503' ? json({ error: 'Payments are temporarily unavailable', code: 'service_unavailable', retryable: true }, 503)
          : json({ msg: 'Token has expired' }, 401),
    });
    render(
      <PaymentProvider config={{ apiBaseUrl: API }} authTokenGetter={() => 'tok'} autoFetchOnMount>
        <Probe />
      </PaymentProvider>,
    );
    await waitFor(() => expect(ctx.hasActiveAccess).toBe(true));

    mode = '503';
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.subscription?.plan_name).toBe('pro');
    expect(ctx.hasActiveAccess).toBe(true);

    mode = '401';
    await act(async () => { await ctx.refreshSubscription(); });
    expect(ctx.subscription).toBeNull();
  });
});
