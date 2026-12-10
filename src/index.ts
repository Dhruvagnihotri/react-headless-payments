/**
 * @headlesskits/react-headless-payments
 * Production-ready, headless payment integration for React
 * 
 * @packageDocumentation
 */

// Main React exports
export { PaymentProvider } from './react/PaymentProvider';
export type { PaymentProviderProps } from './react/PaymentProvider';
export {
  usePayments,
  usePlans,
  useSubscription,
  useCheckout,
  useBilling,
} from './react/hooks';
export type { PaymentContextValue } from './react/PaymentContext';
export type { UseCheckoutOptions } from './react/hooks';

// Core exports (for advanced users)
export {
  PaymentClient,
  normalizePlans,
  normalizeSubscription,
  hasRecurringSubscription,
  hasActiveAccess,
  getAccessType,
  currencyExponent,
} from './core/PaymentClient';
export { PaymentError, isRetryableError, requiresAuthRefresh } from './core/errors';
export type { PaymentErrorCode } from './core/errors';

// Types
export type {
  Plan,
  Subscription,
  SubscriptionStatus,
  AccessType,
  BillingInterval,
  CheckoutOptions,
  CheckoutStatus,
  CancelOptions,
  CheckoutRequest,
  CheckoutResponse,
  ApiResponse,
  PlansResponse,
  SubscriptionResponse,
  PaymentConfig,
  PaymentEndpoints,
} from './core/types';
