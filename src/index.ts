/**
 * @headlesskits/react-headless-payments
 * Production-ready, headless payment integration for React
 *
 * @packageDocumentation
 */

// Main React exports
export { PaymentProvider } from './react/PaymentProvider';
export type { PaymentProviderProps, PaymentOperation } from './react/PaymentProvider';
export {
  usePayments,
  usePlans,
  useSubscription,
  useCheckout,
  useBilling,
  useCheckoutStatus,
} from './react/hooks';
export { DEFAULT_STATUS_LABELS } from './react/hooks/useSubscription';
export type { PaymentContextValue, CreateCheckout } from './react/PaymentContext';
export type {
  UseCheckoutOptions,
  UseCheckoutCreate,
  UseSubscriptionOptions,
  StatusLabels,
  UseCheckoutStatusOptions,
  UseCheckoutStatusResult,
} from './react/hooks';

// Core exports (also available from the framework-agnostic `/core` entry)
export { PaymentClient, DEFAULT_ENDPOINTS, currencyExponent } from './core/PaymentClient';
export type { ResolvedPaymentConfig } from './core/PaymentClient';
export {
  normalizePlans,
  normalizeSubscription,
  hasRecurringSubscription,
  hasActiveAccess,
  getAccessType,
  getEffectivePlanId,
  getBillingInterval,
  getAccessExpiresAt,
  effectiveAccess,
  isWithinPlanLimit,
  parseServerDate,
} from './core/access';
export type { AccessOptions } from './core/access';
export {
  PaymentError,
  isPaymentError,
  isRetryableError,
  requiresAuthRefresh,
  getErrorCodeFromStatus,
} from './core/errors';
export type { PaymentErrorCode } from './core/errors';

// Types
export type {
  Plan,
  PlanMode,
  Subscription,
  SubscriptionStatus,
  AccessType,
  AuthMode,
  AuthTokenGetter,
  BillingInterval,
  CheckoutOptions,
  CheckoutStatus,
  CheckoutUiMode,
  CancelOptions,
  CheckoutRequest,
  CheckoutResponse,
  EmbeddedCheckoutSession,
  EffectiveAccess,
  FormatOptions,
  ApiResponse,
  PlansResponse,
  SubscriptionResponse,
  PaymentConfig,
  PaymentEndpoints,
  PaymentLogger,
} from './core/types';
