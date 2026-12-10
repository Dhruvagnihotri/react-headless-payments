/**
 * useCheckout - Hook for checkout operations
 */

import { useState, useCallback } from 'react';
import { usePayments } from './usePayments';
import { useLatest } from '../internal';
import type { CheckoutOptions, EmbeddedCheckoutSession } from '../../core/types';

export interface UseCheckoutOptions {
  /** Called with the Stripe Checkout URL just before the redirect (hosted mode). */
  onSuccess?: (checkoutUrl: string) => void;
  onError?: (error: string) => void;
}

export interface UseCheckoutCreate {
  (plan: string, options: CheckoutOptions & { uiMode: 'embedded' }): Promise<EmbeddedCheckoutSession | undefined>;
  (plan: string, options?: CheckoutOptions | number): Promise<EmbeddedCheckoutSession | undefined>;
}

export function useCheckout(options: UseCheckoutOptions = {}) {
  const { createCheckout: createCheckoutAction } = usePayments();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Read callbacks through a ref so an inline options object does not give
  // `createCheckout` a new identity on every render.
  const optionsRef = useLatest(options);

  const createCheckout = useCallback(
    async (plan: string, checkoutOptions?: CheckoutOptions | number): Promise<EmbeddedCheckoutSession | undefined> => {
      setLoading(true);
      setError(null);
      const base: CheckoutOptions =
        typeof checkoutOptions === 'number' ? { trialDays: checkoutOptions } : checkoutOptions ?? {};
      try {
        // Hosted mode: the provider redirects and this promise stays
        // pending, so loading stays true through the navigation.
        const result = await createCheckoutAction(plan, {
          ...base,
          onRedirect: (url: string) => {
            base.onRedirect?.(url);
            optionsRef.current.onSuccess?.(url);
          },
        });
        // Reached for embedded mode, without navigation (SSR), after a
        // bfcache restore (Back), or when the navigation was cancelled.
        setLoading(false);
        return result || undefined;
      } catch (err: any) {
        const errorMessage = err?.message || 'Checkout failed';
        setError(errorMessage);
        optionsRef.current.onError?.(errorMessage);
        setLoading(false);
        return undefined;
      }
    },
    [createCheckoutAction, optionsRef]
  ) as UseCheckoutCreate;

  return {
    createCheckout,
    loading,
    error,
  };
}

export default useCheckout;
