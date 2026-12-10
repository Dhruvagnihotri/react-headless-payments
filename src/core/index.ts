/**
 * Core exports - Framework-agnostic payment logic.
 *
 * No React and no 'use client' banner: safe in server components,
 * middleware and edge runtimes.
 */

export {
  PaymentClient,
  DEFAULT_ENDPOINTS,
  currencyExponent,
} from './PaymentClient';
export type { ResolvedPaymentConfig } from './PaymentClient';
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
} from './access';
export type { AccessOptions } from './access';
export * from './types';
export * from './errors';
