/**
 * PaymentProvider - Main React component for payments
 */

import React, { useState, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { PaymentContext, PaymentContextValue } from './PaymentContext';
import {
  PaymentClient,
  getAccessType,
  hasActiveAccess as computeHasActiveAccess,
  hasRecurringSubscription,
} from '../core/PaymentClient';
import { PaymentError } from '../core/errors';
import type {
  BillingInterval,
  CancelOptions,
  CheckoutOptions,
  PaymentConfig,
  Plan,
  Subscription,
} from '../core/types';

export interface PaymentProviderProps {
  children: ReactNode;
  config?: Partial<PaymentConfig>;
  authTokenGetter?: () => string | null;
  autoFetchOnMount?: boolean;
  onCheckoutSuccess?: (checkoutUrl: string) => void;
  onCheckoutError?: (error: string) => void;
  onSubscriptionChange?: (subscription: Subscription | null) => void;
  /**
   * Identity of the signed-in user (id or email). When it changes, or becomes
   * null, the in-memory subscription is cleared. Recommended: pass it from
   * your auth state, because a token getter that reads storage cannot tell
   * the provider that a logout happened until something re-renders it.
   */
  userKey?: string | number | null;
}

/** Hold the latest value of a prop without making callbacks depend on its identity. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/**
 * Stable key for a config object. Inline `config={{...}}` objects get a new
 * identity every render; keying on content keeps one PaymentClient (and the
 * callbacks built on it) instead of rebuilding them on every render.
 */
function configKey(config: Partial<PaymentConfig> | undefined): string {
  if (!config) return '';
  try {
    return JSON.stringify(config, Object.keys(config).sort());
  } catch {
    return String(config.apiBaseUrl);
  }
}

/**
 * Who a token belongs to: the JWT `sub` claim when the token is a JWT,
 * otherwise null (unknown). The raw token is NOT an identity: access
 * tokens rotate on every refresh for the same user.
 */
export function tokenSubject(token: string | null | undefined): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = typeof atob === 'function'
      ? atob(padded)
      : (globalThis as any).Buffer?.from(padded, 'base64').toString('binary');
    if (!decoded) return null;
    const sub = JSON.parse(decoded)?.sub;
    return sub === undefined || sub === null ? null : String(sub);
  } catch {
    return null;
  }
}

function readToken(getter: (() => string | null) | undefined): string | null {
  if (!getter) return null;
  try {
    return getter() || null;
  } catch {
    return null;
  }
}

function hasToken(getter: (() => string | null) | undefined): boolean {
  if (!getter) return false;
  try {
    return !!getter();
  } catch {
    return false;
  }
}

/**
 * Keep the returned promise pending while the browser navigates to Stripe, so
 * callers' `finally { setLoading(false) }` does not flash the button back for
 * one frame before unload.
 */
function navigateAndHold(url: string): Promise<void> {
  return new Promise<void>((resolve) => {
    // If the user comes back with the Back button and the page is restored
    // from the bfcache, settle so loading states do not stay stuck forever.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        window.removeEventListener('pageshow', onPageShow);
        resolve();
      }
    };
    window.addEventListener('pageshow', onPageShow);
    window.location.href = url;
  });
}

export const PaymentProvider: React.FC<PaymentProviderProps> = ({
  children,
  config: userConfig,
  authTokenGetter,
  autoFetchOnMount = false,
  onCheckoutSuccess,
  onCheckoutError,
  onSubscriptionChange,
  userKey,
}) => {
  if (!userConfig?.apiBaseUrl) {
    throw new Error('@headlesskits/react-headless-payments: apiBaseUrl is required in config');
  }

  const key = configKey(userConfig);
  const configRef = useLatest(userConfig);
  const getterRef = useLatest(authTokenGetter);
  const onSubscriptionChangeRef = useLatest(onSubscriptionChange);
  const onCheckoutSuccessRef = useLatest(onCheckoutSuccess);
  const onCheckoutErrorRef = useLatest(onCheckoutError);

  // One client per config content. The token getter is read through a ref,
  // so swapping it (inline arrow, user switch) never rebuilds the client.
  const client = useMemo(() => {
    const paymentClient = new PaymentClient(configRef.current as PaymentConfig);
    paymentClient.setAuthTokenGetter(() => {
      const getter = getterRef.current;
      return getter ? getter() : null;
    });
    return paymentClient;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const [plans, setPlans] = useState<Plan[]>([]);
  const [plansLoading, setPlansLoading] = useState<boolean>(autoFetchOnMount);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [subscriptionLoading, setSubscriptionLoading] = useState<boolean>(autoFetchOnMount);

  // Bumped by clearSubscription and by every refresh. A refresh that
  // resolves with a stale generation (logout, user switch, or a newer
  // refresh started meanwhile) discards its result instead of
  // resurrecting a previous user's subscription.
  const generationRef = useRef(0);
  const plansGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      plansGenerationRef.current += 1;
    };
  }, []);

  const refreshPlans = useCallback(async () => {
    const myGeneration = ++plansGenerationRef.current;
    setPlansLoading(true);
    try {
      const fetched = await client.getPlans();
      if (myGeneration !== plansGenerationRef.current) return;
      setPlans(fetched);
    } catch (error) {
      if (myGeneration !== plansGenerationRef.current) return;
      console.error('[PaymentProvider] Failed to fetch plans:', error);
      setPlans([]);
    } finally {
      if (myGeneration === plansGenerationRef.current && mountedRef.current) setPlansLoading(false);
    }
  }, [client]);

  // Side effects stay out of the state updater: React StrictMode invokes
  // updaters twice in development, which would fire the callback twice.
  const subscriptionRef = useRef<Subscription | null>(null);
  const commitSubscription = useCallback((next: Subscription | null) => {
    const changed = subscriptionRef.current !== next;
    subscriptionRef.current = next;
    setSubscription(next);
    if (changed) onSubscriptionChangeRef.current?.(next);
  }, [onSubscriptionChangeRef]);

  const refreshSubscription = useCallback(async () => {
    const myGeneration = ++generationRef.current;

    if (getterRef.current && !hasToken(getterRef.current)) {
      setSubscriptionLoading(false);
      commitSubscription(null);
      return;
    }

    setSubscriptionLoading(true);
    try {
      const sub = await client.getSubscription();
      if (myGeneration !== generationRef.current) return;
      commitSubscription(sub);
    } catch (error) {
      if (myGeneration !== generationRef.current) return;
      const status = error instanceof PaymentError ? error.statusCode : undefined;
      if (status === 401 || status === 422) {
        // Not signed in, or token expired: not an error worth logging.
        commitSubscription(null);
      } else {
        console.error('[PaymentProvider] Failed to fetch subscription:', error);
        commitSubscription(null);
      }
    } finally {
      if (myGeneration === generationRef.current && mountedRef.current) setSubscriptionLoading(false);
    }
  }, [client, commitSubscription, getterRef]);

  useEffect(() => {
    if (!autoFetchOnMount) {
      setPlansLoading(false);
      setSubscriptionLoading(false);
      return;
    }
    refreshPlans();
    if (!getterRef.current || hasToken(getterRef.current)) {
      refreshSubscription();
    } else {
      setSubscriptionLoading(false);
    }
    // Re-run when the client changes (config content), not on every getter identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFetchOnMount, client]);

  /**
   * Create a Stripe Checkout session and redirect to it.
   *
   * Accepts `createCheckout(plan, options)` or the legacy
   * `createCheckout(plan, trialDays)`. The trial length is decided by the
   * backend (0.3.0+ ignores client trial days by default).
   */
  const createCheckout = useCallback(
    async (plan: string, optionsOrTrialDays?: CheckoutOptions | number) => {
      const options: CheckoutOptions =
        typeof optionsOrTrialDays === 'number' ? { trialDays: optionsOrTrialDays } : optionsOrTrialDays ?? {};
      const cfg = configRef.current;
      try {
        const response = await client.createCheckoutSession({
          plan,
          billing_interval: options.billingInterval,
          trial_days: options.trialDays,
          success_url: options.successUrl ?? cfg?.successUrl,
          cancel_url: options.cancelUrl ?? cfg?.cancelUrl,
          promo_code: options.promoCode,
          metadata: options.metadata,
        });
        if (!response?.url) {
          throw new PaymentError('CHECKOUT_ERROR', 'Checkout session has no URL');
        }
        onCheckoutSuccessRef.current?.(response.url);
        options.onRedirect?.(response.url);
        if (typeof window !== 'undefined') {
          await navigateAndHold(response.url);
        }
      } catch (error: any) {
        console.error('[PaymentProvider] Checkout failed:', error);
        onCheckoutErrorRef.current?.(error?.message ?? 'Checkout failed');
        throw error;
      }
    },
    [client, configRef, onCheckoutErrorRef, onCheckoutSuccessRef]
  );

  const openPortal = useCallback(async (returnUrl?: string) => {
    try {
      const response = await client.createPortalSession(returnUrl);
      if (!response?.url) {
        throw new PaymentError('SUBSCRIPTION_ERROR', 'Billing portal session has no URL');
      }
      if (typeof window !== 'undefined') {
        await navigateAndHold(response.url);
      }
    } catch (error) {
      console.error('[PaymentProvider] Failed to open portal:', error);
      throw error;
    }
  }, [client]);

  const cancelSubscription = useCallback(async (options?: CancelOptions) => {
    try {
      await client.cancelSubscription(options);
    } finally {
      // Refresh even when the call failed: the server may have applied it
      // before a network error reached us, and stale UI is worse than a fetch.
      await refreshSubscription();
    }
  }, [client, refreshSubscription]);

  const upgradeSubscription = useCallback(async (newPlan: string, billingInterval?: BillingInterval) => {
    try {
      await client.upgradeSubscription(newPlan, billingInterval);
    } finally {
      await refreshSubscription();
    }
  }, [client, refreshSubscription]);

  const getCheckoutStatus = useCallback((sessionId?: string) => client.getCheckoutStatus(sessionId), [client]);

  /**
   * Clear in-memory subscription state (logout, user switch). Plans are
   * public and kept.
   */
  const clearSubscription = useCallback(() => {
    generationRef.current += 1;
    setSubscriptionLoading(false);
    commitSubscription(null);
  }, [commitSubscription]);

  /**
   * Logout / user-switch detection, run after every render:
   * - `userKey` prop changed (or became null): clear.
   * - token present -> absent: clear (logout).
   * - token subject (JWT `sub`) changed between two known values: clear
   *   (user switch). Token rotation for the same user keeps the subject, and
   *   a new getter function identity (inline arrow) is NOT treated as a switch.
   */
  const lastTokenPresentRef = useRef<boolean | null>(null);
  const lastSubjectRef = useRef<string | null>(null);
  const lastUserKeyRef = useRef<typeof userKey | undefined>(undefined);
  const userKeySeenRef = useRef(false);
  useEffect(() => {
    if (userKey !== undefined) {
      if (userKeySeenRef.current && lastUserKeyRef.current !== userKey) clearSubscription();
      userKeySeenRef.current = true;
      lastUserKeyRef.current = userKey;
    }
    if (!authTokenGetter) {
      lastTokenPresentRef.current = null;
      lastSubjectRef.current = null;
      return;
    }
    const token = readToken(authTokenGetter);
    const present = !!token;
    const subject = tokenSubject(token);
    const wasPresent = lastTokenPresentRef.current;
    const prevSubject = lastSubjectRef.current;
    lastTokenPresentRef.current = present;
    if (subject !== null) lastSubjectRef.current = subject;
    if (!present) lastSubjectRef.current = null;

    if (wasPresent === true && !present) {
      clearSubscription();
    } else if (prevSubject !== null && subject !== null && prevSubject !== subject) {
      clearSubscription();
    }
  });

  const formatCurrency = useCallback((amount: number, currency?: string) => client.formatCurrency(amount, currency), [client]);
  const formatMinorUnits = useCallback((amount: number, currency?: string) => client.formatMinorUnits(amount, currency), [client]);

  const currentPlanId = subscription?.plan_name ?? subscription?.plan ?? null;
  const currentPlan = useMemo(
    () => (currentPlanId ? plans.find((p) => p.id === currentPlanId) : undefined),
    [plans, currentPlanId]
  );

  const hasSubscription = hasRecurringSubscription(subscription);
  const activeAccess = computeHasActiveAccess(subscription);
  const accessType = getAccessType(subscription);
  const isOnTrial = subscription?.is_on_trial ?? false;

  const hasFeature = useCallback((feature: string): boolean => {
    if (!activeAccess || !currentPlan?.features) return false;
    return currentPlan.features.includes(feature);
  }, [activeAccess, currentPlan]);

  const isWithinLimit = useCallback((limitKey: string, currentUsage: number): boolean => {
    if (!currentPlan?.limits) return false;
    const limit = currentPlan.limits[limitKey];
    if (limit === undefined || limit === 'unlimited' || limit === -1) return true;
    const numeric = typeof limit === 'number' ? limit : Number(limit);
    if (Number.isNaN(numeric)) return false;
    return currentUsage < numeric;
  }, [currentPlan]);

  const canUpgrade = useCallback((targetPlan: string): boolean => {
    const target = plans.find((p) => p.id === targetPlan);
    if (!target) return false;
    if (!subscription || !activeAccess || !currentPlan) return (target.price ?? 0) > 0;
    return (target.price ?? 0) > (currentPlan.price ?? 0);
  }, [plans, subscription, activeAccess, currentPlan]);

  const contextValue: PaymentContextValue = useMemo(() => ({
    plans,
    plansLoading,
    subscription,
    subscriptionLoading,
    createCheckout,
    openPortal,
    cancelSubscription,
    upgradeSubscription,
    refreshSubscription,
    refreshPlans,
    clearSubscription,
    getCheckoutStatus,
    formatCurrency,
    formatMinorUnits,
    hasSubscription,
    hasActiveAccess: activeAccess,
    accessType,
    isOnTrial,
    hasFeature,
    isWithinLimit,
    canUpgrade,
  }), [
    plans, plansLoading, subscription, subscriptionLoading, createCheckout, openPortal,
    cancelSubscription, upgradeSubscription, refreshSubscription, refreshPlans, clearSubscription,
    getCheckoutStatus, formatCurrency, formatMinorUnits, hasSubscription, activeAccess, accessType,
    isOnTrial, hasFeature, isWithinLimit, canUpgrade,
  ]);

  return <PaymentContext.Provider value={contextValue}>{children}</PaymentContext.Provider>;
};

export default PaymentProvider;
