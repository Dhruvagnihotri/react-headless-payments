# Changelog

## 1.6.0

### Fixed
- **`plans` crashed at runtime.** flask-headless-payments returns plans as an object keyed by plan id, but it was passed through typed as `Plan[]`, so `plans.map` (as in the README) and the provider's own `hasFeature` / `isWithinLimit` / `canUpgrade` threw. Plans are now normalized into an array with `id` taken from the key.
- **Feature and limit helpers always returned false.** They read `subscription.plan`, which the backend never sends. Subscriptions are now normalized so `plan` is filled from `plan_name`, and `status` from `plan_status`.
- **`hasSubscription` counted one-time pass holders as subscribers.** It now means a live recurring subscription, against both new and old backends. Use the new `hasActiveAccess` for feature gating.
- **`./core` subpath export pointed at files the build never emits** (`dist/core/index.*` vs `dist/core.*`), so `import ... from '@headlesskits/react-headless-payments/core'` failed.
- Inline `config={{...}}` / `authTokenGetter={() => ...}` props rebuilt the client and re-ran effects on every render. The client is now keyed on config content, and the getter is read through a ref.
- A subscription fetch that resolved after another refresh, a logout or an unmount could overwrite newer state. Every refresh now carries a generation.
- 401 detection used `error.message.includes('401')`, which never matched backend messages. It now uses the HTTP status.
- An empty success body (204) was reported as a network error.
- Caller aborts were reported as timeouts.
- `localStorage` access during SSR, in Safari private mode or with storage disabled could throw.
- `createCheckout` / `openPortal` threw a generic error when the backend returned no URL. They now throw a typed `PaymentError`.
- `cancelSubscription` and `upgradeSubscription` refresh state even when the request fails, so the UI is not left stale after a partial failure.
- `useCheckout`: `onSuccess` received the plan name instead of the checkout URL, the callback identity changed every render, and `loading` reset for one frame before the redirect.
- `useSubscription`: a missing or unknown status was labelled "Active". Naive UTC dates from the backend were read as local time.
- `onSubscriptionChange` no longer fires twice under React StrictMode.
- `formatCurrency` respects zero-decimal and three-decimal currencies.
- README imports used the wrong package name (`@headlesskit/react-payments`).

### Changed
- `hasSubscription` / `isSubscribed` now mean a recurring subscription (see above). Gate features with `hasActiveAccess` or `accessType`.
- `CheckoutRequest.trial_days` is deprecated. flask-headless-payments 0.3.0 ignores it by default.

### Added
- Context and hooks: `hasActiveAccess`, `accessType`, `getCheckoutStatus(sessionId?)`, `formatMinorUnits`.
- `createCheckout(plan, { billingInterval, successUrl, cancelUrl, promoCode, metadata, onRedirect })`. The legacy numeric second argument still works.
- `cancelSubscription({ atPeriodEnd })`, `upgradeSubscription(plan, billingInterval?)`, `openPortal(returnUrl?)`.
- `PaymentConfig.timeoutMs`.
- New `PaymentError` codes: `ABORTED`, `CONFLICT` (409, for example `already_subscribed`), `SERVICE_UNAVAILABLE` (503), and `PAYMENT_FAILED` for 402.
- Exported helpers: `normalizePlans`, `normalizeSubscription`, `hasRecurringSubscription`, `hasActiveAccess`, `getAccessType` and `currencyExponent`. `PaymentError`, `isRetryableError` and `requiresAuthRefresh` are now exported from the root.
- `PaymentProvider` `userKey` prop: clear the subscription when the signed-in user changes. Without it, user switches are detected from the JWT `sub` claim (token rotation for the same user and inline getter functions no longer clear state), and logout from the token disappearing.
- Checkout and portal promises settle when the page is restored from the bfcache, so buttons are not stuck loading after Back.
- The `./core` entry is built without the `'use client'` banner, so server components can import its helpers.
- Tests (vitest + jsdom).
