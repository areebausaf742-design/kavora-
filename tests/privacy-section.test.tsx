import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivacySection } from '@/components/settings/PrivacySection';
import { MEMORY_STORAGE_KEY } from '@/features/memory/memory-store';
import { SETTINGS_CACHE_KEY } from '@/features/settings/settings-schema';
import { createDefaultSnapshot, STORAGE_KEY } from '@/lib/workspace-storage';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PrivacySection', () => {
  it('clears workspace preferences when deleting all data', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...createDefaultSnapshot(),
        modelId: 'pro',
        settings: { systemInstructions: 'Keep my private instructions', defaultExtendedThinking: true },
      }),
    );
    localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify({ data: { chat: { systemInstructions: 'Saved' } } }));
    localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify([{ id: 'memory-1', text: 'Private memory' }]));
    localStorage.setItem('kavora.workspace.api-sync.v1', JSON.stringify({ threads: { one: 'two' } }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));

    render(<PrivacySection />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete all data' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete all data?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete all data' }));

    await waitFor(() => {
      const workspace = JSON.parse(localStorage.getItem(STORAGE_KEY)!);
      expect(workspace.modelId).toBe('kavora');
      expect(workspace.settings).toEqual({
        systemInstructions: '',
        defaultExtendedThinking: false,
      });
    });
    expect(localStorage.getItem(SETTINGS_CACHE_KEY)).toBeNull();
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toBe('[]');
    expect(localStorage.getItem('kavora.workspace.api-sync.v1')).toBeNull();
  });
});
