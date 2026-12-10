// @vitest-environment node
import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PaymentProvider } from '../PaymentProvider';
import { useSubscription } from '../hooks/useSubscription';
import { useCheckout } from '../hooks/useCheckout';

describe('server rendering', () => {
  it('renders without touching window, fetching, or warning about layout effects', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    function Status() {
      const { statusLabel, isFree } = useSubscription();
      useCheckout();
      return <span>{statusLabel}:{String(isFree)}</span>;
    }
    const html = renderToString(
      <PaymentProvider config={{ apiBaseUrl: 'https://api.example.com' }} authTokenGetter={() => 'tok'} autoFetchOnMount>
        <Status />
      </PaymentProvider>
    );
    expect(html).toContain('Inactive');
    expect(html).toContain('true');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    error.mockRestore();
  });
});
