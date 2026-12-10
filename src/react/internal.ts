/**
 * Internal React helpers (not part of the public API).
 */

import * as React from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Insertion effects run before layout effects and do not warn during SSR.
 * React 17 lacks them; fall back to a layout effect in the browser and a
 * plain effect on the server (where effects never run anyway).
 */
const useRefSyncEffect: typeof useEffect =
  (React as any).useInsertionEffect ?? (typeof window !== 'undefined' ? useLayoutEffect : useEffect);

/**
 * Hold the latest value of a prop without making callbacks depend on its
 * identity. The ref is written in an effect, not during render, so a
 * discarded concurrent render can never leak its props into callbacks.
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useRefSyncEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Deterministic JSON with sorted keys at every level. Functions serialize
 * as a presence marker, so an inline `fetch` / `logger` does not change the
 * key on every render, but adding or removing one does.
 */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (v: any): any => {
    if (typeof v === 'function') return '[function]';
    if (v === undefined) return undefined;
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) return '[circular]';
    seen.add(v);
    if (Array.isArray(v)) return v.map((item) => (item === undefined ? null : walk(item)));
    const out: Record<string, any> = {};
    for (const key of Object.keys(v).sort()) {
      const next = walk(v[key]);
      if (next !== undefined) out[key] = next;
    }
    return out;
  };
  try {
    return JSON.stringify(walk(value)) ?? '';
  } catch {
    return String(value);
  }
}

/**
 * Who a token belongs to: the JWT `sub` claim when the token is a JWT,
 * otherwise null (unknown). The raw token is NOT an identity: access
 * tokens rotate on every refresh for the same user.
 */
export function tokenSubject(token: string | null | undefined): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = typeof atob === 'function'
      ? atob(padded)
      : (globalThis as any).Buffer?.from(padded, 'base64').toString('binary');
    if (!decoded) return null;
    const sub = JSON.parse(decoded)?.sub;
    return sub === undefined || sub === null ? null : String(sub);
  } catch {
    return null;
  }
}

/**
 * Navigate to `url` and keep the returned promise pending while the browser
 * leaves, so callers' `finally { setLoading(false) }` does not flash the
 * button back for one frame before unload.
 *
 * It settles (and removes every listener it added) when:
 * - the page is restored from the bfcache (Back button), or
 * - `timeoutMs` passes and the page is still visible, meaning the
 *   navigation was cancelled (beforeunload prompt) or never happened. If
 *   the tab is hidden at that point, it settles once it becomes visible.
 * `timeoutMs <= 0` disables the timeout.
 */
export function navigateAndHold(url: string, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let timerFired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hasDocument = typeof document !== 'undefined';
    const isVisible = () => !hasDocument || document.visibilityState !== 'hidden';

    const settle = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('pageshow', onPageShow);
      if (hasDocument) document.removeEventListener('visibilitychange', onVisibilityChange);
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    };
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) settle();
    }
    function onVisibilityChange() {
      if (timerFired && isVisible()) settle();
    }

    window.addEventListener('pageshow', onPageShow);
    if (hasDocument) document.addEventListener('visibilitychange', onVisibilityChange);
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timer = setTimeout(() => {
        timerFired = true;
        if (isVisible()) settle();
      }, timeoutMs);
    }
    window.location.href = url;
  });
}
