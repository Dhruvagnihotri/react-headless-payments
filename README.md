# @headlesskits/react-headless-payments

[![npm version](https://badge.fury.io/js/%40headlesskit%2Freact-payments.svg)](https://www.npmjs.com/package/@headlesskits/react-headless-payments)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

> **Production-ready, headless payment integration for React.** Stripe subscriptions made simple. Pairs perfectly with [flask-headless-payments](https://pypi.org/project/flask-headless-payments/) backend.

## ✨ Features

- 💳 **Stripe Integration** - Checkout, subscriptions, billing portal
- 📊 **Plan Management** - List plans, show pricing, feature comparison
- 🔄 **Subscription Lifecycle** - Subscribe, upgrade, downgrade, cancel
- 🎨 **Headless** - Bring your own UI components
- 🎣 **Composable Hooks** - `useCheckout`, `usePlans`, `useSubscription`, `useBilling`
- 📦 **Tree-Shakeable** - Only import what you need
- 🔒 **TypeScript** - Full type safety
- ⚡ **Zero Dependencies** - Except React peer deps

## 📦 Installation

```bash
npm install @headlesskits/react-headless-payments
# or
yarn add @headlesskits/react-headless-payments
# or
pnpm add @headlesskits/react-headless-payments
```

## 🚀 Quick Start

### 1. Wrap your app with PaymentProvider

```tsx
// app/layout.tsx (Next.js)
import { AuthProvider } from '@headlesskits/react-headless-auth';
import { PaymentProvider } from '@headlesskits/react-headless-payments';

export default function RootLayout({ children }) {
  return (
    <html>
      <body>
        <AuthProvider config={{ apiBaseUrl: process.env.NEXT_PUBLIC_API_URL! }}>
          <PaymentProvider
            config={{
              apiBaseUrl: process.env.NEXT_PUBLIC_API_URL!,
              apiPrefix: '/api/payments', // optional, this is default
            }}
            authTokenGetter={() => localStorage.getItem('auth_access_token')}
            // Recommended: tell the provider who is signed in, so it fetches
            // on login and clears on logout (see "Auth integration" below).
            // userKey={user?.id ?? null}
          >
            {children}
          </PaymentProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
```

### 2. Display pricing plans

```tsx
import { usePlans } from '@headlesskits/react-headless-payments';

export function PricingTable() {
  const { plans, loading, formatMinorUnits } = usePlans();

  if (loading) return <div>Loading plans...</div>;

  return (
    <div className="pricing-grid">
      {plans.map((plan) => (
        <div key={plan.id} className="pricing-card">
          <h3>{plan.name}</h3>
          <p className="price">
            {/* Prices are in minor units (799 = $7.99). The backend does not
                send an interval, so label it yourself. */}
            {formatMinorUnits(plan.price, plan.currency)}
            {plan.mode === 'payment' ? ' once' : '/month'}
          </p>
          <p>{plan.description}</p>
          <CheckoutButton plan={plan.id} />
        </div>
      ))}
    </div>
  );
}
```

### 3. Implement checkout

```tsx
import { useCheckout } from '@headlesskits/react-headless-payments';

export function CheckoutButton({ plan }: { plan: string }) {
  const { createCheckout, loading } = useCheckout({
    onSuccess: () => console.log('Redirecting to checkout...'),
    onError: (error) => alert(error),
  });

  return (
    <button
      onClick={() => createCheckout(plan)}
      disabled={loading}
    >
      {loading ? 'Loading...' : 'Subscribe'}
    </button>
  );
}
```

### 4. Show subscription status

```tsx
import { useSubscription } from '@headlesskits/react-headless-payments';

export function SubscriptionStatus() {
  const { subscription, hasSubscription, isOnTrial } = useSubscription();

  if (!hasSubscription) {
    return <div>No active subscription</div>;
  }

  return (
    <div>
      <h3>Current Plan: {subscription.plan_name}</h3>
      <p>Status: {subscription.status}</p>
      {isOnTrial && <p>Trial ends: {subscription.trial_end}</p>}
    </div>
  );
}
```

### 5. Add billing portal link

```tsx
import { useBilling } from '@headlesskits/react-headless-payments';

export function ManageSubscriptionButton() {
  const { openBillingPortal, loading } = useBilling();

  return (
    <button onClick={openBillingPortal} disabled={loading}>
      Manage Subscription
    </button>
  );
}
```

## 📚 Core Concepts

### PaymentProvider

The main component that provides payment context to your app.

```tsx
<PaymentProvider
  config={{
    apiBaseUrl: 'https://api.myapp.com',
    apiPrefix: '/api/payments', // default
    successUrl: '/payment/success', // default
    cancelUrl: '/payment/cancel', // default
    portalUrl: '/dashboard/billing', // default
    currency: 'usd', // default
    locale: 'en-US', // default
  }}
  
  // Auth integration
  authTokenGetter={() => getAccessToken()}
  
  // Lifecycle callbacks
  onCheckoutSuccess={(url) => console.log('Checkout created:', url)}
  onCheckoutError={(error) => toast.error(error)}
  onSubscriptionChange={(subscription) => {
    // React to subscription changes
    analytics.track('subscription_changed', { plan: subscription?.plan });
  }}
>
  {children}
</PaymentProvider>
```

### Hooks

#### usePayments

Main hook for all payment functionality.

```tsx
const {
  // State
  plans,
  plansLoading,
  subscription,
  subscriptionLoading,
  hasSubscription,        // live recurring subscription
  hasActiveAccess,        // paid access now (subscription, trial or pass)
  accessType,
  isOnTrial,
  effectivePlanId,        // plan whose features apply now
  effectivePlan,
  billingInterval,
  accessExpiresAt,
  entitlements,

  // Actions
  createCheckout,
  openPortal,
  cancelSubscription,
  upgradeSubscription,
  refreshSubscription,
  refreshPlans,
  clearSubscription,
  getCheckoutStatus,

  // Gating
  hasFeature,
  hasEntitlement,
  isWithinLimit,
  isOnPlan,
  canUpgrade,

  // Utilities
  formatCurrency,         // major units
  formatMinorUnits,       // minor units, as plan prices are stored
} = usePayments();
```

#### usePlans

Focused hook for pricing plans.

```tsx
const { plans, loading, refreshPlans, formatCurrency } = usePlans();
```

#### useSubscription

Focused hook for subscription management.

```tsx
const {
  subscription,
  loading,
  hasSubscription,
  isOnTrial,
  refresh,
  cancel,
  upgrade,
} = useSubscription();
```

#### useCheckout

Hook for checkout operations with loading and error states.

```tsx
const { createCheckout, loading, error } = useCheckout({
  onSuccess: (url) => console.log('Success'),
  onError: (error) => console.error('Error'),
});

// Use it
await createCheckout('pro', { billingInterval: 'year', promoCode: 'SPRING' });
// Trial length is decided by the backend; the legacy createCheckout(plan, trialDays)
// form still compiles but flask-headless-payments 0.3.0 ignores client trial days.
```

#### useBilling

Hook for billing portal access.

```tsx
const { openBillingPortal, loading } = useBilling();
```

## 🎯 Usage Examples

### Pricing Table with Features

```tsx
import { usePlans, useCheckout } from '@headlesskits/react-headless-payments';

export function PricingTable() {
  const { plans, formatMinorUnits } = usePlans();
  const { createCheckout, loading } = useCheckout();

  return (
    <div className="grid grid-cols-3 gap-4">
      {plans.map((plan) => (
        <div key={plan.id} className="border rounded-lg p-6">
          <h3 className="text-2xl font-bold">{plan.name}</h3>
          <p className="text-4xl font-bold my-4">
            {formatMinorUnits(plan.price, plan.currency)}
            <span className="text-sm text-gray-500">/month</span>
          </p>
          
          {plan.features && (
            <ul className="space-y-2 mb-6">
              {plan.features.map((feature, i) => (
                <li key={i} className="flex items-center">
                  <CheckIcon className="w-5 h-5 text-green-500 mr-2" />
                  {feature}
                </li>
              ))}
            </ul>
          )}
          
          <button
            onClick={() => createCheckout(plan.id)}
            disabled={loading}
            className="w-full bg-blue-600 text-white py-2 rounded"
          >
            {loading ? 'Processing...' : 'Subscribe'}
          </button>
        </div>
      ))}
    </div>
  );
}
```

### Subscription Management Page

```tsx
import { useSubscription, useBilling } from '@headlesskits/react-headless-payments';

export function SubscriptionManagementPage() {
  const { subscription, hasSubscription, cancel } = useSubscription();
  const { openBillingPortal } = useBilling();

  if (!hasSubscription) {
    return (
      <div>
        <h2>No Active Subscription</h2>
        <Link href="/pricing">View Plans</Link>
      </div>
    );
  }

  return (
    <div>
      <h2>Your Subscription</h2>
      
      <div className="subscription-details">
        <p><strong>Plan:</strong> {subscription.plan_name}</p>
        <p><strong>Status:</strong> {subscription.status}</p>
        <p><strong>Renews:</strong> {new Date(subscription.current_period_end).toLocaleDateString()}</p>
        
        {subscription.is_on_trial && (
          <p className="text-blue-600">
            Trial ends: {new Date(subscription.trial_end!).toLocaleDateString()}
          </p>
        )}
      </div>

      <div className="actions">
        <button onClick={openBillingPortal}>
          Update Payment Method
        </button>
        
        <button onClick={cancel} className="text-red-600">
          Cancel Subscription
        </button>
      </div>
    </div>
  );
}
```

### Plan Upgrade Flow

```tsx
import { useSubscription, usePayments } from '@headlesskits/react-headless-payments';

export function UpgradePlanModal() {
  const { subscription } = useSubscription();
  const { plans, upgradeSubscription } = usePayments();

  const handleUpgrade = async (newPlan: string) => {
    try {
      await upgradeSubscription(newPlan);
      alert('Plan upgraded successfully!');
    } catch (error) {
      alert('Upgrade failed');
    }
  };

  const availableUpgrades = plans.filter(
    (plan) => plan.id !== subscription?.plan
  );

  return (
    <div>
      <h3>Upgrade Your Plan</h3>
      {availableUpgrades.map((plan) => (
        <div key={plan.id}>
          <h4>{plan.name}</h4>
          <button onClick={() => handleUpgrade(plan.id)}>
            Upgrade to {plan.name}
          </button>
        </div>
      ))}
    </div>
  );
}
```

### Gated Feature Component

```tsx
import { useSubscription } from '@headlesskits/react-headless-payments';
import Link from 'next/link';

export function PremiumFeature({ children }: { children: React.ReactNode }) {
  // Gate on the effective plan: the paid plan while access is granted
  // (subscription, trial or one-time pass), otherwise the free plan.
  const { isOnPlan, hasEntitlement } = useSubscription();

  const allowed = hasEntitlement('premium') || isOnPlan('pro') || isOnPlan('enterprise');

  if (!allowed) {
    return (
      <div className="blur-sm relative">
        {children}
        <div className="absolute inset-0 flex items-center justify-center bg-white/80">
          <div className="text-center">
            <h3>Premium Feature</h3>
            <p>Upgrade to Pro to unlock this feature</p>
            <Link href="/pricing">
              <button className="bg-blue-600 text-white px-6 py-2 rounded">
                View Plans
              </button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
```

## 🔌 Backend Integration

Works seamlessly with [flask-headless-payments](https://pypi.org/project/flask-headless-payments/):

```python
# Backend setup (Flask)
from flask_headless_payments import PaymentSvc

payments = PaymentSvc(
    app,
    user_model=User,
    plans={
        'free': {
            'name': 'Free',
            'price_id': None,
        },
        'pro': {
            'name': 'Pro',
            'price_id': 'price_xxx',
        },
    },
    url_prefix='/api/payments'  # Match your frontend config
)
```

```typescript
// Frontend setup
<PaymentProvider
  config={{
    apiBaseUrl: process.env.NEXT_PUBLIC_API_URL,
    apiPrefix: '/api/payments', // Must match backend
  }}
/>
```

## 📖 API Reference

### PaymentProvider Props

```typescript
interface PaymentProviderProps {
  children: ReactNode;
  config: {
    apiBaseUrl: string;                   // Required
    apiPrefix?: string;                   // Default: '/api/payments'
    successUrl?: string;                  // Default: '/payment/success'
    cancelUrl?: string;                   // Default: '/payment/cancel'
    portalUrl?: string;                   // Default: '/dashboard/billing'
    currency?: string;                    // Default: 'usd'
    locale?: string;                      // Default: 'en-US'
    debug?: boolean;
    timeoutMs?: number;                   // Default: 30000
    endpoints?: Partial<PaymentEndpoints>; // Override individual paths
    fetch?: typeof fetch;                 // Custom fetch
    onUnauthorized?: (error: PaymentError) => void; // Any 401
    logger?: PaymentLogger | false;       // Default: console
    authMode?: 'bearer' | 'cookie';       // Default: 'bearer'
    credentials?: RequestCredentials;     // Default: 'include'
    freePlanId?: string;                  // Default: 'free'
    trimWholeAmounts?: boolean;           // Default: false ($8.00, not $8)
    navigationTimeoutMs?: number;         // Default: 5000 (0 disables)
  };
  authTokenGetter?: () => string | null | Promise<string | null>;
  isAuthenticated?: boolean;              // Authoritative signed-in state
  authMode?: 'bearer' | 'cookie';         // Overrides config.authMode
  userKey?: string | number | null;       // Signed-in user's id
  autoFetchOnMount?: boolean;             // Default: false
  autoFetchOnAuth?: boolean;              // Default: true
  onCheckoutSuccess?: (url: string) => void;
  onCheckoutError?: (error: string) => void;
  onSubscriptionChange?: (subscription: Subscription | null) => void; // content changes only
  onCheckoutStart?: (e: { plan: string; options: CheckoutOptions }) => void;
  onPortalOpen?: (e: { url: string }) => void;
  onCancel?: (e: { atPeriodEnd: boolean }) => void;
  onUpgrade?: (e: { plan: string; billingInterval?: 'month' | 'year' }) => void;
  onError?: (error: unknown, context: { operation: PaymentOperation }) => void;
}
```

`PaymentProvider<TPlan, TSub>` and `usePayments<TPlan, TSub>()` accept your own
plan and subscription types for custom backend fields:

```tsx
interface MyPlan extends Plan { seats: number }
const { plans } = usePayments<MyPlan>();
plans[0]?.seats;
```

### Plan Type

```typescript
interface Plan {
  id: string;                    // the backend's plan key
  name: string;
  description?: string;
  price: number;                 // minor units (cents)
  currency: string;
  interval?: 'month' | 'year';   // optional: the backend does not send it
  mode?: 'subscription' | 'payment'; // 0.3.0: 'payment' is a one-time product
  access_days?: number | null;   // 0.3.0, one-time products
  stripe_price_id?: string;
  features?: string[];
  limits?: Record<string, number | string>;
}
```

### Subscription Type

```typescript
interface Subscription {
  plan: string;                 // normalized from plan_name
  plan_name?: string;
  status?: SubscriptionStatus;  // normalized from plan_status
  stripe_subscription_id?: string | null;
  current_period_end?: string | null;
  cancel_at_period_end?: boolean;
  is_subscribed?: boolean;              // backend 0.3.0+: recurring subscription only
  has_recurring_subscription?: boolean; // backend 0.3.0+
  has_active_access?: boolean;          // backend 0.3.0+
  access_type?: 'subscription' | 'trial' | 'non_recurring' | 'past_due' | 'none';
  is_on_trial?: boolean;
  days_until_renewal?: number | null;
  billing_interval?: 'month' | 'year' | null; // backend 0.3.0+
  effective_plan?: string;              // backend 0.3.0+
  access_expires_at?: string | null;    // backend 0.3.0+
  entitlements?: string[];              // backend 0.3.0+
}
```

The 0.3.0 fields are derived on the client for older backends, so the context
values (`effectivePlanId`, `billingInterval`, `accessExpiresAt`,
`entitlements`) are always filled in.

### Auth integration: login, logout and cookie sessions

The provider has to know when someone signs in or out. Give it your auth
state:

```tsx
const { user, isAuthenticated, getAccessToken } = useAuth();

<PaymentProvider
  config={config}
  authTokenGetter={getAccessToken}   // may be async
  isAuthenticated={isAuthenticated}  // decides whether to fetch
  userKey={user?.id ?? null}         // clears on logout or user switch
>
```

- Sign-in seen after mount (`isAuthenticated` false to true, `userKey` null to
  a value, or a sync getter that starts returning a token): the subscription
  is fetched. Turn this off with `autoFetchOnAuth={false}`. It is independent
  of `autoFetchOnMount`, which only controls the fetch at mount.
- Logout (`isAuthenticated` true to false, `userKey` to null, or the token
  disappearing): the subscription is cleared. A change between two users
  clears and refetches.
- **Cookie sessions.** When the session is an httpOnly cookie, the getter
  returns null. Pass `isAuthenticated`, or `authMode="cookie"`, so the
  provider still fetches. Requests are sent with `credentials: 'include'`, a
  401 is treated as signed out, and the `auth_access_token` localStorage
  fallback is never read in cookie mode.

Without any of these props the provider only notices changes when it
re-renders, and a getter that reads localStorage cannot tell it that a login
happened.

### Access vs subscription (1.6.0)

| Value | Meaning |
|---|---|
| `hasActiveAccess` | The plan grants paid access now: subscription, trial, or a one-time pass. **Use this for feature gating.** |
| `hasSubscription` / `isSubscribed` | A live recurring Stripe subscription. Use it for "Manage subscription" / "Cancel" UI. A one-time pass holder is `false`. |
| `accessType` | `'subscription'`, `'trial'`, `'non_recurring'`, `'past_due'` or `'none'`. |

These are computed correctly against both flask-headless-payments 0.3.0+ and
older backends (which reported pass holders as `is_subscribed: true`).

### Feature gating (effective plan)

All gating helpers use the **effective plan**: the user's plan while it grants
access, otherwise the free plan (`config.freePlanId`, default `free`).

```tsx
const { hasFeature, hasEntitlement, isWithinLimit, isOnPlan, effectivePlanId } = usePayments();

hasFeature('export');          // listed on the effective plan's features
hasEntitlement('export');      // server entitlements (0.3.0), else plan features
isWithinLimit('files', used);  // missing limit, -1 or 'unlimited' means no limit
isOnPlan('pro');               // false for a canceled pro user
```

Free users get the free plan's features and limits; a canceled or expired pro
user gets them too. `useSubscription().isPro` / `isFree` follow the same rule,
while `currentPlan` keeps the stored plan name for display.

The same rules are available without React from `/core`, for server
components and middleware:

```ts
import { effectiveAccess } from '@headlesskits/react-headless-payments/core';

const access = effectiveAccess(subscription, plans); // plans: array or the backend map
if (!access.entitlements.includes('export')) redirect('/pricing');
```

### Plans, prices and currencies

`plans` is always an array; the backend's `{ pro: {...} }` map is converted
with `id` taken from the key. Array-shaped plans need an `id`, `key` or `slug`
(the display name is never used as an id). Backend prices are in minor units
(cents), so format them with `formatMinorUnits(plan.price, plan.currency)`,
which handles zero-decimal currencies such as JPY. `formatCurrency` takes
major units. Both show the currency's usual decimals ($8.00); pass
`{ trimWholeAmounts: true }` for $8.

### Checkout status after the Stripe redirect

```tsx
import { useCheckoutStatus } from '@headlesskits/react-headless-payments';

const sessionId = useSearchParams().get('session_id');
const { ready, timedOut, status, error } = useCheckoutStatus(sessionId, {
  intervalMs: 1500,   // first delay, grows by `backoff` (1.5) up to maxIntervalMs (10000)
  timeoutMs: 60000,
});
// When ready, the provider's subscription is refreshed (refreshOnReady: true).
```

Requests are aborted on unmount. Retryable errors keep polling; others stop it.
For manual polling, `getCheckoutStatus(sessionId, { signal })` accepts an
AbortSignal.

### One-time products and Embedded Checkout (backend 0.3.0)

Plans with `mode: 'payment'` are one-time purchases; `createCheckout(planId)`
works the same and does not send a billing interval for them.

```tsx
const { clientSecret } = await createCheckout('pro', { uiMode: 'embedded' });
// Mount Stripe's <EmbeddedCheckout> with clientSecret. No redirect happens.
```

`promoCode` is sent as `promo_code`. `metadata` is not trusted by the server:
0.2.x ignores it and 0.3.0 never acts on it, so do not put anything there the
server should rely on.

### Errors

Failed calls throw `PaymentError` with `code` (from the HTTP status, e.g.
`CONFLICT`), `serverCode` (the backend's snake_case code, e.g.
`already_subscribed`), a human `message`, `statusCode` and `retryable`.

```ts
import { isPaymentError, isRetryableError } from '@headlesskits/react-headless-payments';

try {
  await upgradeSubscription('business');
} catch (e) {
  if (isPaymentError(e) && e.serverCode === 'requires_action') {
    window.location.href = e.hostedInvoiceUrl!; // or confirm e.clientSecret with Stripe.js
  } else if (isRetryableError(e)) {
    // try again later
  }
}
```

Use `isPaymentError` rather than `instanceof`: it also works when an app ends
up with two copies of the package (CJS and ESM, or two versions).

### Extending the client

```tsx
<PaymentProvider
  config={{
    apiBaseUrl,
    endpoints: { subscription: '/me/subscription' }, // custom paths
    fetch: instrumentedFetch,
    onUnauthorized: () => auth.refresh(),
    logger: { error: Sentry.captureException }, // or false
  }}
  onCheckoutStart={({ plan }) => analytics.track('checkout_start', { plan })}
  onError={(error, { operation }) => analytics.track('payment_error', { operation })}
>
```

`useSubscription({ labels: { past_due: 'Payment due' } })` renames or
translates `statusLabel`; `status` is the raw backend status. `statusColor` is
deprecated: map `status` to your own styles.

### React versions

Tested with React 18. The package uses no React 18-only APIs without a
fallback and does not import `react/jsx-runtime`, so React 17 and 19 are in
the peer range, but React 17 is not covered by the test suite.

### Yearly billing, cancel mode, portal return URL

```tsx
await createCheckout('pro', { billingInterval: 'year' });
await cancelSubscription({ atPeriodEnd: false });
await openPortal('/settings/billing');
```

Trial length is decided by the backend; the legacy `createCheckout(plan, trialDays)`
form still compiles but the backend ignores client trial days by default.
`upgradeSubscription(plan)` without an interval keeps the current
subscription's interval when it is known.

## Upgrading from 1.5.x

Works with flask-headless-payments 0.2.x and 0.3.0. See CHANGELOG.md for the
full list; the ones most likely to matter:

- **Cookie sessions:** pass `isAuthenticated` (or `authMode="cookie"`) when
  your token getter returns null, otherwise the subscription is never fetched.
- **Fetch on login:** a sign-in seen after mount now fetches the subscription,
  even with `autoFetchOnMount={false}`. Pass `userKey` or `isAuthenticated` so
  the provider sees it; `autoFetchOnAuth={false}` restores 1.5.x behavior.
- **`hasSubscription` vs `hasActiveAccess`:** `hasSubscription` is a live
  recurring subscription (manage or cancel UI); gate features with
  `hasActiveAccess`, `hasEntitlement` or `hasFeature`. On 0.2.x backends,
  free users no longer count as having active access.
- **Effective plan gating:** `hasFeature`, `isWithinLimit`, `isPro` and
  `isFree` use the effective plan, so a canceled pro user gets free limits.
- **Error text:** `error.message` is human text now; compare
  `error.serverCode` instead of matching codes in the message.
- **Prices:** `$8` renders as `$8.00` unless you pass `trimWholeAmounts`.

## 🤝 Contributing

Contributions are welcome! Please see [CONTRIBUTING.md](./CONTRIBUTING.md).

## 📄 License

MIT © HeadlessKit Contributors

## 🔗 Related Packages

- [flask-headless-payments](https://pypi.org/project/flask-headless-payments/) - Backend companion
- [@headlesskits/react-headless-auth](https://www.npmjs.com/package/@headlesskits/react-headless-auth) - Authentication integration

## 💬 Support

- 📖 [Documentation](https://headlesskit.dev/docs/react-payments)
- 💬 [Discord Community](https://discord.gg/headlesskit)
- 🐛 [Issue Tracker](https://github.com/headlesskit/react-payments/issues)

---

**Built with ❤️ by the HeadlessKit team**
