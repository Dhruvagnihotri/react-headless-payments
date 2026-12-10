/**
 * useCheckout - Hook for checkout operations
 */

import { useState, useCallback, useRef } from 'react';
import { usePayments } from './usePayments';
import type { CheckoutOptions } from '../../core/types';

export interface UseCheckoutOptions {
  /** Called with the Stripe Checkout URL just before the redirect. */
  onSuccess?: (checkoutUrl: string) => void;
  onError?: (error: string) => void;
}

export function useCheckout(options: UseCheckoutOptions = {}) {
  const { createCheckout: createCheckoutAction } = usePayments();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Read callbacks through a ref so an inline options object does not give
  // `createCheckout` a new identity on every render.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const createCheckout = useCallback(
    async (plan: string, checkoutOptions?: CheckoutOptions | number) => {
      setLoading(true);
      setError(null);
      const base: CheckoutOptions =
        typeof checkoutOptions === 'number' ? { trialDays: checkoutOptions } : checkoutOptions ?? {};
      try {
        // On success the provider redirects and this promise stays pending,
        // so loading stays true through the navigation (no button flash).
        await createCheckoutAction(plan, {
          ...base,
          onRedirect: (url: string) => {
            base.onRedirect?.(url);
            optionsRef.current.onSuccess?.(url);
          },
        });
        // Only reached when no navigation happened (SSR) or the page was
        // restored from the bfcache after the user pressed Back.
        setLoading(false);
      } catch (err: any) {
        const errorMessage = err?.message || 'Checkout failed';
        setError(errorMessage);
        optionsRef.current.onError?.(errorMessage);
        setLoading(false);
      }
    },
    [createCheckoutAction]
  );

  return {
    createCheckout,
    loading,
    error,
  };
}

export default useCheckout;
