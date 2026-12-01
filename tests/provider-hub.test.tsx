import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/providers/verify/route';
import { ProviderHub } from '@/features/providers/ProviderHub';
import {
  activeProviderConfig,
  activeProviderHeaders,
  defaultState,
  modelFor,
  PROVIDER_STORAGE_KEY,
  readProviderState,
  saveProviderState,
  setCleanMode,
} from '@/features/providers/provider-store';
import {
  providers,
  resolveConnection,
  streamProvider,
  type Provider,
} from '@/lib/ai/provider-client';
import { initialThreads } from '@/lib/mock-threads';
import { STORAGE_KEY } from '@/lib/workspace-storage';

const fakeKey = 'unit-test-placeholder';
const post = (body: unknown) =>
  POST(
    new Request('http://example.test/api/providers/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Provider Hub', () => {
  it('maps every provider tier to its own advertised model and switches providers cleanly', () => {
    const tierIds = ['kavora', 'pro', 'light'] as const;
    for (const provider of Object.keys(providers) as Provider[]) {
      tierIds.forEach((tier, index) => {
        expect(modelFor(defaultState, provider, tier)).toBe(providers[provider].models[index]);
      });
    }
    const state = {
      ...defaultState,
      activeProvider: 'openai' as Provider,
      models: { openai: { pro: providers.openai.models[1] } },
    };
    expect(activeProviderConfig(state, 'pro')?.provider).toBe('openai');
    expect(activeProviderConfig({ ...state, activeProvider: 'anthropic' }, 'pro')).toMatchObject({
      provider: 'anthropic',
      upstreamModel: providers.anthropic.models[1],
    });
  });

  it('rejects invalid persisted and newly saved model preferences', () => {
    localStorage.setItem(
      PROVIDER_STORAGE_KEY,
      JSON.stringify({ models: { openai: { pro: 'not-a-model' } } }),
    );
    expect(() => readProviderState(localStorage)).toThrow('no longer supported');
    expect(() =>
      saveProviderState(localStorage, {
        ...defaultState,
        models: { openai: { pro: 'not-a-model' } },
      }),
    ).toThrow('Unsupported openai model');
  });

  it('round trips the active provider, local credential and tier mapping', () => {
    saveProviderState(localStorage, {
      ...defaultState,
      activeProvider: 'openai',
      keys: { openai: fakeKey },
      models: { openai: { pro: 'gpt-4.1' } },
    });
    expect(
      resolveConnection(activeProviderHeaders(readProviderState(localStorage), 'pro')),
    ).toEqual({ provider: 'openai', apiKey: fakeKey, model: 'gpt-4.1' });
  });

  it('removes demo threads while preserving user threads and repairs the active selection', () => {
    const personal = { ...initialThreads[0], id: 'personal-thread' };
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        threads: [...initialThreads, personal],
        conversations: {},
        activeId: '1',
        modelId: 'pro',
      }),
    );
    expect(setCleanMode(localStorage, defaultState, true).cleanMode).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      threads: [personal],
      activeId: personal.id,
      conversations: { [personal.id]: [] },
    });
  });

  it('rejects malformed inputs and verifies a supplied key without echoing it', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    expect((await post({ provider: 'toString' })).status).toBe(400);
    expect((await post({ provider: 'openai', apiKey: 'unsafe\nkey' })).status).toBe(400);
    const response = await post({ provider: 'openai', apiKey: fakeKey });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.openai.com/v1/models/gpt-4.1-mini',
      expect.objectContaining({
        redirect: 'error',
        headers: { Authorization: `Bearer ${fakeKey}` },
      }),
    );
    const body = await response.json();
    expect(body).toMatchObject({
      valid: true,
      provider: 'openai',
      mode: 'live-cloud',
      latencyMs: expect.any(Number),
    });
    expect(JSON.stringify(body)).not.toContain(fakeKey);
  });

  it('streams normalized text deltas', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('data: {"delta":{"text":"hello"}}\r\n\r\ndata: [DONE]\n\n'),
        ),
    );
    const output = [];
    for await (const delta of streamProvider(
      { provider: 'anthropic', model: 'claude-sonnet-4-6', apiKey: fakeKey },
      [{ role: 'user', content: 'Hi' }],
    ))
      output.push(delta);
    expect(output).toEqual(['hello']);
  });

  it('renders, verifies keys directly, selects a brain and creates an empty workspace', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetcher);
    render(<ProviderHub />);
    const card = within(await screen.findByRole('article', { name: 'OpenAI' }));
    const input = card.getByLabelText('OpenAI API key');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.change(input, { target: { value: fakeKey } });
    fireEvent.click(card.getByRole('button', { name: 'Verify Connection' }));
    await waitFor(() => expect(card.getByText('Connected · Live')).toBeVisible());
    expect(fetcher.mock.calls[0][0]).toMatch(/^https:\/\/api\.openai\.com\//);
    fireEvent.click(card.getByRole('button', { name: 'Set as Active Brain' }));
    expect(readProviderState(localStorage).activeProvider).toBe('openai');
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('switch')).toBeChecked();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      threads: [],
      activeId: null,
    });
  });
});
