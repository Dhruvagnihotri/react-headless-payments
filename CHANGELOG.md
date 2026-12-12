# Changelog

## 1.6.1

### Fixed
- **`useCheckoutStatus` awaits `refreshSubscription()` before marking `ready` and firing `onReady`.** Callbacks reading `useSubscription()` or navigating after `onReady` now see the refreshed subscription immediately. Also clamps the final retry timer against `deadline`.
- **No duplicate `/subscription` fetch when `isAuthenticated` flips true before `userKey` resolves.** `PaymentProvider` suppresses the redundant second fetch when `userKey` transitions from `null` to an id for an already-fetched authenticated session, skips loading flicker when `userKey` changes while `isAuthenticated === false`, and clears `visibleSubscriptionLoading` immediately on logout even while a fetch is in flight.

## 1.6.0

Works against flask-headless-payments 0.2.x and 0.3.0. Every 0.3.0 field the
client reads (`has_active_access`, `effective_plan`, `billing_interval`,
`access_expires_at`, `entitlements`, `code`, `retryable`) is preferred when
present and derived the same way the server does when it is missing.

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
- **The subscription was never fetched after login.** With `autoFetchOnMount={false}` nothing fetched it at all, and a `userKey` change from null to a value cleared state and discarded the fetch the login had just started. A null to value change is now a sign-in, not a user switch: nothing is cleared, and the subscription is fetched (see `autoFetchOnAuth` below).
- **Auth transitions were one commit late.** Sign-in, logout and user switch were acted on in an effect that runs after children's effects, so in the render where `isAuthenticated` / `userKey` changed, children saw "loaded, no subscription" (a gate could redirect a paying user to the paywall) or the previous user's subscription. The provider now reports `subscriptionLoading: true` / a null subscription in that same render.
- `userKey={user?.id}` (undefined when signed out) is treated as null, so a logout clears and a sign-in fetches. Before, going back to undefined was ignored and the previous user's subscription stayed.
- `openPortal` / `useBilling().openBillingPortal` passed straight to `onClick` received the click event as `returnUrl` and threw (`url.startsWith is not a function`). Non-string arguments are ignored, as in 1.5.x.
- **Cookie-session apps could never load a subscription.** The provider skipped the request whenever the token getter returned null, which it always does in cookie mode. New `isAuthenticated` and `authMode` props fix this (see Upgrading).
- **`hasActiveAccess` was true for every free user on 0.2.x backends**, because new user rows default to `plan_status='active'`. It now mirrors the server: status active or trialing AND (a Stripe subscription id OR a plan other than the free plan). `past_due` grants access only inside a server-sent `access_expires_at` grace window. `accessType` agrees with it (a trialing free-plan row with no subscription is `none`).
- **`formatCurrency` / `formatMinorUnits` dropped trailing zeros** ($8 instead of $8.00, $19.9 instead of $19.90). They now show the currency's usual decimals. Pass `{ trimWholeAmounts: true }` (or set `config.trimWholeAmounts`) to drop decimals for whole amounts only.
- **`customHeaders` changes were ignored.** The config key used `JSON.stringify` with an array replacer, which whitelists keys at every nesting level, so nested values never reached the key. It now uses a sorted, recursive serialization.
- **Feature and limit helpers disagreed with the server.** `hasFeature`, `isWithinLimit`, `canUpgrade` and `useSubscription().isPro` / `isFree` now use the effective plan: free users get the free plan's features and limits, and a canceled or expired pro user gets free limits instead of pro ones.
- **A transient subscription fetch failure showed paying users the paywall.** A network error or 5xx (including the server's 503 while Stripe is unavailable) used to set the subscription to null. The last known subscription is now kept and the error goes to `onError`. Only a 401/422 clears it.
- **Checkout and portal promises never settled when the navigation was cancelled** (for example by a beforeunload prompt), leaving buttons stuck loading, and each attempt leaked a `pageshow` listener. They now settle after `navigationTimeoutMs` (default 5000) if the page is still visible, or on a bfcache restore, and remove their listeners when they settle.
- **Two `PaymentError` classes.** The root and `/core` entries were built separately, so `instanceof PaymentError` failed for errors thrown through the other entry. Both entries now share one chunk (and one class) per format. `isPaymentError(e)` also works across CJS/ESM copies and duplicate installs.
- **`useCheckout().error` showed raw codes such as `already_subscribed`.** Error messages now come from `message`, then `msg` (flask-jwt-extended), then `error` when it is text; a bare code gets a readable default. The code itself is on `error.serverCode`.
- `upgradeSubscription(plan)` without an interval switched yearly subscribers to monthly (the server defaults to month). It now sends the current subscription's interval when known.
- Array-shaped plans without an `id` used the display name as the id, so checkout sent "Pro Plan" where the server expects `pro`. Array entries now need `id`, `key` or `slug`; entries with none are dropped.
- `onSubscriptionChange` fired on every refresh. It now fires only when the content changes, and an identical refresh keeps the previous object (no consumer re-render).
- `periodEndFormatted` ignored `config.locale`.
- Props were written to refs during render, which a discarded concurrent render could leak into callbacks. Refs are now updated in an insertion effect (layout effect on React 17), which is SSR safe.
- ESM consumers got CJS type declarations (`types` pointed at `.d.ts` for both conditions). Each condition now has its own `types` (`.d.mts` for import). Added `typesVersions` so `/core` types resolve under `moduleResolution: node`.
- The React entry no longer imports `react/jsx-runtime`, which React 17 cannot resolve from native ESM. React 17 is still in the peer range; it relies on fallbacks and is not covered by the test suite (tests run on React 18).

### Changed
- `hasSubscription` / `isSubscribed` now mean a recurring subscription (see above). Gate features with `hasActiveAccess` or `accessType`.
- `CheckoutRequest.trial_days` is deprecated. flask-headless-payments 0.3.0 ignores it by default.
- `hasFeature` no longer requires paid access: free users get the free plan's features. `isWithinLimit` treats a missing limit (or a plan with no `limits`) as unlimited, as the server does; it is still false while plans have not loaded.
- `useSubscription().isPro` / `isFree` follow the effective plan, so a canceled pro user is `isFree`. `currentPlan` still returns the stored plan name for display.
- Error `message` is human text, not a code (see Fixed). Match on `error.serverCode` instead of `error.message`.
- Prices show trailing zeros by default (see Fixed).
- A sign-in seen after mount fetches the subscription by default (`autoFetchOnAuth`).
- `Plan.interval` is optional (the backend never sends it).
- `PaymentProvider` is a generic function component instead of `React.FC`.
- `useBilling` no longer logs to `console.error` itself; the provider logs once through `logger`.
- `useSubscription().statusColor` is deprecated (Tailwind classes in a headless library). Map `status` to your own styles.
- `CheckoutRequest.metadata` / `CheckoutOptions.metadata` are documented as untrusted: 0.2.x ignores them and 0.3.0 never acts on them.

### Added
- `PaymentConfig.authTokenGetter`, so the core `PaymentClient` can be used without the provider. The provider's `authTokenGetter` prop takes precedence when both are set.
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
- `PaymentProvider` props: `isAuthenticated`, `authMode` (`'bearer' | 'cookie'`), `autoFetchOnAuth` (default true), and analytics callbacks `onCheckoutStart`, `onPortalOpen`, `onCancel`, `onUpgrade`, `onError(error, { operation })`.
- `authTokenGetter` may return a Promise (for example react-headless-auth's `getAccessToken`).
- `PaymentConfig`: `endpoints` (override paths), `fetch`, `onUnauthorized`, `logger` (or `false`), `authMode`, `credentials`, `freePlanId`, `trimWholeAmounts`, `navigationTimeoutMs`.
- Context and `useSubscription`: `effectivePlanId`, `effectivePlan`, `billingInterval`, `accessExpiresAt`, `entitlements`, `isOnPlan(id)`, `hasEntitlement(name)`, `locale`, `freePlanId`.
- One-time products (0.3.0): plans with `mode: 'payment'` and `access_days`; `createCheckout` omits `billing_interval` for them.
- Embedded Checkout (0.3.0): `createCheckout(plan, { uiMode: 'embedded' })` resolves with `{ clientSecret, sessionId }` and does not redirect. `useCheckout().createCheckout` returns it too.
- `promoCode` is sent as `promo_code` (0.3.0; older backends ignore it).
- `useCheckoutStatus(sessionId, { intervalMs, backoff, maxIntervalMs, timeoutMs, enabled, refreshOnReady, onReady })`: polls with exponential backoff, aborts on unmount, refreshes the subscription when ready.
- `getCheckoutStatus(sessionId, { signal })` accepts an AbortSignal.
- Generics: `PaymentProvider<TPlan, TSub>`, `usePayments<TPlan, TSub>()`, `usePlans<TPlan>()`, `useSubscription<TPlan, TSub>()`, `PaymentContextValue<TPlan, TSub>`.
- `useSubscription({ labels })` to translate or rename `statusLabel`; `status` is the raw backend status. `DEFAULT_STATUS_LABELS` is exported.
- `PaymentError.serverCode`, `retryable`, `clientSecret` and `hostedInvoiceUrl` (402 `requires_action` on upgrade). `isRetryableError` honors the server's `retryable`.
- `isPaymentError(e)`, `getErrorCodeFromStatus`.
- Framework-agnostic helpers, also exported from `/core` for server components and middleware: `effectiveAccess(subscription, plans)`, `getEffectivePlanId`, `getBillingInterval`, `getAccessExpiresAt`, `isWithinPlanLimit`, `parseServerDate`, `DEFAULT_ENDPOINTS`.
- `usePlans().formatMinorUnits`.

### Upgrading from 1.5.x

Nothing needs to change to keep working against a 0.2.x backend, but check these:

- **Cookie sessions.** If your token getter returns null because the session lives in an httpOnly cookie, pass `isAuthenticated={auth.isAuthenticated}` (or `authMode="cookie"`). Without one of them the provider still assumes "no token, not signed in" and never fetches.
- **Fetch on login.** The provider now fetches the subscription when it sees a sign-in after mount, even with `autoFetchOnMount={false}`. It can only see what it re-renders with, so pass `userKey={user?.id ?? null}` or `isAuthenticated` from your auth state; a getter that reads localStorage alone is noticed only when the provider happens to re-render. `autoFetchOnMount` still controls the fetch at mount. Set `autoFetchOnAuth={false}` to keep the 1.5.x behavior.
- **`hasSubscription` vs `hasActiveAccess`.** `hasSubscription` means a live recurring subscription (manage or cancel UI). Gate features with `hasActiveAccess`, `hasEntitlement` or `hasFeature`. On 0.2.x backends `hasActiveAccess` is no longer true for free users.
- **Effective plan gating.** `hasFeature`, `isWithinLimit`, `isPro` and `isFree` use the effective plan, so a canceled pro user gets free features and limits. Use `currentPlan` or `subscription.plan_name` only to display the stored plan.
- **Error text.** If you compared `error.message` to codes such as `'already_subscribed'`, compare `error.serverCode` instead.
- **Prices.** `$8` becomes `$8.00`. Pass `trimWholeAmounts` to keep the old look for whole amounts.
- **Backends.** Works with flask-headless-payments 0.2.x and 0.3.0. `promoCode`, `uiMode: 'embedded'`, one-time plans and server entitlements need 0.3.0; on 0.2.x they are ignored or derived.
