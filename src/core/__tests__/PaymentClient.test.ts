import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PaymentClient,
  currencyExponent,
  getAccessType,
  hasActiveAccess,
  hasRecurringSubscription,
  normalizePlans,
  normalizeSubscription,
} from '../PaymentClient';
import { PaymentError } from '../errors';

const json = (body: unknown, status = 200) =>
  new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('normalizePlans', () => {
  it('turns the backend plan map into an array with ids from the keys', () => {
    const plans = normalizePlans({
      free: { name: 'Free', price: 0, currency: 'usd', interval: 'month' },
      pro: { name: 'Pro', price: 799, currency: 'usd', interval: 'month' },
    } as any);
    expect(Array.isArray(plans)).toBe(true);
    expect(plans.map((p) => p.id)).toEqual(['free', 'pro']);
  });

  it('passes arrays through and tolerates empty input', () => {
    expect(normalizePlans([{ id: 'pro', name: 'Pro' } as any])[0].id).toBe('pro');
    expect(normalizePlans(undefined)).toEqual([]);
  });
});

describe('access helpers', () => {
  const pass = { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: null, is_subscribed: true } as any;
  const sub = { plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 'sub_1', is_subscribed: true } as any;

  it('never reports a one-time pass holder as a subscriber, even on a pre-0.3.0 backend', () => {
    expect(hasRecurringSubscription(normalizeSubscription(pass))).toBe(false);
    expect(hasActiveAccess(normalizeSubscription(pass))).toBe(true);
    expect(getAccessType(normalizeSubscription(pass))).toBe('non_recurring');
  });

  it('reports recurring subscribers', () => {
    expect(hasRecurringSubscription(sub)).toBe(true);
    expect(getAccessType(sub)).toBe('subscription');
  });

  it('prefers explicit 0.3.0 fields', () => {
    expect(hasRecurringSubscription({ ...sub, has_recurring_subscription: false })).toBe(false);
    expect(getAccessType({ ...sub, access_type: 'trial' })).toBe('trial');
    expect(hasActiveAccess({ ...pass, has_active_access: false })).toBe(false);
  });

  it('fills plan from plan_name', () => {
    expect(normalizeSubscription({ plan_name: 'business' } as any)?.plan).toBe('business');
    expect(normalizeSubscription(null)).toBeNull();
  });
});

describe('PaymentClient requests', () => {
  const client = () => {
    const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com/', apiPrefix: '/api/payments' });
    c.setAuthTokenGetter(() => 'tok');
    return c;
  };

  it('getPlans returns an array for the backend map shape', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ plans: { pro: { name: 'Pro', price: 799 } } }));
    vi.stubGlobal('fetch', fetchMock);
    const plans = await client().getPlans();
    expect(plans).toEqual([{ id: 'pro', name: 'Pro', price: 799 }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.com/api/payments/plans');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(init.headers['Content-Type']).toBeUndefined();
  });

  it('treats an empty success body as {} instead of a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 200 })));
    await expect(client().cancelSubscription()).resolves.toEqual({});
  });

  it('maps HTTP errors to typed PaymentErrors with status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ error: 'already_subscribed' }, 409)));
    const err = await client().createCheckoutSession({ plan: 'pro' }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentError);
    expect(err.code).toBe('CONFLICT');
    expect(err.statusCode).toBe(409);
    // 0.2.x sends a bare code: it becomes serverCode, and the message is human text.
    expect(err.serverCode).toBe('already_subscribed');
    expect(err.message).toBe('You already have an active subscription.');
  });

  it('maps 503 to SERVICE_UNAVAILABLE and a non-JSON error body to its text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Bad gateway', { status: 503 })));
    const err = await client().getSubscription().catch((e) => e);
    expect(err.code).toBe('SERVICE_UNAVAILABLE');
    expect(err.message).toBe('Bad gateway');
  });

  it('distinguishes a caller abort from a timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })));
    const controller = new AbortController();
    const pending = client().getPlans({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });

    const slow = new PaymentClient({ apiBaseUrl: 'https://api.example.com', timeoutMs: 5 });
    await expect(slow.getPlans()).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('sends billing_interval, omits undefined trial_days, and sends explicit cancel mode', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ url: 'https://checkout.stripe.com/x' }));
    vi.stubGlobal('fetch', fetchMock);
    const c = client();
    await c.createCheckoutSession({ plan: 'pro', billing_interval: 'year', success_url: 'https://app.example.com/ok', cancel_url: 'https://app.example.com/no' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      plan: 'pro', billing_interval: 'year', success_url: 'https://app.example.com/ok', cancel_url: 'https://app.example.com/no',
    });
    await c.cancelSubscription({ atPeriodEnd: false });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ at_period_end: false });
  });

  it('builds the checkout status URL with an encoded session id', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ status: 'complete', ready: true, plan: 'pro', has_subscription: false }));
    vi.stubGlobal('fetch', fetchMock);
    await client().getCheckoutStatus('cs_a b');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/api/payments/checkout/status?session_id=cs_a%20b');
  });

  it('does not touch window during SSR and lets the backend pick default URLs', async () => {
    // Node test environment: no window.
    const fetchMock = vi.fn().mockResolvedValue(json({ url: 'https://checkout.stripe.com/x' }));
    vi.stubGlobal('fetch', fetchMock);
    const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com' });
    await c.createCheckoutSession({ plan: 'pro' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.success_url).toBeUndefined();
    expect(body.cancel_url).toBeUndefined();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it('survives a throwing token getter', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ plans: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com' });
    c.setAuthTokenGetter(() => { throw new Error('storage disabled'); });
    await expect(c.getPlans()).resolves.toEqual([]);
  });

  it('requires apiBaseUrl', () => {
    expect(() => new PaymentClient({} as any)).toThrow(PaymentError);
  });
});

describe('currency formatting', () => {
  const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com', locale: 'en-US' });

  it('formats minor units with each currency exponent', () => {
    expect(currencyExponent('usd')).toBe(2);
    expect(currencyExponent('jpy')).toBe(0);
    expect(c.formatMinorUnits(799, 'usd')).toBe('$7.99');
    expect(c.formatMinorUnits(500, 'jpy')).toBe('¥500');
    expect(c.formatMinorUnits(1500, 'eur')).toBe('€15.00');
  });

  it('keeps formatCurrency in major units and never throws on a bad code', () => {
    expect(c.formatCurrency(7.99, 'usd')).toBe('$7.99');
    expect(c.formatCurrency(5, 'not-a-currency')).toBe('5 NOT-A-CURRENCY');
  });
});
