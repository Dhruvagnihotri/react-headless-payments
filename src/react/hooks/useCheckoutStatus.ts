/**
 * useCheckoutStatus - poll `/checkout/status` after the Stripe redirect
 * until the purchase is applied (the webhook may land a few seconds later).
 */

import { useEffect, useState } from 'react';
import { usePayments } from './usePayments';
import { useLatest } from '../internal';
import { isRetryableError } from '../../core/errors';
import type { CheckoutStatus } from '../../core/types';

export interface UseCheckoutStatusOptions {
  /** First delay between polls (default 1500 ms). */
  intervalMs?: number;
  /** Delay multiplier after each poll (default 1.5). */
  backoff?: number;
  /** Upper bound for the delay (default 10000 ms). */
  maxIntervalMs?: number;
  /** Stop polling after this long (default 60000 ms); `timedOut` becomes true. */
  timeoutMs?: number;
  /** Default true. Set false to wait (for example until auth has loaded). */
  enabled?: boolean;
  /** Refresh the provider's subscription once ready (default true). */
  refreshOnReady?: boolean;
  /** Called once when the status reports `ready`. */
  onReady?: (status: CheckoutStatus) => void;
}

export interface UseCheckoutStatusResult {
  status: CheckoutStatus | null;
  ready: boolean;
  /** True while polling. */
  loading: boolean;
  timedOut: boolean;
  /** Last error. Retryable errors (network, 5xx, 429) keep polling; others stop it. */
  error: unknown;
}

const INITIAL: UseCheckoutStatusResult = { status: null, ready: false, loading: false, timedOut: false, error: null };

/**
 * Poll the checkout status for `sessionId` with exponential backoff. Each
 * request carries an AbortSignal that is aborted on unmount or when the
 * session id changes, so no state update lands after cleanup.
 *
 *   const sessionId = useSearchParams().get('session_id');
 *   const { ready, timedOut, status } = useCheckoutStatus(sessionId);
 */
export function useCheckoutStatus(
  sessionId: string | null | undefined,
  options: UseCheckoutStatusOptions = {}
): UseCheckoutStatusResult {
  const { getCheckoutStatus, refreshSubscription } = usePayments();
  const {
    intervalMs = 1500,
    backoff = 1.5,
    maxIntervalMs = 10000,
    timeoutMs = 60000,
    enabled = true,
  } = options;
  const optionsRef = useLatest(options);
  const [state, setState] = useState<UseCheckoutStatusResult>(INITIAL);

  useEffect(() => {
    if (!enabled || !sessionId) {
      setState(INITIAL);
      return;
    }
    const controller = new AbortController();
    const deadline = Date.now() + timeoutMs;
    let delay = Math.max(0, intervalMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState({ ...INITIAL, loading: true });

    const poll = async () => {
      try {
        const status = await getCheckoutStatus(sessionId, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (status?.ready) {
          if (optionsRef.current.refreshOnReady !== false) await refreshSubscription();
          if (controller.signal.aborted) return;
          setState({ status, ready: true, loading: false, timedOut: false, error: null });
          optionsRef.current.onReady?.(status);
          return;
        }
        setState((prev) => ({ ...prev, status, error: null }));
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!isRetryableError(error)) {
          setState((prev) => ({ ...prev, loading: false, error }));
          return;
        }
        setState((prev) => ({ ...prev, error }));
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        setState((prev) => ({ ...prev, loading: false, timedOut: true }));
        return;
      }
      timer = setTimeout(poll, Math.min(delay, remaining));
      delay = Math.min(delay * Math.max(1, backoff), maxIntervalMs);
    };
    void poll();

    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [sessionId, enabled, intervalMs, backoff, maxIntervalMs, timeoutMs, getCheckoutStatus, refreshSubscription, optionsRef]);

  return state;
}

export default useCheckoutStatus;
