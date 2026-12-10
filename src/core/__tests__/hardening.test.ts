import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PaymentClient,
  effectiveAccess,
  getAccessExpiresAt,
  getAccessType,
  getBillingInterval,
  getEffectivePlanId,
  hasActiveAccess,
  isWithinPlanLimit,
  normalizePlans,
} from '../index';
import { PaymentError, isPaymentError, isRetryableError, messageFromBody } from '../errors';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Shapes as sent by flask-headless-payments 0.2.x (no access fields).
const OLD_FREE = { plan_name: 'free', plan_status: 'active', stripe_subscription_id: null, is_subscribed: true };
const OLD_PRO_SUB = {
  plan_name: 'pro', plan_status: 'active', stripe_subscription_id: 'sub_1', is_subscribed: true,
  current_period_start: '2026-01-01T00:00:00', current_period_end: '2027-01-01T00:00:00', cancel_at_period_end: false,
};
const PLANS = {
  free: { name: 'Free', price: 0, currency: 'usd', features: ['basic'], limits: { files: 3 } },
  pro: { name: 'Pro', price: 799, currency: 'usd', features: ['basic', 'export'], limits: { files: 100 } },
};

describe('finding 3: access on pre-0.3.0 backends mirrors the server', () => {
  it('a default free row (active, no subscription) has no paid access', () => {
    expect(hasActiveAccess(OLD_FREE as any)).toBe(false);
    expect(getAccessType(OLD_FREE as any)).toBe('none');
  });

  it('a trialing free row without a subscription is none, consistent with hasActiveAccess', () => {
    const sub = { ...OLD_FREE, plan_status: 'trialing' } as any;
    expect(hasActiveAccess(sub)).toBe(false);
    expect(getAccessType(sub)).toBe('none');
  });

  it('honors a custom free plan id', () => {
    const sub = { plan_name: 'starter', plan_status: 'active', stripe_subscription_id: null } as any;
    expect(hasActiveAccess(sub)).toBe(true);
    expect(hasActiveAccess(sub, { freePlanId: 'starter' })).toBe(false);
  });

  it('past_due grants access only inside a server-sent grace window', () => {
    const now = Date.parse('2026-06-01T00:00:00Z');
    const pastDue = { plan_name: 'pro', plan_status: 'past_due', stripe_subscription_id: 'sub_1' } as any;
    expect(hasActiveAccess(pastDue, { now })).toBe(false);
    expect(hasActiveAccess({ ...pastDue, access_expires_at: '2026-06-03T00:00:00' }, { now })).toBe(true);
    expect(hasActiveAccess({ ...pastDue, access_expires_at: '2026-05-01T00:00:00Z' }, { now })).toBe(false);
    expect(getAccessType(pastDue)).toBe('past_due');
  });

  it('server flags still win', () => {
    expect(hasActiveAccess({ ...OLD_FREE, has_active_access: true } as any)).toBe(true);
    expect(getAccessType({ ...OLD_FREE, access_type: 'trial' } as any)).toBe('trial');
  });
});

describe('C5: effective plan, interval, expiry, entitlements', () => {
  it('prefers server values when present', () => {
    const sub = {
      ...OLD_PRO_SUB, effective_plan: 'business', billing_interval: 'month',
      access_expires_at: '2026-02-01T00:00:00Z', entitlements: ['sso'],
    } as any;
    expect(getEffectivePlanId(sub)).toBe('business');
    expect(getBillingInterval(sub)).toBe('month');
    expect(getAccessExpiresAt(sub)).toBe('2026-02-01T00:00:00Z');
    expect(effectiveAccess(sub, PLANS as any).entitlements).toEqual(['sso']);
    expect(getBillingInterval({ ...OLD_PRO_SUB, billing_interval: null } as any)).toBeNull();
  });

  it('derives them for old backends', () => {
    expect(getEffectivePlanId(OLD_PRO_SUB as any)).toBe('pro');
    expect(getEffectivePlanId({ ...OLD_PRO_SUB, plan_status: 'canceled' } as any)).toBe('free');
    expect(getEffectivePlanId(null)).toBe('free');
    expect(getBillingInterval(OLD_PRO_SUB as any)).toBe('year');
    expect(getBillingInterval({ ...OLD_PRO_SUB, current_period_end: '2026-01-31T00:00:00' } as any)).toBe('month');
    expect(getBillingInterval({ ...OLD_PRO_SUB, stripe_subscription_id: null } as any)).toBeNull();
    // Renewing subscription: no fixed end. Cancelling: ends at period end (read as UTC).
    expect(getAccessExpiresAt(OLD_PRO_SUB as any)).toBeNull();
    expect(getAccessExpiresAt({ ...OLD_PRO_SUB, cancel_at_period_end: true } as any)).toBe('2027-01-01T00:00:00.000Z');
    // One-time pass: its period end.
    expect(getAccessExpiresAt({ plan_name: 'pro', plan_status: 'active', current_period_end: '2026-03-01T00:00:00' } as any))
      .toBe('2026-03-01T00:00:00.000Z');
    expect(getAccessExpiresAt(OLD_FREE as any)).toBeNull();
  });

  it('effectiveAccess works on the raw plan map and gives free users the free plan', () => {
    const free = effectiveAccess(OLD_FREE as any, PLANS as any);
    expect(free.planId).toBe('free');
    expect(free.plan?.name).toBe('Free');
    expect(free.entitlements).toEqual(['basic']);
    expect(free.hasActiveAccess).toBe(false);
    const canceledPro = effectiveAccess({ ...OLD_PRO_SUB, plan_status: 'canceled' } as any, normalizePlans(PLANS as any));
    expect(canceledPro.planId).toBe('free');
    expect(isWithinPlanLimit(canceledPro.plan, 'files', 5)).toBe(false);
    const pro = effectiveAccess(OLD_PRO_SUB as any, PLANS as any);
    expect(pro.entitlements).toContain('export');
    expect(pro.accessType).toBe('subscription');
  });

  it('isWithinPlanLimit: missing limit is unlimited, unknown plan is false', () => {
    expect(isWithinPlanLimit({ id: 'x', name: 'X', price: 0, currency: 'usd' }, 'files', 1e9)).toBe(true);
    expect(isWithinPlanLimit(undefined, 'files', 0)).toBe(false);
  });
});

describe('finding 12: array plans need an explicit id', () => {
  it('never uses the display name as an id', () => {
    const plans = normalizePlans([
      { name: 'Pro Plan', price: 799 },
      { slug: 'team', name: 'Team Plan', price: 1999 },
      { key: 'biz', name: 'Business' },
      { id: 'pro', name: 'Pro' },
    ] as any);
    expect(plans.map((p) => p.id)).toEqual(['team', 'biz', 'pro']);
  });
});

describe('finding 4: currency formatting keeps trailing zeros', () => {
  const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com' });
  it('shows the currency exponent by default', () => {
    expect(c.formatCurrency(8, 'usd')).toBe('$8.00');
    expect(c.formatCurrency(7.5, 'usd')).toBe('$7.50');
    expect(c.formatMinorUnits(1990, 'usd')).toBe('$19.90');
    expect(c.formatMinorUnits(1999, 'usd')).toBe('$19.99');
    expect(c.formatMinorUnits(500, 'jpy')).toBe('¥500');
  });
  it('trims only whole amounts when asked', () => {
    expect(c.formatMinorUnits(800, 'usd', { trimWholeAmounts: true })).toBe('$8');
    expect(c.formatMinorUnits(750, 'usd', { trimWholeAmounts: true })).toBe('$7.50');
    const trimming = new PaymentClient({ apiBaseUrl: 'https://api.example.com', trimWholeAmounts: true });
    expect(trimming.formatCurrency(8)).toBe('$8');
    expect(trimming.formatCurrency(8, 'usd', { trimWholeAmounts: false })).toBe('$8.00');
  });
});

describe('findings 8 and 9: error shape (C1)', () => {
  it('builds the message from message, then msg, then text error, then a code default', () => {
    expect(messageFromBody({ error: 'Already subscribed', code: 'already_subscribed', message: 'You are subscribed' }, 409))
      .toBe('You are subscribed');
    expect(messageFromBody({ msg: 'Token has expired' }, 401)).toBe('Token has expired');
    expect(messageFromBody({ error: 'Plan not found' }, 400)).toBe('Plan not found');
    expect(messageFromBody({ error: 'no_customer' }, 400)).toBe('No billing account was found for this user.');
    expect(messageFromBody({ error: 'weird_new_code' }, 400)).toBe('Weird new code');
    expect(messageFromBody({}, 500)).toBe('Request failed: 500');
  });

  it('sets serverCode from code, error_code or a snake_case error, and reads retryable', () => {
    expect(new PaymentError('CONFLICT', 'x', 409, { code: 'already_subscribed', error: 'Already subscribed' }).serverCode)
      .toBe('already_subscribed');
    expect(new PaymentError('UNKNOWN', 'x', 400, { error_code: 'invalid_redirect' }).serverCode).toBe('invalid_redirect');
    expect(new PaymentError('UNKNOWN', 'x', 400, { error: 'Plan not found' }).serverCode).toBeUndefined();
    const unavailable = new PaymentError('SERVICE_UNAVAILABLE', 'x', 503, { retryable: false });
    expect(isRetryableError(unavailable)).toBe(false);
    expect(isRetryableError(new PaymentError('CONFLICT', 'x', 409, { retryable: true }))).toBe(true);
    expect(isRetryableError(new PaymentError('SERVICE_UNAVAILABLE', 'x', 503))).toBe(true);
    expect(isRetryableError(new Error('nope'))).toBe(false);
  });

  it('exposes requires_action details on a 402', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({
      error: 'Payment requires confirmation', code: 'requires_action',
      client_secret: 'pi_secret', hosted_invoice_url: 'https://invoice.stripe.com/i/1',
    }, 402)));
    const err = await new PaymentClient({ apiBaseUrl: 'https://api.example.com' }).upgradeSubscription('pro').catch((e) => e);
    expect(err.code).toBe('PAYMENT_FAILED');
    expect(err.serverCode).toBe('requires_action');
    expect(err.message).toBe('Payment requires confirmation');
    expect(err.clientSecret).toBe('pi_secret');
    expect(err.hostedInvoiceUrl).toBe('https://invoice.stripe.com/i/1');
  });

  it('isPaymentError recognizes an error from another copy of the module', async () => {
    vi.resetModules();
    const copy = await import('../errors');
    const foreign = new copy.PaymentError('TIMEOUT', 'slow');
    expect(copy.PaymentError).not.toBe(PaymentError);
    expect(foreign instanceof PaymentError).toBe(false);
    expect(isPaymentError(foreign)).toBe(true);
    expect(isRetryableError(foreign)).toBe(true);
    expect(isPaymentError(new Error('x'))).toBe(false);
    expect(isPaymentError({ name: 'PaymentError', code: 'TIMEOUT' })).toBe(false);
  });
});

describe('client extensibility', () => {
  it('uses a fetch override, endpoint overrides, credentials and an async token getter', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ subscription: null }));
    const c = new PaymentClient({
      apiBaseUrl: 'https://api.example.com',
      fetch: fetchImpl as any,
      endpoints: { subscription: '/me/subscription' },
      credentials: 'same-origin',
    });
    c.setAuthTokenGetter(async () => 'async-tok');
    await c.getSubscription();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.example.com/api/payments/me/subscription');
    expect(init.headers.Authorization).toBe('Bearer async-tok');
    expect(init.credentials).toBe('same-origin');
  });

  it('calls onUnauthorized on a 401', async () => {
    const onUnauthorized = vi.fn();
    const c = new PaymentClient({
      apiBaseUrl: 'https://api.example.com',
      fetch: vi.fn().mockResolvedValue(json({ msg: 'Missing Authorization Header' }, 401)) as any,
      onUnauthorized,
    });
    const err = await c.getSubscription().catch((e) => e);
    expect(onUnauthorized).toHaveBeenCalledWith(err);
    expect(err.message).toBe('Missing Authorization Header');
  });

  it('cookie mode never sends the localStorage fallback token', async () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'stale-token' } });
    const fetchImpl = vi.fn().mockResolvedValue(json({ plans: {} }));
    await new PaymentClient({ apiBaseUrl: 'https://api.example.com', fetch: fetchImpl as any }).getPlans();
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer stale-token');
    await new PaymentClient({ apiBaseUrl: 'https://api.example.com', fetch: fetchImpl as any, authMode: 'cookie' }).getPlans();
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBeUndefined();
    expect(fetchImpl.mock.calls[1][1].credentials).toBe('include');
  });

  it('routes logs through the logger option', () => {
    const logger = { error: vi.fn(), debug: vi.fn() };
    const log = vi.spyOn(console, 'log');
    new PaymentClient({ apiBaseUrl: 'https://api.example.com', debug: true, logger });
    expect(logger.debug).toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('getCheckoutStatus honors an AbortSignal, even one aborted before the request', async () => {
    const fetchImpl = vi.fn();
    const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com', fetch: fetchImpl as any });
    const controller = new AbortController();
    controller.abort();
    await expect(c.getCheckoutStatus('cs_1', { signal: controller.signal })).rejects.toMatchObject({ code: 'ABORTED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('C6: sends promo_code and ui_mode, and omits unset optional fields', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({ client_secret: 'cs_secret', session_id: 'cs_1' }));
    const c = new PaymentClient({ apiBaseUrl: 'https://api.example.com', fetch: fetchImpl as any });
    await c.createCheckoutSession({ plan: 'pass', promo_code: 'SPRING', ui_mode: 'embedded', metadata: undefined, trial_days: 0 });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ plan: 'pass', promo_code: 'SPRING', ui_mode: 'embedded', trial_days: 0 });
  });
});

describe('PaymentConfig.authTokenGetter (core use without the provider)', () => {
  it('sends the bearer token from a config getter', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ subscription: null }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new PaymentClient({ apiBaseUrl: 'https://api.example.com', authTokenGetter: async () => 'tok-1' });
    await client.getSubscription();
    const init = (fetchMock.mock.calls[0] as any[])[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
    vi.unstubAllGlobals();
  });
});
