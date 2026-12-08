import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { loadPluginConnections, type PluginConnectionsSnapshot } from '@/features/plugins/ui/api';

vi.mock('@/features/plugins/ui/api', () => ({ loadPluginConnections: vi.fn() }));

const emptySnapshot: PluginConnectionsSnapshot = {
  ok: true,
  action: 'plugin.connections.list',
  readiness: {
    authConfigured: true,
    persistenceConfigured: true,
    encryptionConfigured: true,
    serverProvidersEnabled: true,
  },
  providers: [],
  connections: [],
};

function renderDock() {
  return render(
    <ComposerDock
      streaming={false}
      onSend={vi.fn(() => true)}
      onStop={vi.fn()}
      extended={false}
      onExtendedChange={vi.fn()}
    />,
  );
}

function openPluginPicker() {
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Plugins' }));
}

beforeEach(() => {
  vi.mocked(loadPluginConnections).mockReset();
  vi.mocked(loadPluginConnections).mockResolvedValue(emptySnapshot);
});

describe('composer plugin menu dismissal', () => {
  it('closes the Plus menu on mousedown outside the menu container, but not inside it', () => {
    renderDock();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    const menu = screen.getByTestId('command-popover');

    fireEvent.mouseDown(menu);
    expect(menu).toBeInTheDocument();

    // The textarea is outside the menu even though it is inside the composer.
    fireEvent.mouseDown(screen.getByRole('textbox', { name: 'Message Kavora' }));
    expect(screen.queryByTestId('command-popover')).not.toBeInTheDocument();
  });

  it('closes the Plus menu when Plugins is chosen and opens the picker', async () => {
    renderDock();
    openPluginPicker();

    expect(
      await screen.findByRole('heading', { name: 'Plugins for this turn' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('command-popover')).not.toBeInTheDocument();
  });

  it('closes the plugin picker on mousedown outside it', async () => {
    renderDock();
    openPluginPicker();
    expect(
      await screen.findByRole('heading', { name: 'Plugins for this turn' }),
    ).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('textbox', { name: 'Message Kavora' }));
    expect(
      screen.queryByRole('heading', { name: 'Plugins for this turn' }),
    ).not.toBeInTheDocument();
  });

  it('closes the plugin picker on Escape and returns focus to the Plus button', async () => {
    renderDock();
    const trigger = screen.getByRole('button', { name: 'More options' });
    openPluginPicker();
    expect(
      await screen.findByRole('heading', { name: 'Plugins for this turn' }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.queryByRole('heading', { name: 'Plugins for this turn' }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
