/**
 * PaymentProvider - Main React component for payments
 */

import React, { useState, useEffect, useCallback, useMemo, useRef, ReactNode } from 'react';
import { PaymentContext, PaymentContextValue, CreateCheckout } from './PaymentContext';
import { PaymentClient } from '../core/PaymentClient';
import { effectiveAccess, getBillingInterval, isWithinPlanLimit } from '../core/access';
import { PaymentError, isPaymentError } from '../core/errors';
import type {
  AuthMode,
  AuthTokenGetter,
  BillingInterval,
  CancelOptions,
  CheckoutOptions,
  EmbeddedCheckoutSession,
  FormatOptions,
  PaymentConfig,
  PaymentLogger,
  Plan,
  Subscription,
} from '../core/types';
import { navigateAndHold, stableStringify, tokenSubject, useLatest } from './internal';

export { tokenSubject };

/** Operation names passed to `onError`. */
export type PaymentOperation = 'plans' | 'subscription' | 'checkout' | 'portal' | 'cancel' | 'upgrade';

export interface PaymentProviderProps<TPlan extends Plan = Plan, TSub extends Subscription = Subscription> {
  children: ReactNode;
  config?: Partial<PaymentConfig>;
  /**
   * Returns the bearer token, sync (localStorage) or async (react-headless-auth
   * `getAccessToken`). In cookie-session apps it may return null; pass
   * `isAuthenticated` or `authMode="cookie"` so the provider still fetches.
   */
  authTokenGetter?: AuthTokenGetter;
  /** Fetch plans and the subscription on mount. Default false. */
  autoFetchOnMount?: boolean;
  /**
   * Fetch the subscription when the provider sees a sign-in after mount:
   * `isAuthenticated` false -> true, `userKey` null -> value or a switch to
   * another user, or a (sync) token getter going from no token to a token.
   * Default true, independent of `autoFetchOnMount`.
   */
  autoFetchOnAuth?: boolean;
  /**
   * Authoritative signed-in state from your auth provider. When set, it
   * decides whether the subscription is fetched (instead of "does the getter
   * return a token"), which is what cookie-session apps need.
   */
  isAuthenticated?: boolean;
  /**
   * `cookie`: the session cookie authenticates requests. The subscription is
   * fetched even when the getter returns null, a 401 means signed out, and
   * the localStorage token fallback is never used. Overrides `config.authMode`.
   */
  authMode?: AuthMode;
  onCheckoutSuccess?: (checkoutUrl: string) => void;
  onCheckoutError?: (error: string) => void;
  /** Called when the subscription content changes (not on every refresh). */
  onSubscriptionChange?: (subscription: TSub | null) => void;
  /**
   * Identity of the signed-in user (id or email). A change to another user,
   * or to null, clears the in-memory subscription; null -> value is a sign-in
   * and triggers a fetch (see `autoFetchOnAuth`).
   */
  userKey?: string | number | null;
  /** Analytics: a checkout is about to be created. */
  onCheckoutStart?: (event: { plan: string; options: CheckoutOptions }) => void;
  /** Analytics: about to redirect to the billing portal. */
  onPortalOpen?: (event: { url: string }) => void;
  /** Analytics: a cancellation succeeded. */
  onCancel?: (event: { atPeriodEnd: boolean }) => void;
  /** Analytics: a plan change succeeded. */
  onUpgrade?: (event: { plan: string; billingInterval?: BillingInterval }) => void;
  /** Any failed operation. 401s on the subscription fetch (signed out) are not reported. */
  onError?: (error: unknown, context: { operation: PaymentOperation }) => void;
}

type AuthGuess = 'yes' | 'no' | 'unknown';

const isPromiseLike = <T,>(value: unknown): value is PromiseLike<T> =>
  !!value && (typeof value === 'object' || typeof value === 'function') && typeof (value as any).then === 'function';

type UserKey = string | number | null;

/**
 * Sign-in / logout implied by a change of the `userKey` and `isAuthenticated`
 * props since the last render the provider processed. Pure, so the render can
 * use it to hide stale state before the effect has acted on the change.
 */
function propTransition(
  keySeen: boolean,
  prevKey: UserKey,
  key: UserKey,
  prevAuth: boolean | undefined,
  auth: boolean | undefined,
  unkeyedAuthFetched = false
): { clear: boolean; signedIn: boolean } {
  let clear = false;
  let signedIn = false;
  if (keySeen && prevKey !== key) {
    if (key === null) clear = true;
    else if (prevKey === null) {
      if (auth !== false && !(auth === true && unkeyedAuthFetched)) signedIn = true;
    } else {
      clear = true;
      if (auth !== false) signedIn = true;
    }
  }
  if (auth !== undefined && prevAuth !== undefined && prevAuth !== auth) {
    if (auth) signedIn = true;
    else clear = true;
  }
  return { clear, signedIn };
}

export function PaymentProvider<TPlan extends Plan = Plan, TSub extends Subscription = Subscription>({
  children,
  config: userConfig,
  authTokenGetter,
  autoFetchOnMount = false,
  autoFetchOnAuth = true,
  isAuthenticated,
  authMode,
  onCheckoutSuccess,
  onCheckoutError,
  onSubscriptionChange,
  userKey,
  onCheckoutStart,
  onPortalOpen,
  onCancel,
  onUpgrade,
  onError,
}: PaymentProviderProps<TPlan, TSub>): React.ReactElement {
  if (!userConfig?.apiBaseUrl) {
    throw new Error('@headlesskits/react-headless-payments: apiBaseUrl is required in config');
  }

  const mergedConfig: Partial<PaymentConfig> = authMode ? { ...userConfig, authMode } : userConfig;
  const effectiveAuthMode: AuthMode = mergedConfig.authMode ?? 'bearer';
  const key = stableStringify(mergedConfig);
  const configRef = useLatest(mergedConfig);
  const getterRef = useLatest(authTokenGetter);
  const isAuthenticatedRef = useLatest(isAuthenticated);
  const authModeRef = useLatest(effectiveAuthMode);
  const autoFetchOnAuthRef = useLatest(autoFetchOnAuth);
  const callbacksRef = useLatest({
    onSubscriptionChange, onCheckoutSuccess, onCheckoutError, onCheckoutStart, onPortalOpen, onCancel, onUpgrade, onError,
  });

  // One client per config content. Function-valued options (fetch, logger,
  // onUnauthorized) and the token getter are read through refs, so inline
  // arrows never rebuild the client.
  const client = useMemo(() => {
    const cfg: PaymentConfig = { ...(mergedConfig as PaymentConfig) };
    if (mergedConfig.fetch) {
      cfg.fetch = ((input: any, init?: any) => (configRef.current?.fetch ?? globalThis.fetch)(input, init)) as typeof fetch;
    }
    if (mergedConfig.onUnauthorized) {
      cfg.onUnauthorized = (error) => configRef.current?.onUnauthorized?.(error);
    }
    if (mergedConfig.logger) {
      const current = (): PaymentLogger => (configRef.current?.logger || console) as PaymentLogger;
      cfg.logger = {
        error: (...args) => current().error(...args),
        warn: (...args) => (current().warn ?? current().error)(...args),
        debug: (...args) => (current().debug ?? current().error)(...args),
      };
    }
    const paymentClient = new PaymentClient(cfg);
    paymentClient.setAuthTokenGetter(() => {
      const getter = getterRef.current ?? configRef.current?.authTokenGetter;
      return getter ? getter() : null;
    });
    return paymentClient;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const logger = client.getLogger();
  const freePlanId = mergedConfig.freePlanId ?? 'free';
  const locale = mergedConfig.locale ?? 'en-US';

  const [plans, setPlans] = useState<TPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState<boolean>(autoFetchOnMount);
  const [subscription, setSubscription] = useState<TSub | null>(null);
  const [subscriptionLoading, setSubscriptionLoading] = useState<boolean>(autoFetchOnMount && isAuthenticated !== false);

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

  const reportError = useCallback((error: unknown, operation: PaymentOperation) => {
    try {
      callbacksRef.current.onError?.(error, { operation });
    } catch (callbackError) {
      logger.error('[PaymentProvider] onError threw:', callbackError);
    }
  }, [callbacksRef, logger]);

  const plansRef = useRef<TPlan[]>([]);
  const refreshPlans = useCallback(async () => {
    const myGeneration = ++plansGenerationRef.current;
    setPlansLoading(true);
    try {
      const fetched = await client.getPlans<TPlan>();
      if (myGeneration !== plansGenerationRef.current) return;
      plansRef.current = fetched;
      setPlans(fetched);
    } catch (error) {
      if (myGeneration !== plansGenerationRef.current) return;
      logger.error('[PaymentProvider] Failed to fetch plans:', error);
      reportError(error, 'plans');
      plansRef.current = [];
      setPlans([]);
    } finally {
      if (myGeneration === plansGenerationRef.current && mountedRef.current) setPlansLoading(false);
    }
  }, [client, logger, reportError]);

  // Side effects stay out of the state updater: React StrictMode invokes
  // updaters twice in development, which would fire the callback twice.
  // Identical content keeps the previous object, so a refresh that returns
  // the same subscription neither re-renders consumers nor fires the callback.
  const subscriptionRef = useRef<TSub | null>(null);
  const subscriptionKeyRef = useRef<string>(stableStringify(null));
  const commitSubscription = useCallback((next: TSub | null) => {
    const nextKey = stableStringify(next);
    if (nextKey === subscriptionKeyRef.current) return;
    subscriptionKeyRef.current = nextKey;
    subscriptionRef.current = next;
    setSubscription(next);
    callbacksRef.current.onSubscriptionChange?.(next);
  }, [callbacksRef]);

  /**
   * Is someone signed in? `isAuthenticated` wins when given. Cookie mode and
   * "no getter at all" cannot tell, so they try the request and treat a 401
   * as signed out. Otherwise the (possibly async) getter decides.
   */
  const resolveAuth = useCallback((): AuthGuess | Promise<AuthGuess> => {
    const known = isAuthenticatedRef.current;
    if (known === false) return 'no';
    if (known === true) return 'yes';
    if (authModeRef.current === 'cookie') return 'unknown';
    const getter = getterRef.current ?? configRef.current?.authTokenGetter;
    if (!getter) return 'unknown';
    let result: ReturnType<AuthTokenGetter>;
    try {
      result = getter();
    } catch {
      return 'no';
    }
    if (isPromiseLike<string | null | undefined>(result)) {
      return Promise.resolve(result).then((token) => (token ? 'yes' : 'no'), () => 'no' as const);
    }
    return result ? 'yes' : 'no';
  }, [authModeRef, getterRef, isAuthenticatedRef]);

  const refreshSubscription = useCallback(async () => {
    const myGeneration = ++generationRef.current;

    let auth = resolveAuth();
    if (isPromiseLike<AuthGuess>(auth)) {
      setSubscriptionLoading(true);
      auth = await auth;
      if (myGeneration !== generationRef.current) return;
    }
    if (auth === 'no') {
      if (mountedRef.current) setSubscriptionLoading(false);
      commitSubscription(null);
      return;
    }

    setSubscriptionLoading(true);
    try {
      const sub = await client.getSubscription<TSub>();
      if (myGeneration !== generationRef.current) return;
      commitSubscription(sub);
    } catch (error) {
      if (myGeneration !== generationRef.current) return;
      const status = isPaymentError(error) ? error.statusCode : undefined;
      if (status === 401 || status === 422) {
        // Not signed in, or token expired: there is no subscription to show.
        commitSubscription(null);
        return;
      }
      // A transient failure (network, 5xx, 503 circuit open) says nothing about
      // the user's access. Keep the last known subscription so a paying user is
      // not shown the paywall during a blip; the error still goes to onError.
      logger.error('[PaymentProvider] Failed to fetch subscription:', error);
      reportError(error, 'subscription');
    } finally {
      if (myGeneration === generationRef.current && mountedRef.current) setSubscriptionLoading(false);
    }
  }, [client, commitSubscription, logger, reportError, resolveAuth]);

  const lastUserKeyRef = useRef<UserKey>(null);
  const userKeySeenRef = useRef(false);
  const lastIsAuthenticatedRef = useRef<boolean | undefined>(undefined);
  const authSessionFetchedRef = useRef(false);
  const asyncGetterRef = useRef(false);
  // `userKey={user?.id}` is undefined when signed out: treat it as null, or a
  // logout (id -> undefined) would never clear the previous user's data.
  const currentUserKey: UserKey = userKey === undefined ? null : userKey;

  useEffect(() => {
    if (!autoFetchOnMount) {
      setPlansLoading(false);
      setSubscriptionLoading(false);
      return;
    }
    refreshPlans();
    if (isAuthenticatedRef.current === true && currentUserKey === null) {
      authSessionFetchedRef.current = true;
    }
    refreshSubscription();
    // Re-run when the client changes (config content), not on every getter identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFetchOnMount, client]);

  const navigationTimeoutMs = () => configRef.current?.navigationTimeoutMs ?? 5000;

  /**
   * Create a Stripe Checkout session and redirect to it (or, with
   * `uiMode: 'embedded'`, return the embedded session).
   *
   * Accepts `createCheckout(plan, options)` or the legacy
   * `createCheckout(plan, trialDays)`. The trial length is decided by the
   * backend (0.3.0+ ignores client trial days by default).
   */
  const createCheckout = useCallback(
    async (plan: string, optionsOrTrialDays?: CheckoutOptions | number): Promise<void | EmbeddedCheckoutSession> => {
      const options: CheckoutOptions =
        typeof optionsOrTrialDays === 'number' ? { trialDays: optionsOrTrialDays } : optionsOrTrialDays ?? {};
      const cfg = configRef.current;
      const callbacks = callbacksRef.current;
      const oneTime = plansRef.current.find((p) => p.id === plan)?.mode === 'payment';
      try {
        callbacks.onCheckoutStart?.({ plan, options });
        const response = await client.createCheckoutSession({
          plan,
          billing_interval: oneTime ? undefined : options.billingInterval,
          trial_days: options.trialDays,
          success_url: options.successUrl ?? cfg?.successUrl,
          cancel_url: options.cancelUrl ?? cfg?.cancelUrl,
          promo_code: options.promoCode,
          metadata: options.metadata,
          ui_mode: options.uiMode === 'embedded' ? 'embedded' : undefined,
        });
        if (options.uiMode === 'embedded') {
          if (!response?.client_secret) {
            throw new PaymentError('CHECKOUT_ERROR', 'Embedded checkout session has no client secret');
          }
          return { clientSecret: response.client_secret, sessionId: response.session_id };
        }
        if (!response?.url) {
          throw new PaymentError('CHECKOUT_ERROR', 'Checkout session has no URL');
        }
        callbacks.onCheckoutSuccess?.(response.url);
        options.onRedirect?.(response.url);
        if (typeof window !== 'undefined') {
          await navigateAndHold(response.url, navigationTimeoutMs());
        }
      } catch (error: any) {
        logger.error('[PaymentProvider] Checkout failed:', error);
        callbacksRef.current.onCheckoutError?.(error?.message ?? 'Checkout failed');
        reportError(error, 'checkout');
        throw error;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, configRef, callbacksRef, logger, reportError]
  ) as CreateCheckout;

  const openPortal = useCallback(async (returnUrl?: string) => {
    try {
      // 1.5.x took no argument, so `onClick={openPortal}` passes a click
      // event here. Only a string is a return URL.
      const response = await client.createPortalSession(typeof returnUrl === 'string' ? returnUrl : undefined);
      if (!response?.url) {
        throw new PaymentError('SUBSCRIPTION_ERROR', 'Billing portal session has no URL');
      }
      callbacksRef.current.onPortalOpen?.({ url: response.url });
      if (typeof window !== 'undefined') {
        await navigateAndHold(response.url, navigationTimeoutMs());
      }
    } catch (error) {
      logger.error('[PaymentProvider] Failed to open portal:', error);
      reportError(error, 'portal');
      throw error;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, callbacksRef, logger, reportError]);

  const cancelSubscription = useCallback(async (options?: CancelOptions) => {
    try {
      await client.cancelSubscription(options);
      callbacksRef.current.onCancel?.({ atPeriodEnd: options?.atPeriodEnd ?? true });
    } catch (error) {
      reportError(error, 'cancel');
      throw error;
    } finally {
      // Refresh even when the call failed: the server may have applied it
      // before a network error reached us, and stale UI is worse than a fetch.
      await refreshSubscription();
    }
  }, [client, callbacksRef, refreshSubscription, reportError]);

  const upgradeSubscription = useCallback(async (newPlan: string, billingInterval?: BillingInterval) => {
    // Keep a yearly subscriber yearly: the server defaults a missing interval to monthly.
    const interval = billingInterval ?? getBillingInterval(subscriptionRef.current) ?? undefined;
    try {
      await client.upgradeSubscription(newPlan, interval);
      callbacksRef.current.onUpgrade?.({ plan: newPlan, billingInterval: interval });
    } catch (error) {
      reportError(error, 'upgrade');
      throw error;
    } finally {
      await refreshSubscription();
    }
  }, [client, callbacksRef, refreshSubscription, reportError]);

  const getCheckoutStatus = useCallback(
    (sessionId?: string, options?: { signal?: AbortSignal }) => client.getCheckoutStatus(sessionId, options),
    [client]
  );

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
   * Sign-in, logout and user-switch detection, run after every render.
   *
   * Clears (logout or switch):
   * - `userKey` becomes null, or changes between two non-null values;
   * - `isAuthenticated` true -> false;
   * - without `isAuthenticated`: a sync token getter goes from a token to none;
   * - the token's JWT `sub` changes between two known values.
   *
   * Signs in (fetches when `autoFetchOnAuth`, default true):
   * - `userKey` null -> value (NOT a switch: nothing is cleared, so an
   *   in-flight fetch started at login is not discarded), or a switch;
   * - `isAuthenticated` false -> true;
   * - without `isAuthenticated`: a sync token getter goes from none to a token.
   *
   * Token rotation for the same user keeps the subject, and a new getter
   * function identity (inline arrow) is not treated as a change. Async
   * getters are not polled on render; pass `userKey` or `isAuthenticated`.
   */
  const lastTokenPresentRef = useRef<boolean | null>(null);
  const lastSubjectRef = useRef<string | null>(null);

  // The detection effect below runs after this render commits, and child
  // effects run before it. Without this, the render where the auth props
  // change would show children the previous user's subscription (logout,
  // switch) or "loaded, no subscription" (sign-in), so a gate could redirect
  // a paying user to the paywall. Refs are only written in the effect.
  const pending = propTransition(
    userKeySeenRef.current,
    lastUserKeyRef.current,
    currentUserKey,
    lastIsAuthenticatedRef.current,
    isAuthenticated,
    authSessionFetchedRef.current
  );
  const visibleSubscription = pending.clear ? null : subscription;
  const visibleSubscriptionLoading =
    pending.clear && !pending.signedIn ? false : subscriptionLoading || (pending.signedIn && autoFetchOnAuth);

  useEffect(() => {
    const prevKey = lastUserKeyRef.current;
    let { clear, signedIn } = propTransition(
      userKeySeenRef.current,
      prevKey,
      currentUserKey,
      lastIsAuthenticatedRef.current,
      isAuthenticated,
      authSessionFetchedRef.current
    );
    if (clear) {
      authSessionFetchedRef.current = false;
    } else if (
      prevKey === null &&
      currentUserKey !== null &&
      isAuthenticated === true &&
      authSessionFetchedRef.current
    ) {
      authSessionFetchedRef.current = false;
    }
    userKeySeenRef.current = true;
    lastUserKeyRef.current = currentUserKey;
    if (isAuthenticated !== undefined) lastIsAuthenticatedRef.current = isAuthenticated;

    if (authTokenGetter && !asyncGetterRef.current) {
      let token: string | null = null;
      let sync = true;
      try {
        const result = authTokenGetter();
        if (isPromiseLike(result)) {
          sync = false;
          asyncGetterRef.current = true;
          Promise.resolve(result).catch(() => {});
        } else {
          token = result || null;
        }
      } catch {
        token = null;
      }
      if (sync) {
        const present = !!token;
        const subject = tokenSubject(token);
        const wasPresent = lastTokenPresentRef.current;
        const prevSubject = lastSubjectRef.current;
        lastTokenPresentRef.current = present;
        if (subject !== null) lastSubjectRef.current = subject;
        if (!present) lastSubjectRef.current = null;

        const tokenDecides = isAuthenticated === undefined;
        if (wasPresent === true && !present) {
          if (tokenDecides) clear = true;
        } else if (wasPresent === false && present) {
          if (tokenDecides) signedIn = true;
        } else if (prevSubject !== null && subject !== null && prevSubject !== subject) {
          clear = true;
          signedIn = true;
        }
      }
    } else if (!authTokenGetter) {
      lastTokenPresentRef.current = null;
      lastSubjectRef.current = null;
    }

    if (clear) {
      authSessionFetchedRef.current = false;
      clearSubscription();
    }
    if (signedIn && autoFetchOnAuthRef.current) {
      authSessionFetchedRef.current = isAuthenticated === true && currentUserKey === null;
      void refreshSubscription();
    }
  });

  const formatCurrency = useCallback(
    (amount: number, currency?: string, options?: FormatOptions) => client.formatCurrency(amount, currency, options),
    [client]
  );
  const formatMinorUnits = useCallback(
    (amount: number, currency?: string, options?: FormatOptions) => client.formatMinorUnits(amount, currency, options),
    [client]
  );

  const access = useMemo(
    () => effectiveAccess<TPlan>(visibleSubscription, plans, { freePlanId }),
    [visibleSubscription, plans, freePlanId]
  );
  const isOnTrial = visibleSubscription?.is_on_trial ?? false;

  const hasFeature = useCallback(
    (feature: string): boolean => !!access.plan?.features?.includes(feature),
    [access]
  );
  const hasEntitlement = useCallback((name: string): boolean => access.entitlements.includes(name), [access]);
  const isWithinLimit = useCallback(
    (limitKey: string, currentUsage: number): boolean => isWithinPlanLimit(access.plan, limitKey, currentUsage),
    [access]
  );
  const isOnPlan = useCallback((planId: string): boolean => access.planId === planId, [access]);

  const canUpgrade = useCallback((targetPlan: string): boolean => {
    const target = plans.find((p) => p.id === targetPlan);
    if (!target) return false;
    if (!access.hasActiveAccess || !access.plan) return (target.price ?? 0) > 0;
    return (target.price ?? 0) > (access.plan.price ?? 0);
  }, [plans, access]);

  const contextValue: PaymentContextValue<TPlan, TSub> = useMemo(() => ({
    plans,
    plansLoading,
    subscription: visibleSubscription,
    subscriptionLoading: visibleSubscriptionLoading,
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
    locale,
    freePlanId,
    hasSubscription: access.hasRecurringSubscription,
    hasActiveAccess: access.hasActiveAccess,
    accessType: access.accessType,
    isOnTrial,
    effectivePlanId: access.planId,
    effectivePlan: access.plan,
    billingInterval: access.billingInterval,
    accessExpiresAt: access.accessExpiresAt,
    entitlements: access.entitlements,
    hasFeature,
    hasEntitlement,
    isWithinLimit,
    isOnPlan,
    canUpgrade,
  }), [
    plans, plansLoading, visibleSubscription, visibleSubscriptionLoading, createCheckout, openPortal,
    cancelSubscription, upgradeSubscription, refreshSubscription, refreshPlans, clearSubscription,
    getCheckoutStatus, formatCurrency, formatMinorUnits, locale, freePlanId, access, isOnTrial,
    hasFeature, hasEntitlement, isWithinLimit, isOnPlan, canUpgrade,
  ]);

  // createElement instead of JSX: no react/jsx-runtime import, which React 17
  // cannot resolve from native ESM (it has no package `exports`).
  return React.createElement(PaymentContext.Provider, { value: contextValue }, children);
}

export default PaymentProvider;
