/**
 * React Context for Payments
 */

import { createContext } from 'react';
import type {
  AccessType,
  BillingInterval,
  CancelOptions,
  CheckoutOptions,
  CheckoutStatus,
  EmbeddedCheckoutSession,
  FormatOptions,
  Plan,
  Subscription,
} from '../core/types';

/**
 * `createCheckout` resolves with the embedded session when called with
 * `{ uiMode: 'embedded' }`; otherwise it redirects and resolves with nothing.
 */
export interface CreateCheckout {
  (plan: string, options: CheckoutOptions & { uiMode: 'embedded' }): Promise<EmbeddedCheckoutSession>;
  (plan: string, options?: CheckoutOptions | number): Promise<void | EmbeddedCheckoutSession>;
}

export interface PaymentContextValue<TPlan extends Plan = Plan, TSub extends Subscription = Subscription> {
  // State
  /** Always an array (the backend's plan map is normalized, with `id` from the key). */
  plans: TPlan[];
  plansLoading: boolean;
  subscription: TSub | null;
  subscriptionLoading: boolean;

  // Actions
  /**
   * Start Stripe Checkout. `createCheckout(plan, { billingInterval })`; the
   * legacy `createCheckout(plan, trialDays)` form still works (trial days are
   * a server decision on flask-headless-payments 0.3.0+).
   *
   * Hosted mode (default) redirects and stays pending while the browser
   * navigates away. It settles if the page is restored from the bfcache
   * (Back), or if the page is still visible after `navigationTimeoutMs`
   * (navigation cancelled, for example by a beforeunload prompt).
   *
   * `{ uiMode: 'embedded' }` does not redirect and resolves with
   * `{ clientSecret, sessionId }` for Stripe Embedded Checkout (0.3.0+).
   */
  createCheckout: CreateCheckout;
  /** Open the Stripe billing portal; `returnUrl` must be on an allowed origin. */
  openPortal: (returnUrl?: string) => Promise<void>;
  cancelSubscription: (options?: CancelOptions) => Promise<void>;
  /**
   * Change plan. Without `billingInterval`, the current subscription's
   * interval is kept when known (the server would otherwise default to monthly).
   */
  upgradeSubscription: (newPlan: string, billingInterval?: BillingInterval) => Promise<void>;
  refreshSubscription: () => Promise<void>;
  refreshPlans: () => Promise<void>;
  /**
   * Clear in-memory subscription state. Call from the host app's logout hook so
   * the next user (or anonymous session) never sees the previous user's plan.
   */
  clearSubscription: () => void;
  /** Poll after the Stripe redirect (`?session_id=...`). See also `useCheckoutStatus`. */
  getCheckoutStatus: (sessionId?: string, options?: { signal?: AbortSignal }) => Promise<CheckoutStatus>;

  // Utilities
  /** Format an amount in MAJOR units (7.99). */
  formatCurrency: (amount: number, currency?: string, options?: FormatOptions) => string;
  /** Format an amount in MINOR units as Stripe stores it (799 -> $7.99, JPY aware). */
  formatMinorUnits: (amount: number, currency?: string, options?: FormatOptions) => string;
  /** `config.locale` (default en-US), for formatting dates consistently with prices. */
  locale: string;
  /** `config.freePlanId` (default `free`). */
  freePlanId: string;

  /**
   * True only for a live recurring Stripe subscription (active or trialing
   * with a subscription id). One-time passes and manual grants are NOT
   * subscriptions. Gate features with `hasActiveAccess` or `hasEntitlement`.
   */
  hasSubscription: boolean;
  /** Whether the plan currently grants paid access (subscription, trial or one-time pass). */
  hasActiveAccess: boolean;
  accessType: AccessType;
  isOnTrial: boolean;
  /**
   * Plan whose features and limits apply now: the subscribed plan while
   * access is granted, otherwise the free plan. Server `effective_plan`
   * (0.3.0+) when sent, derived otherwise.
   */
  effectivePlanId: string;
  /** The `plans` entry for `effectivePlanId` (undefined until plans load). */
  effectivePlan: TPlan | undefined;
  /** Interval of the recurring subscription, or null. */
  billingInterval: BillingInterval | null;
  /** When the current access ends (ISO UTC), or null if it renews or there is none. */
  accessExpiresAt: string | null;
  /** Server `entitlements` (0.3.0+) when sent, otherwise the effective plan's features. */
  entitlements: string[];

  // Feature gating helpers (all based on the effective plan)
  /** Feature listed on the effective plan. Free users get the free plan's features. */
  hasFeature: (feature: string) => boolean;
  /** Server entitlement when sent, otherwise the effective plan's features. */
  hasEntitlement: (name: string) => boolean;
  /** Usage under the effective plan's limit. Missing, -1 or 'unlimited' means no limit. */
  isWithinLimit: (limitKey: string, currentUsage: number) => boolean;
  /** Whether the effective plan is `planId`. */
  isOnPlan: (planId: string) => boolean;
  canUpgrade: (targetPlan: string) => boolean;
}

export const PaymentContext = createContext<PaymentContextValue<any, any> | undefined>(undefined);

export default PaymentContext;
