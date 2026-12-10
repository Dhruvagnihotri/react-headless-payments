/**
 * usePlans - Hook for accessing pricing plans
 */

import { usePayments } from './usePayments';
import type { Plan } from '../../core/types';

export function usePlans<TPlan extends Plan = Plan>() {
  const { plans, plansLoading, refreshPlans, formatCurrency, formatMinorUnits } = usePayments<TPlan>();

  return {
    plans,
    loading: plansLoading,
    refreshPlans,
    formatCurrency,
    /** Plan prices are in minor units (cents): use this for `plan.price`. */
    formatMinorUnits,
  };
}

export default usePlans;
