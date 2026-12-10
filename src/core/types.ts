/**
 * Core type definitions for @headlesskits/react-headless-payments
 * Framework-agnostic types
 */

import type { PaymentError } from './errors';

export type BillingInterval = 'month' | 'year';

/** `subscription` (recurring, the default) or `payment` (one-time purchase, flask-headless-payments 0.3.0+). */
export type PlanMode = 'subscription' | 'payment';

export interface Plan {
  /** Plan key (e.g. 'pro'). Filled from the object key when the backend returns a map. */
  id: string;
  name: string;
  description?: string;
  /** Price in the currency's minor unit (cents for USD), as configured on the backend. */
  price: number;
  currency: string;
  /**
   * Optional: flask-headless-payments does not send it (plans can carry both
   * a monthly and a yearly price). Optional since 1.6.0.
   */
  interval?: BillingInterval;
  /** 0.3.0+: `payment` for a one-time product. Missing means recurring. */
  mode?: PlanMode;
  /** 0.3.0+, one-time products: how many days of access a purchase grants. */
  access_days?: number | null;
  stripe_price_id?: string;
  price_id?: string | null;
  priceId?: string;
  features?: string[];
  limits?: Record<string, number | string>;
  metadata?: Record<string, any>;
  popular?: boolean;
  [key: string]: any;
}

export type SubscriptionStatus =
  | 'active'
  | 'trialing'
  | 'past_due'
  | 'canceled'
  | 'unpaid'
  | 'incomplete'
  | 'incomplete_expired'
  | 'paused';

/**
 * What kind of access the user has (flask-headless-payments 0.3.0+).
 * - `subscription`: live recurring subscription
 * - `trial`: trialing (with or without a Stripe subscription)
 * - `non_recurring`: paid access without a recurring subscription
 *   (one-time pass, admin grant)
 * - `past_due`: recurring subscription in dunning
 * - `none`: no paid access
 */
export type AccessType = 'subscription' | 'trial' | 'non_recurring' | 'past_due' | 'none';

export interface Subscription {
  id?: string;
  user_id?: string;
  /** Normalized plan key. Older clients read `plan`; the backend sends `plan_name`. */
  plan: string;
  plan_name?: string;
  status?: SubscriptionStatus;
  plan_status?: SubscriptionStatus | null;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
  current_period_start?: string | null;
  current_period_end?: string | null;
  cancel_at_period_end?: boolean;
  trial_start?: string | null;
  trial_end?: string | null;
  /**
   * flask-headless-payments 0.3.0+: true only for a live recurring Stripe
   * subscription. Older backends sent `plan_status in (active, trialing)`.
   */
  is_subscribed?: boolean;
  /** 0.3.0+: same as `is_subscribed`, named explicitly. */
  has_recurring_subscription?: boolean;
  /** 0.3.0+: whether the plan currently grants paid access (pass, trial or subscription). */
  has_active_access?: boolean;
  /** 0.3.0+ */
  access_type?: AccessType;
  is_on_trial?: boolean;
  days_until_renewal?: number | null;
  /** 0.3.0+: interval of the live recurring subscription, or null. */
  billing_interval?: BillingInterval | null;
  /** 0.3.0+: `plan_name` while access is granted, otherwise the free plan id. */
  effective_plan?: string;
  /** 0.3.0+: when the current access ends (ISO UTC), or null if it renews or there is none. */
  access_expires_at?: string | null;
  /** 0.3.0+: feature names the user may use right now. */
  entitlements?: string[];
}

export interface CheckoutRequest {
  plan: string;
  /** Monthly by default. Requires a yearly price on the backend plan. */
  billing_interval?: BillingInterval;
  /**
   * @deprecated Ignored by flask-headless-payments 0.3.0+ unless the backend
   * opts in with PAYMENTSVC_ALLOW_CLIENT_TRIAL_DAYS (and then it can only
   * shorten the server's trial). Trial length is a server decision.
   */
  trial_days?: number;
  success_url?: string;
  cancel_url?: string;
  /** 0.3.0+. Older backends ignore it. */
  promo_code?: string;
  /**
   * Not trusted by the server: flask-headless-payments ignores client
   * metadata (0.2.x) or stores it as untrusted annotation. Never put
   * anything here that the server should act on.
   */
  metadata?: Record<string, any>;
  /** 0.3.0+: `embedded` returns `{client_secret, session_id}` instead of `{url}`. */
  ui_mode?: CheckoutUiMode;
}

/** `hosted` (redirect to Stripe, the default) or `embedded` (Stripe Embedded Checkout). */
export type CheckoutUiMode = 'hosted' | 'embedded';

export interface CheckoutOptions {
  /** Ignored for one-time plans (`mode: 'payment'`). */
  billingInterval?: BillingInterval;
  successUrl?: string;
  cancelUrl?: string;
  /** Sent as `promo_code`. Requires flask-headless-payments 0.3.0+; older backends ignore it. */
  promoCode?: string;
  /** See CheckoutRequest.metadata: not trusted by the server. */
  metadata?: Record<string, any>;
  /**
   * `embedded`: do not redirect; `createCheckout` resolves with
   * `{ clientSecret, sessionId }` for Stripe Embedded Checkout (0.3.0+).
   */
  uiMode?: CheckoutUiMode;
  /** @deprecated see CheckoutRequest.trial_days */
  trialDays?: number;
  /** Called with the Stripe Checkout URL right before the browser is redirected. */
  onRedirect?: (checkoutUrl: string) => void;
}

export interface CheckoutResponse {
  /** Hosted mode. */
  url?: string;
  session_id?: string;
  /** Embedded mode (0.3.0+). */
  client_secret?: string;
}

/** Result of `createCheckout(plan, { uiMode: 'embedded' })`. */
export interface EmbeddedCheckoutSession {
  clientSecret: string;
  sessionId?: string;
}

export interface CheckoutStatus {
  status: string;
  plan: string;
  plan_status?: string | null;
  ready: boolean;
  message?: string;
  /** Live recurring subscription. */
  has_subscription: boolean;
  /** 0.3.0+ */
  access_type?: AccessType;
  /** 0.3.0+ */
  is_recurring?: boolean;
}

export interface CancelOptions {
  /** Default true: keep access until the end of the paid period. */
  atPeriodEnd?: boolean;
}

export interface ApiResponse<T = any> {
  success?: boolean;
  data?: T;
  error?: string;
  message?: string;
  [key: string]: any;
}

export interface PlansResponse {
  /** flask-headless-payments returns an object keyed by plan id; arrays are accepted too. */
  plans: Plan[] | Record<string, Omit<Plan, 'id'> & { id?: string }>;
}

export interface SubscriptionResponse {
  subscription: Subscription | null;
  has_subscription?: boolean;
}

/** Where log output goes. Defaults to `console`; pass `false` to silence. */
export interface PaymentLogger {
  error: (...args: any[]) => void;
  warn?: (...args: any[]) => void;
  debug?: (...args: any[]) => void;
}

/** `bearer` (default): send `Authorization` from the token getter. `cookie`: rely on the session cookie. */
export type AuthMode = 'bearer' | 'cookie';

/** May be sync (localStorage) or async (react-headless-auth `getAccessToken`). */
export type AuthTokenGetter = () => string | null | undefined | Promise<string | null | undefined>;

export interface PaymentConfig {
  apiBaseUrl: string;
  /**
   * Bearer token source for core (non-React) use. Same as calling
   * `client.setAuthTokenGetter()`; `<PaymentProvider authTokenGetter>` takes
   * precedence when both are set.
   */
  authTokenGetter?: AuthTokenGetter;
  apiPrefix?: string;
  successUrl?: string;
  cancelUrl?: string;
  portalUrl?: string;
  currency?: string;
  locale?: string;
  customHeaders?: Record<string, string>;
  debug?: boolean;
  /** Request timeout in milliseconds (default 30000). */
  timeoutMs?: number;
  /** Override individual endpoint paths (relative to `apiPrefix`). */
  endpoints?: Partial<PaymentEndpoints>;
  /** Custom fetch (tests, instrumentation, SSR polyfills). Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Called whenever a request comes back 401 (for example to trigger a token refresh). */
  onUnauthorized?: (error: PaymentError) => void;
  /** Default `console`. `false` silences all output. */
  logger?: PaymentLogger | false;
  /**
   * `cookie`: never read the `auth_access_token` localStorage fallback, and
   * do not require a token before fetching the subscription.
   */
  authMode?: AuthMode;
  /** fetch `credentials` (default `include`, so session cookies are sent). */
  credentials?: RequestCredentials;
  /** Id of the free plan (default `free`), used to derive access on pre-0.3.0 backends. */
  freePlanId?: string;
  /** Format whole amounts without decimals ($8 instead of $8.00). Default false. */
  trimWholeAmounts?: boolean;
  /**
   * How long a checkout or portal promise waits for the browser to leave the
   * page before settling (default 5000 ms). A navigation cancelled by a
   * beforeunload prompt would otherwise leave it pending forever.
   */
  navigationTimeoutMs?: number;
}

export interface FormatOptions {
  /** Drop the decimals when the amount is whole ($8 instead of $8.00). */
  trimWholeAmounts?: boolean;
}

/** Result of `effectiveAccess(subscription, plans)`. */
export interface EffectiveAccess<TPlan extends Plan = Plan> {
  /** Plan whose features and limits apply now: the paid plan while access is granted, else the free plan. */
  planId: string;
  plan: TPlan | undefined;
  hasActiveAccess: boolean;
  hasRecurringSubscription: boolean;
  accessType: AccessType;
  billingInterval: BillingInterval | null;
  accessExpiresAt: string | null;
  /** Server `entitlements` when sent, otherwise the effective plan's features. */
  entitlements: string[];
}

export interface PaymentEndpoints {
  plans: string;
  subscription: string;
  checkout: string;
  checkoutStatus: string;
  portal: string;
  cancel: string;
  upgrade: string;
  webhook: string;
}
