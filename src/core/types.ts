/**
 * Core type definitions for @headlesskits/react-headless-payments
 * Framework-agnostic types
 */

export type BillingInterval = 'month' | 'year';

export interface Plan {
  /** Plan key (e.g. 'pro'). Filled from the object key when the backend returns a map. */
  id: string;
  name: string;
  description?: string;
  /** Price in the currency's minor unit (cents for USD), as configured on the backend. */
  price: number;
  currency: string;
  interval: BillingInterval;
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
  promo_code?: string;
  metadata?: Record<string, any>;
}

export interface CheckoutOptions {
  billingInterval?: BillingInterval;
  successUrl?: string;
  cancelUrl?: string;
  promoCode?: string;
  metadata?: Record<string, any>;
  /** @deprecated see CheckoutRequest.trial_days */
  trialDays?: number;
  /** Called with the Stripe Checkout URL right before the browser is redirected. */
  onRedirect?: (checkoutUrl: string) => void;
}

export interface CheckoutResponse {
  url: string;
  session_id?: string;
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

export interface PaymentConfig {
  apiBaseUrl: string;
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
