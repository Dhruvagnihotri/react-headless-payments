/**
 * Access rules, mirrored from flask-headless-payments' SubscriptionMixin so
 * the client agrees with the server against both 0.2.x and 0.3.0 backends.
 *
 * Pure functions with no React and no browser globals: safe in server
 * components, middleware and edge runtimes (import from `/core`).
 */

import type {
  AccessType,
  BillingInterval,
  EffectiveAccess,
  Plan,
  PlansResponse,
  Subscription,
} from './types';

/** Statuses under which a plan can grant access. */
const ACCESS_STATUSES = new Set(['active', 'trialing']);

export interface AccessOptions {
  /** Id of the free plan. Default `free` (the server's hardcoded default). */
  freePlanId?: string;
  /** Clock override for tests; defaults to `Date.now()`. */
  now?: number;
}

const DEFAULT_FREE_PLAN = 'free';

const statusOf = (sub: Subscription) => sub.plan_status ?? sub.status ?? undefined;
const planOf = (sub: Subscription) => sub.plan_name ?? sub.plan ?? undefined;

/**
 * Parse a backend datetime. Naive ISO strings ("2026-01-01T00:00:00") are
 * UTC on the server; without a zone suffix the browser would read them as
 * local time.
 */
export function parseServerDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const needsUtc = value.includes('T') && !/([zZ]|[+-]\d{2}:?\d{2})$/.test(value);
  const date = new Date(needsUtc ? `${value}Z` : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Normalize the backend's plans payload into an array.
 *
 * flask-headless-payments returns `{"plans": {"pro": {...}, "free": {...}}}`;
 * the key becomes `id`. Array entries must carry an explicit `id`, `key` or
 * `slug`: the display `name` is never used as an id (checkout would send
 * "Pro Plan" where the server expects `pro`), so entries without one are
 * dropped.
 */
export function normalizePlans<TPlan extends Plan = Plan>(raw: PlansResponse['plans'] | null | undefined): TPlan[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out: TPlan[] = [];
    for (const plan of raw as any[]) {
      if (!plan || typeof plan !== 'object') continue;
      const id = plan.id ?? plan.key ?? plan.slug;
      if (id === undefined || id === null || id === '') continue;
      out.push({ ...plan, id: String(id) });
    }
    return out;
  }
  if (typeof raw === 'object') {
    return Object.entries(raw).map(([key, plan]) => ({ ...(plan as any), id: (plan as any)?.id ?? key }));
  }
  return [];
}

/**
 * Normalize a subscription payload: fill `plan` from `plan_name` (the backend
 * never sends `plan`) and `status` from `plan_status`.
 */
export function normalizeSubscription<TSub extends Subscription = Subscription>(
  raw: Partial<Subscription> | null | undefined
): TSub | null {
  if (!raw || typeof raw !== 'object') return null;
  const plan = raw.plan ?? raw.plan_name ?? DEFAULT_FREE_PLAN;
  const status = (raw.status ?? raw.plan_status ?? undefined) as Subscription['status'];
  return { ...raw, plan, plan_name: raw.plan_name ?? plan, status } as TSub;
}

/**
 * True only for a live recurring subscription.
 *
 * 0.3.0+ sends `has_recurring_subscription`. Older backends sent
 * `is_subscribed` with the broader "status grants access" meaning, so a
 * `stripe_subscription_id` is required as well.
 */
export function hasRecurringSubscription(sub: Subscription | null | undefined): boolean {
  if (!sub) return false;
  if (typeof sub.has_recurring_subscription === 'boolean') return sub.has_recurring_subscription;
  const status = statusOf(sub);
  if (typeof sub.is_subscribed !== 'boolean') {
    return !!sub.stripe_subscription_id && !!status && ACCESS_STATUSES.has(status);
  }
  if (!sub.is_subscribed) return false;
  if ('stripe_subscription_id' in sub) return !!sub.stripe_subscription_id;
  return true;
}

/**
 * Whether the plan currently grants paid access (pass, trial or subscription).
 *
 * Mirrors the server: status active/trialing AND (a Stripe subscription id OR
 * a plan other than the free plan). Every new user row defaults to
 * `plan_status='active'` on the free plan, so status alone is not access.
 * `past_due` grants access only while a server-sent `access_expires_at` is in
 * the future (a grace period; older backends never send it).
 */
export function hasActiveAccess(sub: Subscription | null | undefined, options: AccessOptions = {}): boolean {
  if (!sub) return false;
  if (typeof sub.has_active_access === 'boolean') return sub.has_active_access;
  const freePlanId = options.freePlanId ?? DEFAULT_FREE_PLAN;
  const status = statusOf(sub);
  const backed = !!sub.stripe_subscription_id || (planOf(sub) ?? freePlanId) !== freePlanId;
  if (status) {
    if (ACCESS_STATUSES.has(status)) return backed;
    if (status === 'past_due') {
      const until = parseServerDate(sub.access_expires_at ?? null);
      return backed && !!until && until.getTime() > (options.now ?? Date.now());
    }
    return false;
  }
  return !!sub.is_subscribed && backed;
}

/**
 * Access classification. Uses the server's `access_type` when sent, else
 * derives it consistently with `hasActiveAccess` (a trialing free-plan row
 * with no subscription is `none`, not `trial`).
 */
export function getAccessType(sub: Subscription | null | undefined, options: AccessOptions = {}): AccessType {
  if (!sub) return 'none';
  if (sub.access_type) return sub.access_type;
  const status = statusOf(sub);
  const hasSubId = !!sub.stripe_subscription_id;
  if (status === 'past_due' && hasSubId) return 'past_due';
  if (!hasActiveAccess(sub, options)) return 'none';
  if (status === 'trialing') return 'trial';
  if (hasSubId) return 'subscription';
  return 'non_recurring';
}

/** Plan whose features and limits apply now (server `effective_plan`, else derived). */
export function getEffectivePlanId(sub: Subscription | null | undefined, options: AccessOptions = {}): string {
  const freePlanId = options.freePlanId ?? DEFAULT_FREE_PLAN;
  if (!sub) return freePlanId;
  if (typeof sub.effective_plan === 'string' && sub.effective_plan) return sub.effective_plan;
  return hasActiveAccess(sub, options) ? planOf(sub) ?? freePlanId : freePlanId;
}

/**
 * Interval of the recurring subscription. Uses the server's
 * `billing_interval` (0.3.0+); for older backends it is inferred from the
 * length of the current period, or null when that is not possible.
 */
export function getBillingInterval(sub: Subscription | null | undefined): BillingInterval | null {
  if (!sub) return null;
  if (sub.billing_interval !== undefined) return sub.billing_interval ?? null;
  if (!sub.stripe_subscription_id) return null;
  const start = parseServerDate(sub.current_period_start ?? null);
  const end = parseServerDate(sub.current_period_end ?? null);
  if (!start || !end) return null;
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  if (days >= 300) return 'year';
  if (days >= 20 && days <= 40) return 'month';
  return null;
}

/**
 * When the current access ends (ISO UTC), or null when it renews or there is
 * no access. Uses the server's `access_expires_at` when sent.
 */
export function getAccessExpiresAt(sub: Subscription | null | undefined, options: AccessOptions = {}): string | null {
  if (!sub) return null;
  if (sub.access_expires_at !== undefined) return sub.access_expires_at ?? null;
  if (!hasActiveAccess(sub, options)) return null;
  // A renewing recurring subscription has no fixed end.
  if (sub.stripe_subscription_id && !sub.cancel_at_period_end) return null;
  const raw = statusOf(sub) === 'trialing'
    ? sub.trial_end ?? sub.current_period_end
    : sub.current_period_end;
  return parseServerDate(raw ?? null)?.toISOString() ?? null;
}

/**
 * Everything a gate needs in one call: effective plan, access flags and
 * entitlements. Framework-agnostic, so it works in server components and
 * middleware with a subscription fetched server-side.
 *
 *   const access = effectiveAccess(subscription, plans);
 *   if (!access.entitlements.includes('export')) redirect('/pricing');
 */
export function effectiveAccess<TPlan extends Plan = Plan>(
  subscription: Subscription | null | undefined,
  plans: TPlan[] | PlansResponse['plans'] | null | undefined,
  options: AccessOptions = {}
): EffectiveAccess<TPlan> {
  const list: TPlan[] = Array.isArray(plans) && plans.every((p: any) => p && typeof p.id === 'string')
    ? (plans as TPlan[])
    : normalizePlans<TPlan>(plans as PlansResponse['plans']);
  const sub = subscription ? normalizeSubscription(subscription) : null;
  const planId = getEffectivePlanId(sub, options);
  const plan = list.find((p) => p.id === planId);
  const entitlements = Array.isArray(sub?.entitlements)
    ? [...sub!.entitlements!]
    : [...(plan?.features ?? [])];
  return {
    planId,
    plan,
    hasActiveAccess: hasActiveAccess(sub, options),
    hasRecurringSubscription: hasRecurringSubscription(sub),
    accessType: getAccessType(sub, options),
    billingInterval: getBillingInterval(sub),
    accessExpiresAt: getAccessExpiresAt(sub, options),
    entitlements,
  };
}

/**
 * Whether `usage` is under the effective plan's `limitKey`. A limit that is
 * missing, `-1` or `'unlimited'` means no limit (as on the server, where
 * `get_plan_limit` returns None). Unknown plan (plans not loaded): false.
 */
export function isWithinPlanLimit(plan: Plan | undefined, limitKey: string, usage: number): boolean {
  if (!plan) return false;
  const limit = plan.limits?.[limitKey];
  if (limit === undefined || limit === null || limit === 'unlimited' || limit === -1) return true;
  const numeric = typeof limit === 'number' ? limit : Number(limit);
  if (Number.isNaN(numeric)) return false;
  return usage < numeric;
}
