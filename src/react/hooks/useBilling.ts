/**
 * useBilling - Hook for billing portal access
 */

import { useState, useCallback } from 'react';
import { usePayments } from './usePayments';

export function useBilling() {
  const { openPortal } = usePayments();
  const [loading, setLoading] = useState(false);

  const openBillingPortal = useCallback(async (returnUrl?: string) => {
    setLoading(true);
    try {
      // Stays pending while the browser navigates to Stripe.
      await openPortal(returnUrl);
      setLoading(false); // bfcache restore after Back, or no navigation
    } catch (error) {
      setLoading(false);
      console.error('Failed to open billing portal:', error);
      throw error;
    }
  }, [openPortal]);

  return {
    openBillingPortal,
    loading,
  };
}

export default useBilling;
