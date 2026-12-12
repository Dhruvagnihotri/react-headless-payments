/**
 * PaymentClient - Core payment API client
 * Framework-agnostic: no React, safe to import during SSR.
 */

import type {
  ApiResponse,
  AuthMode,
  AuthTokenGetter,
  BillingInterval,
  CancelOptions,
  CheckoutRequest,
  CheckoutResponse,
  CheckoutStatus,
  FormatOptions,
  PaymentConfig,
  PaymentEndpoints,
  PaymentLogger,
  Plan,
  PlansResponse,
  Subscription,
  SubscriptionResponse,
} from './types';
import { PaymentError, getErrorCodeFromStatus, messageFromBody } from './errors';
import { normalizePlans, normalizeSubscription } from './access';

// Re-exported from here for backward compatibility (1.5.x imported them from PaymentClient).
export {
  normalizePlans,
  normalizeSubscription,
  hasRecurringSubscription,
  hasActiveAccess,
  getAccessType,
  getEffectivePlanId,
  getBillingInterval,
  getAccessExpiresAt,
  effectiveAccess,
  isWithinPlanLimit,
  parseServerDate,
} from './access';
export type { AccessOptions } from './access';

export const DEFAULT_ENDPOINTS: PaymentEndpoints = {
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
const DEFAULT_NAVIGATION_TIMEOUT_MS = 5000;

const isBrowser = (): boolean => typeof window !== 'undefined' && typeof window.location !== 'undefined';

const silentLogger: PaymentLogger = { error: () => {}, warn: () => {}, debug: () => {} };

/** Number of minor-unit digits for a currency (2 for USD, 0 for JPY, 3 for KWD). */
export function currencyExponent(currency: string, locale = 'en-US'): number {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase() })
      .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** Resolved client config. Function-valued options stay optional. */
export type ResolvedPaymentConfig = Required<
  Omit<PaymentConfig, 'fetch' | 'onUnauthorized' | 'logger' | 'endpoints' | 'authTokenGetter'>
> & Pick<PaymentConfig, 'fetch' | 'onUnauthorized' | 'logger' | 'endpoints'>;

export class PaymentClient {
  private config: ResolvedPaymentConfig;
  private endpoints: PaymentEndpoints;
  private authTokenGetter: AuthTokenGetter | null = null;
  private logger: PaymentLogger;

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
      authMode: config.authMode ?? 'bearer',
      credentials: config.credentials ?? 'include',
      freePlanId: config.freePlanId ?? 'free',
      trimWholeAmounts: config.trimWholeAmounts ?? false,
      navigationTimeoutMs: config.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS,
      endpoints: config.endpoints,
      fetch: config.fetch,
      onUnauthorized: config.onUnauthorized,
      logger: config.logger,
    };
    this.endpoints = { ...DEFAULT_ENDPOINTS, ...(config.endpoints ?? {}) };
    if (config.authTokenGetter) this.authTokenGetter = config.authTokenGetter;
    this.logger = config.logger === false ? silentLogger : config.logger ?? console;

    if (this.config.debug) {
      this.debugLog('[PaymentClient] Initialized with config:', {
        ...this.config,
        customHeaders: '[redacted]',
        fetch: this.config.fetch ? '[custom]' : undefined,
        logger: undefined,
        onUnauthorized: undefined,
      });
    }
  }

  /** The logger this client writes to (`console` unless configured). */
  getLogger(): PaymentLogger {
    return this.logger;
  }

  private debugLog(...args: any[]) {
    if (!this.config.debug) return;
    (this.logger.debug ?? this.logger.error)(...args);
  }

  setAuthTokenGetter(getter: AuthTokenGetter | null): void {
    this.authTokenGetter = getter;
  }

  setAuthMode(mode: AuthMode): void {
    this.config.authMode = mode;
  }

  private async getAuthToken(): Promise<string | null> {
    if (this.authTokenGetter) {
      try {
        return (await this.authTokenGetter()) || null;
      } catch {
        return null;
      }
    }
    // Cookie sessions must not pick up a stale bearer token from storage:
    // flask-jwt-extended would reject it before looking at the cookie.
    if (this.config.authMode === 'cookie') return null;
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

  private async createHeaders(hasBody: boolean): Promise<Record<string, string>> {
    const headers: Record<string, string> = { ...this.config.customHeaders };
    if (hasBody) headers['Content-Type'] = 'application/json';
    const token = await this.getAuthToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  /**
   * Authenticated JSON request with a timeout.
   *
   * 401 handling is left to the host app (the auth provider owns refresh);
   * `onUnauthorized` is called so it can react. An empty or non-JSON success
   * body resolves to `{}` instead of being misreported as a network error.
   */
  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = this.getUrl(endpoint);
    const external = options.signal;
    if (external?.aborted) throw new PaymentError('ABORTED', 'Request aborted');

    const headers = await this.createHeaders(options.body != null);
    this.debugLog('[PaymentClient] Request:', options.method ?? 'GET', url);

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.config.timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener('abort', onExternalAbort, { once: true });
    }

    const fetchImpl = this.config.fetch ?? globalThis.fetch;
    try {
      // The signal may have been aborted while the token getter was awaited.
      if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const response = await fetchImpl(url, {
        ...options,
        headers: { ...headers, ...(options.headers as Record<string, string> | undefined) },
        credentials: this.config.credentials,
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
        const error = new PaymentError(
          getErrorCodeFromStatus(response.status),
          messageFromBody(data, response.status),
          response.status,
          data
        );
        if (response.status === 401) {
          try {
            this.config.onUnauthorized?.(error);
          } catch (callbackError) {
            this.logger.error('[PaymentClient] onUnauthorized threw:', callbackError);
          }
        }
        throw error;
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

  async getPlans<TPlan extends Plan = Plan>(options: { signal?: AbortSignal } = {}): Promise<TPlan[]> {
    const response = await this.request<PlansResponse>(this.endpoints.plans, { signal: options.signal });
    return normalizePlans<TPlan>(response?.plans);
  }

  async getSubscription<TSub extends Subscription = Subscription>(
    options: { signal?: AbortSignal } = {}
  ): Promise<TSub | null> {
    const response = await this.request<SubscriptionResponse>(this.endpoints.subscription, { signal: options.signal });
    return normalizeSubscription<TSub>(response?.subscription);
  }

  /** Poll after the Stripe redirect: is the purchase applied yet? */
  async getCheckoutStatus(sessionId?: string, options: { signal?: AbortSignal } = {}): Promise<CheckoutStatus> {
    const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : '';
    return this.request<CheckoutStatus>(`${this.endpoints.checkoutStatus}${query}`, { signal: options.signal });
  }

  /** Resolve a relative path against the current origin. Absolute URLs pass through. */
  private resolveUrl(url?: string): string | undefined {
    if (!url || typeof url !== 'string') return undefined;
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
    for (const key of ['trial_days', 'billing_interval', 'promo_code', 'metadata', 'ui_mode'] as const) {
      if (requestData[key] === undefined) delete requestData[key];
    }

    return this.request<CheckoutResponse>(this.endpoints.checkout, {
      method: 'POST',
      body: JSON.stringify(requestData),
    });
  }

  async createPortalSession(returnUrl?: string): Promise<{ url: string }> {
    const resolved = this.resolveUrl((typeof returnUrl === 'string' && returnUrl) || this.config.portalUrl);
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

  /**
   * Change plan. Without `billingInterval` the server keeps its default
   * (monthly on flask-headless-payments); the provider fills in the current
   * subscription's interval when it knows it.
   */
  async upgradeSubscription(newPlan: string, billingInterval?: BillingInterval): Promise<ApiResponse> {
    return this.request<ApiResponse>(this.endpoints.upgrade, {
      method: 'POST',
      body: JSON.stringify(billingInterval ? { plan: newPlan, billing_interval: billingInterval } : { plan: newPlan }),
    });
  }

  /**
   * Format an amount given in MAJOR units (e.g. 7.99 dollars). Shows the
   * currency's usual decimals ($8.00, not $8) unless `trimWholeAmounts`.
   */
  formatCurrency(amount: number, currency?: string, options: FormatOptions = {}): string {
    const code = (currency || this.config.currency).toUpperCase();
    const exponent = Math.max(currencyExponent(code, this.config.locale), 0);
    const trim = options.trimWholeAmounts ?? this.config.trimWholeAmounts;
    const whole = Number.isInteger(amount);
    try {
      return new Intl.NumberFormat(this.config.locale, {
        style: 'currency',
        currency: code,
        minimumFractionDigits: trim && whole ? 0 : exponent,
        maximumFractionDigits: exponent,
      }).format(amount);
    } catch {
      return `${amount} ${code}`;
    }
  }

  /**
   * Format an amount given in the currency's MINOR unit, as Stripe and the
   * backend plans store it (799 USD -> "$7.99", 500 JPY -> "¥500").
   */
  formatMinorUnits(amount: number, currency?: string, options: FormatOptions = {}): string {
    const code = (currency || this.config.currency).toUpperCase();
    const exponent = currencyExponent(code, this.config.locale);
    // Round away float noise (1999 / 100 = 19.990000000000002).
    const major = Number((amount / Math.pow(10, exponent)).toFixed(exponent));
    return this.formatCurrency(major, code, options);
  }

  getConfig(): ResolvedPaymentConfig {
    return { ...this.config };
  }
}

export default PaymentClient;
