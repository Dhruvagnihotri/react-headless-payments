/**
 * usePayments - Main hook for accessing payment functionality
 */

import { useContext } from 'react';
import { PaymentContext, PaymentContextValue } from '../PaymentContext';
import type { Plan, Subscription } from '../../core/types';

/**
 * Access the payment context. Pass your plan / subscription types to get
 * typed custom fields: `usePayments<MyPlan, MySub>()`.
 */
export function usePayments<
  TPlan extends Plan = Plan,
  TSub extends Subscription = Subscription,
>(): PaymentContextValue<TPlan, TSub> {
  const context = useContext(PaymentContext);

  if (context === undefined) {
    throw new Error('usePayments must be used within a PaymentProvider');
  }

  return context as PaymentContextValue<TPlan, TSub>;
}

export default usePayments;
