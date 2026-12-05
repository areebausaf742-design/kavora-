import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceErrorBoundary, VoiceSection, VOICE_SETTINGS_STORAGE_KEY } from '@/features/settings/sections/VoiceSection';
import { PlanSection } from '@/features/settings/sections/PlanSection';
import { PersonalizeSection } from '@/features/settings/sections/PersonalizeSection';
import { AboutSection } from '@/features/settings/sections/AboutSection';
import { SETTINGS_CACHE_KEY } from '@/features/settings/settings-schema';
import { STORAGE_KEY } from '@/lib/workspace-storage';
import { MEMORY_STORAGE_KEY } from '@/features/memory/memory-store';

function seedAuthSession() {
  localStorage.setItem(
    'sb-testref-auth-token',
    JSON.stringify({
      access_token: 'test-jwt-token',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: 'user-123',
        email: 'areeba@example.com',
        user_metadata: { display_name: 'Areeba' },
      },
    }),
  );
}

describe('Settings sections & /settings/voice SSR fix', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('VoiceSection renders safely during SSR without ReferenceError', () => {
    const html = renderToString(<VoiceSection />);
    expect(html).toContain('Voice');
    expect(html).toContain('Voice model');
    expect(html).toContain('Playback speed');
    expect(html).toContain('Auto-read responses');
    expect(html).toContain('Test microphone');
  });

  it('VoiceSection persists playback speed and auto-read toggle and supports mic test', async () => {
    const stopTrack = vi.fn();
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop: stopTrack }],
    }));
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    render(<VoiceSection />);

    // Change playback speed
    fireEvent.click(screen.getByRole('button', { name: /Playback speed/i }));
    fireEvent.click(await screen.findByRole('radio', { name: '1.5x' }));

    // Toggle auto-read
    const autoReadSwitch = screen.getByRole('switch', { name: /Auto-read responses/i });
    fireEvent.click(autoReadSwitch);

    const saved = JSON.parse(localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY) ?? '{}');
    expect(saved.playbackSpeed).toBe(1.5);
    expect(saved.autoRead).toBe(true);

    // Microphone test start & stop
    fireEvent.click(screen.getByRole('button', { name: /Test microphone/i }));
    await waitFor(() => {
      expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    });
    expect(await screen.findByRole('button', { name: /Stop microphone test/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Stop microphone test/i }));
    expect(stopTrack).toHaveBeenCalled();
  });

  it('VoiceErrorBoundary catches initialization errors and recovers on retry', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let shouldThrow = true;
    function Bomb() {
      if (shouldThrow) throw new Error('AudioContext exploded');
      return <div>Recovered voice UI</div>;
    }

    render(
      <VoiceErrorBoundary>
        <Bomb />
      </VoiceErrorBoundary>,
    );

    expect(screen.getByText('Voice initialization error')).toBeInTheDocument();
    expect(screen.getByText('AudioContext exploded')).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry voice setup' }));
    expect(screen.getByText('Recovered voice UI')).toBeInTheDocument();
    consoleSpy.mockRestore();
  });

  it('PlanSection renders safely in SSR and displays Guest Local Usage post-mount', async () => {
    const html = renderToString(<PlanSection />);
    expect(html).toContain('Guest Local Usage');

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        threads: [
          {
            id: 'thread-1',
            title: 'Local chat',
            group: 'Today',
            modelId: 'kavora',
            updatedAt: '2026-11-30T00:00:00.000Z',
          },
        ],
        conversations: {
          'thread-1': [
            { id: 'm1', role: 'user', content: 'Hello Kavora!' },
            {
              id: 'm2',
              role: 'assistant',
              content: 'Here is a TypeScript snippet.',
              artifact: {
                id: 'art-1',
                title: 'Sample.ts',
                language: 'typescript',
                code: 'export const x = 1;',
              },
            },
          ],
        },
        activeId: 'thread-1',
        modelId: 'kavora',
        settings: { systemInstructions: '', defaultExtendedThinking: false },
      }),
    );

    localStorage.setItem(
      MEMORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'mem-1',
          title: 'Rule 1',
          category: 'Codebase Rules',
          content: 'Keep code clean.',
          pinned: true,
          tokenCount: 4,
          updatedAt: '2026-11-30T00:00:00.000Z',
        },
      ]),
    );

    render(<PlanSection />);

    await waitFor(() => {
      expect(screen.getByLabelText('Chats')).toHaveTextContent('1');
    });
    expect(screen.getByLabelText('Messages')).toHaveTextContent('2');
    expect(screen.getByLabelText('Artifacts')).toHaveTextContent('1');
    expect(screen.getByLabelText('Memory items')).toHaveTextContent('1');
    expect(screen.getByLabelText('Usage scope')).toHaveTextContent('Guest Local Usage');
  });

  it('PlanSection fetches and reconciles Synced Account Usage when authenticated', async () => {
    seedAuthSession();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/settings')) {
        return Response.json({ data: {} });
      }
      if (url.startsWith('/api/threads?')) {
        return Response.json({
          items: [
            { id: 'srv-1', messageCount: 4, artifactCount: 1 },
            { id: 'srv-2', messageCount: 2, artifactCount: 0 },
          ],
          total: 2,
          nextCursor: null,
        });
      }
      if (url === '/api/threads/srv-1') {
        return Response.json({
          messages: [
            { id: '1', role: 'user', content: 'Explain distributed consensus algorithms in detail.' },
            { id: '2', role: 'assistant', content: 'Raft and Paxos are consensus protocols.' },
          ],
        });
      }
      if (url === '/api/threads/srv-2') {
        return Response.json({
          messages: [
            { id: '3', role: 'user', content: 'Hi' },
            { id: '4', role: 'assistant', content: 'Hello!' },
          ],
        });
      }
      if (url.startsWith('/api/artifacts?')) {
        return Response.json({
          items: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }],
          total: 3,
          nextCursor: null,
        });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<PlanSection />);

    await waitFor(() => {
      expect(screen.getByLabelText('Usage scope')).toHaveTextContent('Synced Account Usage');
      expect(screen.getByLabelText('Chats')).toHaveTextContent('2');
    });
    expect(screen.getByLabelText('Messages')).toHaveTextContent('6');
    expect(screen.getByLabelText('Artifacts')).toHaveTextContent('3');
  });

  it('PersonalizeSection saves locally as guest and to account when signed in', async () => {
    // Guest flow
    const { unmount } = render(<PersonalizeSection />);
    const textarea = screen.getByLabelText('Custom instructions');
    fireEvent.change(textarea, { target: { value: 'Always reply concisely.' } });
    expect(screen.getByRole('status')).toHaveTextContent('Saving...');

    fireEvent.click(screen.getByRole('button', { name: 'Save instructions' }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Saved locally');
    });
    const cached = JSON.parse(localStorage.getItem(SETTINGS_CACHE_KEY) ?? '{}');
    expect(cached.data?.chat?.systemInstructions).toBe('Always reply concisely.');
    unmount();

    // Authenticated flow
    localStorage.clear();
    seedAuthSession();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return Response.json({
          data: {
            appearance: { theme: 'system', textSize: 'default' },
            chat: {
              responseStyle: 'balanced',
              defaultExtendedThinking: false,
              webSearchDefault: false,
              systemInstructions: 'Use British English.',
            },
          },
          version: 2,
        });
      }
      return Response.json({
        data: {
          appearance: { theme: 'system', textSize: 'default' },
          chat: {
            responseStyle: 'balanced',
            defaultExtendedThinking: false,
            webSearchDefault: false,
            systemInstructions: '',
          },
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<PersonalizeSection />);
    const authedTextarea = screen.getByLabelText('Custom instructions');
    fireEvent.change(authedTextarea, { target: { value: 'Use British English.' } });
    expect(screen.getByRole('status')).toHaveTextContent('Saving...');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save instructions/i }));
    });

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Saved to account');
    });
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url) === '/api/settings' && init?.method === 'PATCH',
      ),
    ).toBe(true);
  });

  it('AboutSection opens and closes the accessible Keyboard shortcuts dialog', async () => {
    render(<AboutSection version="0.1.0" />);

    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(within(dialog).getByText('Open command palette')).toBeInTheDocument();
    expect(within(dialog).getByText('Toggle sidebar')).toBeInTheDocument();
    expect(within(dialog).getByText('Stop generation')).toBeInTheDocument();
    // Browser-reserved combinations are not advertised.
    expect(within(dialog).queryByText('New chat')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Settings')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Dictate by voice')).not.toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
