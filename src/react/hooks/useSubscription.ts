/**
 * useSubscription - Hook for subscription management
 */

import { useMemo } from 'react';
import { usePayments } from './usePayments';
import { parseServerDate } from '../../core/access';
import type { Plan, Subscription, SubscriptionStatus } from '../../core/types';

/** Display labels per raw status. `inactive` covers a missing or unknown status. */
export type StatusLabels = Partial<Record<SubscriptionStatus | 'inactive', string>>;

export interface UseSubscriptionOptions {
  /** Override or translate `statusLabel` per status. */
  labels?: StatusLabels;
}

export const DEFAULT_STATUS_LABELS: Required<StatusLabels> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Past Due',
  unpaid: 'Unpaid',
  incomplete: 'Incomplete',
  incomplete_expired: 'Expired',
  paused: 'Paused',
  canceled: 'Canceled',
  inactive: 'Inactive',
};

export function useSubscription<TPlan extends Plan = Plan, TSub extends Subscription = Subscription>(
  options: UseSubscriptionOptions = {}
) {
  const {
    subscription,
    subscriptionLoading,
    hasSubscription,
    hasActiveAccess,
    accessType,
    isOnTrial,
    refreshSubscription,
    cancelSubscription,
    upgradeSubscription,
    openPortal,
    effectivePlanId,
    effectivePlan,
    billingInterval,
    accessExpiresAt,
    entitlements,
    isOnPlan,
    hasEntitlement,
    freePlanId,
    locale,
  } = usePayments<TPlan, TSub>();

  const labelsKey = options.labels ? JSON.stringify(options.labels) : '';
  const computed = useMemo(() => {
    const currentPlan = subscription?.plan_name || subscription?.plan || freePlanId;
    const status = (subscription?.status || subscription?.plan_status || undefined) as SubscriptionStatus | undefined;
    const labels = { ...DEFAULT_STATUS_LABELS, ...(options.labels ?? {}) };

    // Unknown or missing status is shown as "Inactive", never "Active".
    const statusLabel = (status && labels[status]) || labels.inactive;

    const statusColor =
      status === 'active' ? 'bg-green-100 text-green-700' :
      status === 'trialing' ? 'bg-blue-100 text-blue-700' :
      status === 'past_due' || status === 'unpaid' || status === 'incomplete' ? 'bg-yellow-100 text-yellow-700' :
      'bg-gray-100 text-gray-700';

    // Backend datetimes are naive UTC ISO strings; parseServerDate reads them as UTC.
    const endDate = parseServerDate(subscription?.current_period_end ?? null);
    let periodEndFormatted = 'N/A';
    if (endDate) {
      try {
        periodEndFormatted = endDate.toLocaleDateString(locale);
      } catch {
        periodEndFormatted = endDate.toLocaleDateString();
      }
    }

    return {
      /**
       * The effective plan is `pro`: false for a canceled or expired pro
       * user (since 1.6.0). Prefer `isOnPlan(id)` for other plan ids.
       */
      isPro: effectivePlanId === 'pro',
      /** The effective plan is the free plan (no paid access right now). */
      isFree: effectivePlanId === freePlanId,
      /** The stored plan name, even when access has lapsed. Gate with `effectivePlanId`. */
      currentPlan,
      /** Raw backend status (`active`, `trialing`, ...), undefined when missing. */
      status,
      statusLabel,
      /**
       * @deprecated Tailwind class names baked into a headless library. Map
       * `status` to your own styles instead. Kept for compatibility.
       */
      statusColor,
      periodEndFormatted,
      daysUntilRenewal: subscription?.days_until_renewal || 0,
      willCancel: subscription?.cancel_at_period_end || false,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscription, effectivePlanId, freePlanId, locale, labelsKey]);

  return {
    subscription,
    loading: subscriptionLoading,
    hasSubscription,
    isSubscribed: hasSubscription, // Alias for compatibility
    hasActiveAccess,
    accessType,
    isOnTrial,
    effectivePlanId,
    effectivePlan,
    billingInterval,
    accessExpiresAt,
    entitlements,
    isOnPlan,
    hasEntitlement,
    ...computed,
    refresh: refreshSubscription,
    cancel: cancelSubscription,
    upgrade: upgradeSubscription,
    openCustomerPortal: openPortal,
  };
}

export default useSubscription;
