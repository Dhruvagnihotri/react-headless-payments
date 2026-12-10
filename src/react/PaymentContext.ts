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
  Plan,
  Subscription,
} from '../core/types';

export interface PaymentContextValue {
  // State
  /** Always an array (the backend's plan map is normalized, with `id` from the key). */
  plans: Plan[];
  plansLoading: boolean;
  subscription: Subscription | null;
  subscriptionLoading: boolean;

  // Actions
  /**
   * Start Stripe Checkout and redirect. `createCheckout(plan, { billingInterval })`;
   * the legacy `createCheckout(plan, trialDays)` form still works (trial days are
   * a server decision on flask-headless-payments 0.3.0+). Like `openPortal`, it
   * stays pending while the browser navigates away and settles if the page is
   * restored from the bfcache (Back button).
   */
  createCheckout: (plan: string, options?: CheckoutOptions | number) => Promise<void>;
  /** Open the Stripe billing portal; `returnUrl` must be on an allowed origin. */
  openPortal: (returnUrl?: string) => Promise<void>;
  cancelSubscription: (options?: CancelOptions) => Promise<void>;
  upgradeSubscription: (newPlan: string, billingInterval?: BillingInterval) => Promise<void>;
  refreshSubscription: () => Promise<void>;
  refreshPlans: () => Promise<void>;
  /**
   * Clear in-memory subscription state. Call from the host app's logout hook so
   * the next user (or anonymous session) never sees the previous user's plan.
   */
  clearSubscription: () => void;
  /** Poll after the Stripe redirect (`?session_id=...`). */
  getCheckoutStatus: (sessionId?: string) => Promise<CheckoutStatus>;

  // Utilities
  /** Format an amount in MAJOR units (7.99). */
  formatCurrency: (amount: number, currency?: string) => string;
  /** Format an amount in MINOR units as Stripe stores it (799 -> $7.99, JPY aware). */
  formatMinorUnits: (amount: number, currency?: string) => string;

  /**
   * True only for a live recurring Stripe subscription (active or trialing
   * with a subscription id). One-time passes and manual grants are NOT
   * subscriptions. Since 1.6.0; before that it mirrored the backend's broad
   * `is_subscribed`, which counted pass holders. Gate features with
   * `hasActiveAccess` instead.
   */
  hasSubscription: boolean;
  /** Whether the plan currently grants paid access (subscription, trial or one-time pass). */
  hasActiveAccess: boolean;
  accessType: AccessType;
  isOnTrial: boolean;

  // Feature gating helpers (based on the current plan from `plans`)
  hasFeature: (feature: string) => boolean;
  isWithinLimit: (limitKey: string, currentUsage: number) => boolean;
  canUpgrade: (targetPlan: string) => boolean;
}

export const PaymentContext = createContext<PaymentContextValue | undefined>(undefined);

export default PaymentContext;
