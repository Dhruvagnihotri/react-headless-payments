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
      // Stays pending while the browser navigates to Stripe. The provider
      // already logs failures through its logger.
      await openPortal(returnUrl);
    } finally {
      // bfcache restore after Back, a cancelled navigation, or an error.
      setLoading(false);
    }
  }, [openPortal]);

  return {
    openBillingPortal,
    loading,
  };
}

export default useBilling;
