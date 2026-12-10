/**
 * Core exports - Framework-agnostic payment logic
 */

export {
  PaymentClient,
  normalizePlans,
  normalizeSubscription,
  hasRecurringSubscription,
  hasActiveAccess,
  getAccessType,
  currencyExponent,
} from './PaymentClient';
export * from './types';
export * from './errors';
