/**
 * useSubscription - Hook for subscription management
 */

import { useMemo } from 'react';
import { usePayments } from './usePayments';

export function useSubscription() {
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
    plans,
  } = usePayments();
  
  // Computed properties for backward compatibility
  const computed = useMemo(() => {
    const currentPlan = subscription?.plan_name || subscription?.plan || 'free';
    const status = subscription?.status || subscription?.plan_status;
    
    // Status label
    // Unknown or missing status is no longer shown as "Active".
    const statusLabel =
      status === 'active' ? 'Active' :
      status === 'trialing' ? 'Trial' :
      status === 'past_due' ? 'Past Due' :
      status === 'unpaid' ? 'Unpaid' :
      status === 'incomplete' ? 'Incomplete' :
      status === 'incomplete_expired' ? 'Expired' :
      status === 'paused' ? 'Paused' :
      status === 'canceled' ? 'Canceled' :
      'Inactive';

    // Status color classes
    const statusColor =
      status === 'active' ? 'bg-green-100 text-green-700' :
      status === 'trialing' ? 'bg-blue-100 text-blue-700' :
      status === 'past_due' || status === 'unpaid' || status === 'incomplete' ? 'bg-yellow-100 text-yellow-700' :
      'bg-gray-100 text-gray-700';
    
    // Backend datetimes are naive UTC ISO strings ("2026-01-01T00:00:00");
    // without a zone suffix the browser would read them as local time.
    const rawEnd = subscription?.current_period_end;
    const needsUtcSuffix = !!rawEnd && rawEnd.includes('T') && !/([zZ]|[+-]\d{2}:?\d{2})$/.test(rawEnd);
    const endDate = rawEnd ? new Date(needsUtcSuffix ? `${rawEnd}Z` : rawEnd) : null;
    const periodEndFormatted = endDate && !Number.isNaN(endDate.getTime())
      ? endDate.toLocaleDateString()
      : 'N/A';
    
    // Days until renewal
    const daysUntilRenewal = subscription?.days_until_renewal || 0;
    
    // Will cancel at period end
    const willCancel = subscription?.cancel_at_period_end || false;
    
    return {
      isPro: currentPlan === 'pro',
      isFree: currentPlan === 'free' || !subscription,
      currentPlan,
      status,
      statusLabel,
      statusColor,
      periodEndFormatted,
      daysUntilRenewal,
      willCancel,
    };
  }, [subscription]);
  
  return {
    subscription,
    loading: subscriptionLoading,
    hasSubscription,
    isSubscribed: hasSubscription, // Alias for compatibility
    hasActiveAccess,
    accessType,
    isOnTrial,
    ...computed, // Spread all computed properties
    refresh: refreshSubscription,
    cancel: cancelSubscription,
    upgrade: upgradeSubscription,
    openCustomerPortal: openPortal,
  };
}

export default useSubscription;
