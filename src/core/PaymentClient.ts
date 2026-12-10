/**
 * PaymentClient - Core payment API client
 * Framework-agnostic: no React, safe to import during SSR.
 */

import type {
  AccessType,
  ApiResponse,
  BillingInterval,
  CancelOptions,
  CheckoutRequest,
  CheckoutResponse,
  CheckoutStatus,
  PaymentConfig,
  PaymentEndpoints,
  Plan,
  PlansResponse,
  Subscription,
  SubscriptionResponse,
} from './types';
import { PaymentError, getErrorCodeFromStatus } from './errors';

const DEFAULT_ENDPOINTS: PaymentEndpoints = {
  plans: '/plans',
  subscription: '/subscription',
  checkout: '/checkout',
  checkoutStatus: '/checkout/status',
  portal: '/portal',
  cancel: '/cancel',
  upgrade: '/upgrade',
  webhook: '/webhook',
};

const DEFAULT_TIMEOUT_MS = 30000;

/** Statuses under which a plan grants access (pre-0.3.0 `is_subscribed`). */
const ACCESS_STATUSES = new Set(['active', 'trialing']);

const isBrowser = (): boolean => typeof window !== 'undefined' && typeof window.location !== 'undefined';

/**
 * Normalize the backend's plans payload into an array.
 *
 * flask-headless-payments returns `{"plans": {"pro": {...}, "free": {...}}}`.
 * Before 1.6.0 that object was passed through typed as `Plan[]`, so
 * `plans.map` / `plans.find` threw at runtime.
 */
export function normalizePlans(raw: PlansResponse['plans'] | null | undefined): Plan[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((plan) => ({ ...plan, id: plan.id ?? (plan as any).key ?? plan.name }));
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
export function normalizeSubscription(raw: Partial<Subscription> | null | undefined): Subscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const plan = raw.plan ?? raw.plan_name ?? 'free';
  const status = (raw.status ?? raw.plan_status ?? undefined) as Subscription['status'];
  return { ...raw, plan, plan_name: raw.plan_name ?? plan, status } as Subscription;
}

/**
 * True only for a live recurring subscription.
 *
 * Works against both backends: 0.3.0+ sends `has_recurring_subscription`;
 * older ones sent `is_subscribed` with the broader "status grants access"
 * meaning, so also require a `stripe_subscription_id` when that field is
 * present. A one-time pass holder (active, no subscription id) is therefore
 * never reported as a subscriber.
 */
export function hasRecurringSubscription(sub: Subscription | null | undefined): boolean {
  if (!sub) return false;
  if (typeof sub.has_recurring_subscription === 'boolean') return sub.has_recurring_subscription;
  const status = sub.plan_status ?? sub.status;
  if (typeof sub.is_subscribed !== 'boolean') {
    // No flag at all (custom backend): derive from status and subscription id.
    return !!sub.stripe_subscription_id && !!status && ACCESS_STATUSES.has(status);
  }
  if (!sub.is_subscribed) return false;
  if ('stripe_subscription_id' in sub) return !!sub.stripe_subscription_id;
  return true;
}

/** Whether the user's plan currently grants paid access (pass, trial or subscription). */
export function hasActiveAccess(sub: Subscription | null | undefined): boolean {
  if (!sub) return false;
  if (typeof sub.has_active_access === 'boolean') return sub.has_active_access;
  const status = sub.plan_status ?? sub.status;
  if (status) return ACCESS_STATUSES.has(status);
  return !!sub.is_subscribed;
}

/** Access classification, derived locally when the backend predates 0.3.0. */
export function getAccessType(sub: Subscription | null | undefined): AccessType {
  if (!sub) return 'none';
  if (sub.access_type) return sub.access_type;
  const status = sub.plan_status ?? sub.status;
  const hasSubId = !!sub.stripe_subscription_id;
  if (status === 'trialing') return 'trial';
  if (status === 'active') {
    if (hasSubId) return 'subscription';
    return (sub.plan_name ?? sub.plan ?? 'free') !== 'free' ? 'non_recurring' : 'none';
  }
  if (status === 'past_due' && hasSubId) return 'past_due';
  return 'none';
}

/** Number of minor-unit digits for a currency (2 for USD, 0 for JPY, 3 for KWD). */
export function currencyExponent(currency: string, locale = 'en-US'): number {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase() })
      .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export class PaymentClient {
  private config: Required<PaymentConfig>;
  private endpoints: PaymentEndpoints;
  private authTokenGetter: (() => string | null) | null = null;

  constructor(config: PaymentConfig) {
    if (!config || !config.apiBaseUrl) {
      throw new PaymentError('INVALID_CONFIG', 'apiBaseUrl is required');
    }
    this.config = {
      apiBaseUrl: config.apiBaseUrl.replace(/\/+$/, ''),
      apiPrefix: config.apiPrefix ?? '/api/payments',
      successUrl: config.successUrl ?? '/payment/success',
      cancelUrl: config.cancelUrl ?? '/payment/cancel',
      portalUrl: config.portalUrl ?? '/dashboard/billing',
      currency: config.currency ?? 'usd',
      locale: config.locale ?? 'en-US',
      customHeaders: config.customHeaders ?? {},
      debug: config.debug ?? false,
      timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    };
    this.endpoints = { ...DEFAULT_ENDPOINTS };

    if (this.config.debug) {
      console.log('[PaymentClient] Initialized with config:', { ...this.config, customHeaders: '[redacted]' });
    }
  }

  setAuthTokenGetter(getter: (() => string | null) | null): void {
    this.authTokenGetter = getter;
  }

  private getAuthToken(): string | null {
    if (this.authTokenGetter) {
      try {
        return this.authTokenGetter();
      } catch {
        return null;
      }
    }
    // Fallback: localStorage. Access can throw (Safari private mode,
    // storage disabled, sandboxed iframes) and does not exist during SSR.
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage?.getItem('auth_access_token') ?? null;
    } catch {
      return null;
    }
  }

  private getUrl(endpoint: string): string {
    return `${this.config.apiBaseUrl}${this.config.apiPrefix}${endpoint}`;
  }

  private createHeaders(hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = { ...this.config.customHeaders };
    if (hasBody) headers['Content-Type'] = 'application/json';
    const token = this.getAuthToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  /**
   * Authenticated JSON request with a timeout.
   *
   * 401 handling is left to the host app (the auth provider owns refresh).
   * An empty or non-JSON success body resolves to `{}` instead of being
   * misreported as a network error.
   */
  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = this.getUrl(endpoint);
    const headers = this.createHeaders(options.body != null);

    if (this.config.debug) {
      console.log('[PaymentClient] Request:', options.method ?? 'GET', url);
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);

    const external = options.signal;
    const onExternalAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers: { ...headers, ...(options.headers as Record<string, string> | undefined) },
        credentials: 'include',
        signal: controller.signal,
      });

      const text = await response.text().catch(() => '');
      let data: any = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { message: text };
        }
      }

      if (!response.ok) {
        throw new PaymentError(
          getErrorCodeFromStatus(response.status),
          data?.error || data?.message || `Request failed: ${response.status}`,
          response.status,
          data
        );
      }
      return data as T;
    } catch (error: any) {
      if (error instanceof PaymentError) throw error;
      if (error?.name === 'AbortError') {
        if (timedOut) {
          throw new PaymentError('TIMEOUT', `Request timeout after ${Math.round(this.config.timeoutMs / 1000)} seconds`);
        }
        throw new PaymentError('ABORTED', 'Request aborted');
      }
      throw new PaymentError('NETWORK_ERROR', error?.message || 'Network request failed');
    } finally {
      clearTimeout(timeoutId);
      external?.removeEventListener('abort', onExternalAbort);
    }
  }

  async getPlans(options: { signal?: AbortSignal } = {}): Promise<Plan[]> {
    const response = await this.request<PlansResponse>(this.endpoints.plans, { signal: options.signal });
    return normalizePlans(response?.plans);
  }

  async getSubscription(options: { signal?: AbortSignal } = {}): Promise<Subscription | null> {
    const response = await this.request<SubscriptionResponse>(this.endpoints.subscription, { signal: options.signal });
    return normalizeSubscription(response?.subscription);
  }

  /** Poll after the Stripe redirect: is the purchase applied yet? */
  async getCheckoutStatus(sessionId?: string, options: { signal?: AbortSignal } = {}): Promise<CheckoutStatus> {
    const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
    return this.request<CheckoutStatus>(`${this.endpoints.checkoutStatus}${query}`, { signal: options.signal });
  }

  /** Resolve a relative path against the current origin. Absolute URLs pass through. */
  private resolveUrl(url?: string): string | undefined {
    if (!url) return undefined;
    if (/^https?:\/\//i.test(url)) return url;
    if (!isBrowser()) return undefined; // the backend falls back to its configured URLs
    const path = url.startsWith('/') ? url : `/${url}`;
    return `${window.location.origin}${path}`;
  }

  async createCheckoutSession(data: CheckoutRequest): Promise<CheckoutResponse> {
    const requestData: CheckoutRequest = { ...data };
    const successUrl = this.resolveUrl(data.success_url || this.config.successUrl);
    const cancelUrl = this.resolveUrl(data.cancel_url || this.config.cancelUrl);
    if (successUrl) requestData.success_url = successUrl;
    else delete requestData.success_url;
    if (cancelUrl) requestData.cancel_url = cancelUrl;
    else delete requestData.cancel_url;
    if (requestData.trial_days === undefined) delete requestData.trial_days;
    if (requestData.billing_interval === undefined) delete requestData.billing_interval;

    return this.request<CheckoutResponse>(this.endpoints.checkout, {
      method: 'POST',
      body: JSON.stringify(requestData),
    });
  }

  async createPortalSession(returnUrl?: string): Promise<{ url: string }> {
    const resolved = this.resolveUrl(returnUrl || this.config.portalUrl);
    return this.request<{ url: string }>(this.endpoints.portal, {
      method: 'POST',
      body: JSON.stringify(resolved ? { return_url: resolved } : {}),
    });
  }

  async cancelSubscription(options: CancelOptions = {}): Promise<ApiResponse> {
    return this.request<ApiResponse>(this.endpoints.cancel, {
      method: 'POST',
      body: JSON.stringify({ at_period_end: options.atPeriodEnd ?? true }),
    });
  }

  async upgradeSubscription(newPlan: string, billingInterval?: BillingInterval): Promise<ApiResponse> {
    return this.request<ApiResponse>(this.endpoints.upgrade, {
      method: 'POST',
      body: JSON.stringify(billingInterval ? { plan: newPlan, billing_interval: billingInterval } : { plan: newPlan }),
    });
  }

  /**
   * Format an amount given in MAJOR units (e.g. 7.99 dollars).
   * Kept for backward compatibility; prefer `formatMinorUnits` for backend amounts.
   */
  formatCurrency(amount: number, currency?: string): string {
    const code = (currency || this.config.currency).toUpperCase();
    try {
      return new Intl.NumberFormat(this.config.locale, {
        style: 'currency',
        currency: code,
        minimumFractionDigits: 0,
        maximumFractionDigits: Math.max(currencyExponent(code, this.config.locale), 0),
      }).format(amount);
    } catch {
      return `${amount} ${code}`;
    }
  }

  /**
   * Format an amount given in the currency's MINOR unit, as Stripe and the
   * backend plans store it (799 USD -> "$7.99", 500 JPY -> "¥500").
   */
  formatMinorUnits(amount: number, currency?: string): string {
    const code = (currency || this.config.currency).toUpperCase();
    const exponent = currencyExponent(code, this.config.locale);
    return this.formatCurrency(amount / Math.pow(10, exponent), code);
  }

  getConfig(): Required<PaymentConfig> {
    return { ...this.config };
  }
}

export default PaymentClient;
