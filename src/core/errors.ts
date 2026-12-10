/**
 * Error Classes for Better Error Handling
 * Provides typed errors with error codes for precise error handling
 */

/**
 * Brand shared by every copy of PaymentError. Bundlers can end up with more
 * than one copy of this module (CJS and ESM in the same app, two installed
 * versions), and `instanceof` fails across copies. `isPaymentError` checks
 * the brand instead.
 */
const PAYMENT_ERROR_BRAND = Symbol.for('@headlesskits/react-headless-payments/PaymentError');

const SNAKE_CASE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/**
 * Human messages for server codes, used only when the response carries no
 * human text of its own (flask-headless-payments 0.2.x sent bare codes such
 * as `{"error": "already_subscribed"}`).
 */
const DEFAULT_MESSAGES: Record<string, string> = {
  already_subscribed: 'You already have an active subscription.',
  no_customer: 'No billing account was found for this user.',
  no_subscription: 'No active subscription was found.',
  payment_failed: 'The payment could not be completed.',
  requires_action: 'The payment needs additional confirmation.',
  service_unavailable: 'The payment service is temporarily unavailable. Please try again.',
  invalid_redirect: 'The redirect URL is not allowed.',
  invalid_plan: 'That plan is not available.',
};

export class PaymentError extends Error {
  /**
   * Snake_case code from the server body (`code`, `error_code`, or a
   * snake_case `error` from older backends), e.g. `already_subscribed`.
   * Undefined for client-side errors (timeouts, network failures).
   */
  public serverCode?: string;
  /** Server-provided retry hint (`retryable` in the body). Undefined when not sent. */
  public retryable?: boolean;
  /** 402 `requires_action` on upgrade: confirm with Stripe.js using this secret. */
  public clientSecret?: string;
  /** 402 `requires_action` on upgrade: or send the user to this hosted invoice. */
  public hostedInvoiceUrl?: string;

  constructor(
    public code: PaymentErrorCode,
    message: string,
    public statusCode?: number,
    public details?: any
  ) {
    super(message);
    this.name = 'PaymentError';
    Object.setPrototypeOf(this, new.target.prototype);
    Object.defineProperty(this, PAYMENT_ERROR_BRAND, { value: true });
    if (details && typeof details === 'object') {
      const serverCode = extractServerCode(details);
      if (serverCode) this.serverCode = serverCode;
      if (typeof details.retryable === 'boolean') this.retryable = details.retryable;
      if (typeof details.client_secret === 'string') this.clientSecret = details.client_secret;
      if (typeof details.hosted_invoice_url === 'string') this.hostedInvoiceUrl = details.hosted_invoice_url;
    }
  }
}

export type PaymentErrorCode =
  | 'NETWORK_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'PAYMENT_FAILED'
  | 'SUBSCRIPTION_ERROR'
  | 'CHECKOUT_ERROR'
  | 'RATE_LIMIT'
  | 'SERVER_ERROR'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'CONFLICT'
  | 'SERVICE_UNAVAILABLE'
  | 'INVALID_CONFIG'
  | 'UNKNOWN';

/**
 * True for a PaymentError from any copy of this package (CJS or ESM build,
 * root or `/core` entry, or a duplicate install). Prefer it over `instanceof`.
 */
export function isPaymentError(error: unknown): error is PaymentError {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof PaymentError) return true;
  return (error as any)[PAYMENT_ERROR_BRAND] === true;
}

/** The server's snake_case code: `code`, then `error_code`, then a snake_case `error`. */
export function extractServerCode(body: any): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  for (const candidate of [body.code, body.error_code]) {
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  if (typeof body.error === 'string' && SNAKE_CASE.test(body.error)) return body.error;
  return undefined;
}

/**
 * Human message for an error response body.
 *
 * Order: `message`, then `msg` (flask-jwt-extended), then `error` when it is
 * text rather than a code, then a default for a known code, then a generic
 * message for the status.
 */
export function messageFromBody(body: any, status: number): string {
  if (body && typeof body === 'object') {
    for (const candidate of [body.message, body.msg]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate;
    }
    if (typeof body.error === 'string' && body.error.trim() && !SNAKE_CASE.test(body.error)) return body.error;
    const code = extractServerCode(body);
    if (code && DEFAULT_MESSAGES[code]) return DEFAULT_MESSAGES[code];
    if (code) return code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }
  return `Request failed: ${status}`;
}

/**
 * Convert HTTP status to error code
 */
export function getErrorCodeFromStatus(status: number): PaymentErrorCode {
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 402) return 'PAYMENT_FAILED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 422 || status === 400) return 'VALIDATION_ERROR';
  if (status === 429) return 'RATE_LIMIT';
  if (status === 503) return 'SERVICE_UNAVAILABLE';
  if (status >= 500) return 'SERVER_ERROR';
  return 'UNKNOWN';
}

const RETRYABLE_CODES: PaymentErrorCode[] = [
  'NETWORK_ERROR',
  'TIMEOUT',
  'SERVER_ERROR',
  'SERVICE_UNAVAILABLE',
  'RATE_LIMIT',
];

/**
 * Check if error is retryable. A `retryable` flag sent by the server wins
 * over the status-based default.
 */
export function isRetryableError(error: unknown): boolean {
  if (!isPaymentError(error)) return false;
  if (typeof error.retryable === 'boolean') return error.retryable;
  return RETRYABLE_CODES.includes(error.code);
}

/**
 * Check if error requires auth refresh
 */
export function requiresAuthRefresh(error: unknown): boolean {
  return isPaymentError(error) && error.code === 'UNAUTHORIZED';
}
