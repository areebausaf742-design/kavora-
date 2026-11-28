import { fireEvent, within, render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import { ProviderHub } from '@/features/providers/ProviderHub';
import { PROVIDER_STORAGE_KEY, readProviderState } from '@/features/providers/provider-store';

const key = 'browser-test-placeholder';
const otherKey = 'other-test-placeholder';
const savedState = () => localStorage.getItem(PROVIDER_STORAGE_KEY);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

it('uses session storage by default, remembers only on opt-in, and deletes both copies', async () => {
  render(<ProviderHub />);
  const card = within(await screen.findByRole('article', { name: 'OpenAI' }));
  const input = card.getByLabelText('OpenAI API key');
  const remember = card.getByRole('checkbox', { name: 'Remember key on this device' });
  const remove = card.getByRole('button', { name: 'Delete saved key' });
  expect(remember).not.toBeChecked();
  expect(remember).toHaveAccessibleDescription(
    'Stored in your browser unencrypted. Anyone with access to this browser profile can read it.',
  );

  fireEvent.change(input, { target: { value: key } });
  expect(savedState()).not.toContain(key);
  expect(readProviderState(localStorage).keys.openai).toBe(key);

  fireEvent.click(remember);
  expect(savedState()).toContain(key);
  expect(sessionStorage.length).toBe(0);
  fireEvent.click(remember);
  expect(savedState()).not.toContain(key);
  expect(readProviderState(localStorage).keys.openai).toBe(key);
  fireEvent.click(remember);
  fireEvent.click(remove);

  expect(input).toHaveValue('');
  expect(remember).not.toBeChecked();
  expect(savedState()).not.toContain(key);
  expect(readProviderState(localStorage).keys.openai).toBeUndefined();

  fireEvent.change(input, { target: { value: key } });
  fireEvent.click(remove);
  expect(sessionStorage.length).toBe(0);
  expect(readProviderState(localStorage).keys.openai).toBeUndefined();
});

it('moves legacy keys into the session without dropping settings or explicitly remembered keys', () => {
  localStorage.setItem(
    PROVIDER_STORAGE_KEY,
    JSON.stringify({
      activeProvider: 'openai',
      cleanWorkspaceMode: true,
      keys: { openai: key, groq: otherKey },
      rememberKeys: { groq: true },
      models: { openai: { pro: 'gpt-4.1' } },
    }),
  );

  const state = readProviderState(localStorage);
  expect(state).toMatchObject({
    activeProvider: 'openai',
    cleanMode: true,
    keys: { openai: key, groq: otherKey },
    rememberKeys: { groq: true },
    models: { openai: { pro: 'gpt-4.1' } },
  });
  expect(savedState()).not.toContain(key);
  expect(savedState()).toContain(otherKey);
  expect(readProviderState(localStorage)).toEqual(state);

  sessionStorage.clear();
  expect(readProviderState(localStorage).keys).toEqual({ groq: otherKey });
});
