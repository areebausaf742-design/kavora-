// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Sidebar } from '@/components/layout/Sidebar';
import { TopBar } from '@/components/layout/TopBar';
import { WorkbenchPanel } from '@/components/chat/WorkbenchPanel';
import { MessageList } from '@/components/chat/MessageList';
import { MessageTurn } from '@/components/chat/MessageTurn';
import type { Artifact, Message } from '@/types/workspace';

afterEach(() => {
  cleanup();
});

const noop = () => {};

describe('Kavora UI Audit — Shell & Workbench', () => {
  describe('Sidebar (D7 & D13)', () => {
    it('renders the Studios section with lucide icons while keeping aria-label="Threads" intact', () => {
      const { container } = render(
        createElement(Sidebar, {
          threads: [],
          activeId: null,
          toggle: noop,
          newThread: noop,
          search: noop,
          select: noop,
          pin: noop,
          rename: noop,
          remove: noop,
          setTheme: noop,
          exportThread: noop,
          openSettings: noop,
          openShortcuts: noop,
        }),
      );

      const nav = screen.getByRole('navigation', { name: 'Threads' });
      expect(nav).toBeTruthy();

      const studiosSection = within(nav).getByRole('region', { name: 'Studios' });
      expect(within(studiosSection).getByText('Studios')).toBeTruthy();

      const expectedLinks = [
        { label: 'Compare', href: '/compare' },
        { label: 'Workflows', href: '/workflows' },
        { label: 'Memory', href: '/memory' },
        { label: 'Artifacts', href: '/artifacts' },
      ];

      for (const { label, href } of expectedLinks) {
        const link = within(studiosSection).getByRole('link', { name: label });
        expect(link.getAttribute('href')).toBe(href);
        expect(link.querySelector('svg')).toBeTruthy();
      }

      // Existing parent DOM structure under nav.sidebar stays intact (header, 2 action buttons, scroll area, footer)
      expect(container.querySelector('nav.sidebar > .sidebar-header')).toBeTruthy();
      expect(container.querySelector('nav.sidebar > .footer')).toBeTruthy();
    });

    it('replaces "Demo threads reset" with "Conversation history cleared"', () => {
      const shellSource = readFileSync(
        resolve(process.cwd(), 'src/components/layout/WorkspaceShell.tsx'),
        'utf8',
      );
      const sidebarSource = readFileSync(
        resolve(process.cwd(), 'src/components/layout/Sidebar.tsx'),
        'utf8',
      );

      expect(shellSource).not.toContain('Demo threads reset');
      expect(sidebarSource).not.toContain('Demo threads reset');
      expect(shellSource).toContain('Conversation history cleared');
    });
  });

  describe('TopBar (D5)', () => {
    it('renders a clean h-12 safe-area header with sidebar toggle, thread title, and actions', () => {
      const messages: Message[] = [
        { id: 'u1', role: 'user', content: 'Hello' },
      ];

      render(
        createElement(TopBar, {
          collapsed: true,
          modelId: 'kavora',
          toggle: noop,
          selectModel: noop,
          threadTitle: 'UI Audit Review',
          messages,
          onExport: noop,
          onImport: noop,
        }),
      );

      const header = screen.getByRole('banner', { name: 'Workspace controls' });
      expect(header.className).toContain('h-12');
      expect(header.className).toContain('pt-[env(safe-area-inset-top)]');
      expect(within(header).getByRole('button', { name: 'Open sidebar' })).toBeTruthy();
      expect(within(header).getByTestId('topbar-thread-title').textContent).toBe('UI Audit Review');
      expect(within(header).getByRole('button', { name: 'Export thread' })).toBeTruthy();
    });
  });

  describe('WorkbenchPanel (D3 & D4)', () => {
    const previewableCases: Array<{ language: string; code: string }> = [
      { language: 'html', code: '<div>Hello HTML</div>' },
      { language: 'svg', code: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>' },
      { language: 'markdown', code: '# Heading\n\nBody text.' },
      { language: 'mermaid', code: 'graph TD; A-->B;' },
    ];

    for (const { language, code } of previewableCases) {
      it(`defaults to the preview tab for ${language} artifacts without an h-96 lock`, () => {
        const artifact: Artifact = {
          id: `art-${language}`,
          title: `Sample ${language}`,
          language,
          code,
        };

        const { container } = render(
          createElement(WorkbenchPanel, {
            artifact,
            onClose: noop,
          }),
        );

        const previewTab = screen.getByRole('tab', { name: 'Preview' });
        const codeTab = screen.getByRole('tab', { name: 'Code' });
        expect(previewTab.getAttribute('aria-selected')).toBe('true');
        expect(codeTab.getAttribute('aria-selected')).toBe('false');

        const panel = container.querySelector('#workbench-panel-preview');
        expect(panel).toBeTruthy();
        expect(panel?.className).toContain('flex-1');
        expect(panel?.className).toContain('min-h-0');
        expect(panel?.className).toContain('h-full');
        expect(panel?.className).toContain('w-full');

        const iframe = container.querySelector('iframe');
        if (language !== 'markdown') {
          expect(iframe).toBeTruthy();
          expect(iframe?.className).not.toContain('h-96');
          expect(iframe?.className).toContain('flex-1');
          expect(iframe?.className).toContain('min-h-0');
          expect(iframe?.className).toContain('h-full');
          expect(iframe?.className).toContain('w-full');
        }
      });
    }

    it('defaults to the code tab for non-rendered code artifacts and switches defaults on artifact change', () => {
      const tsArtifact: Artifact = {
        id: 'art-ts',
        title: 'helper.ts',
        language: 'typescript',
        code: 'export const add = (a: number, b: number) => a + b;',
      };

      const htmlArtifact: Artifact = {
        id: 'art-html-2',
        title: 'page.html',
        language: 'html',
        code: '<p>Preview</p>',
      };

      const { rerender } = render(
        createElement(WorkbenchPanel, {
          artifact: tsArtifact,
          onClose: noop,
        }),
      );

      expect(screen.getByRole('tab', { name: 'Code' }).getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('tab', { name: 'Preview' }).hasAttribute('disabled')).toBe(true);

      rerender(
        createElement(WorkbenchPanel, {
          artifact: htmlArtifact,
          onClose: noop,
        }),
      );

      expect(screen.getByRole('tab', { name: 'Preview' }).getAttribute('aria-selected')).toBe('true');
    });
  });

  describe('MessageList & MessageTurn (C3, D6, D12)', () => {
    it('renders the static sans-serif empty heading "What can I help with?"', () => {
      render(
        createElement(MessageList, {
          messages: [],
          busy: false,
          onOpen: noop,
          onRevise: noop,
          onBranch: noop,
        }),
      );

      const headings = screen.getAllByRole('heading');
      expect(headings).toHaveLength(1);
      const heading = headings[0];
      expect(heading.textContent).toBe('What can I help with?');
      expect(heading.className).toContain('font-sans');
      expect(heading.className).toContain('text-2xl');
      expect(heading.className).toContain('leading-8');
      expect(heading.className).toContain('font-medium');
      expect(heading.className).toContain('tracking-tight');
      expect(heading.className).toContain('text-[var(--text)]');
    });

    it('keeps .jump-to-latest at z-20 outside the .conversation-scroll fade mask', () => {
      const messages: Message[] = [
        { id: 'u1', role: 'user', content: 'First message' },
        { id: 'a1', role: 'assistant', content: 'First reply', status: 'complete' },
      ];

      const { container } = render(
        createElement(MessageList, {
          messages,
          busy: false,
          onOpen: noop,
          onRevise: noop,
          onBranch: noop,
        }),
      );

      const scroller = container.querySelector('.conversation-scroll') as HTMLDivElement;
      expect(scroller).toBeTruthy();

      Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true });
      Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true });
      Object.defineProperty(scroller, 'scrollTop', { value: 100, configurable: true });

      fireEvent.scroll(scroller);

      const jumpButton = screen.getByRole('button', { name: 'Jump to latest' });
      expect(jumpButton.className).toContain('jump-to-latest');
      expect(jumpButton.className).toContain('z-20');
      expect(scroller.contains(jumpButton)).toBe(false);
    });

    it('renders user turn as a right-aligned bubble and assistant turn as left-aligned full-width', () => {
      const userMessage: Message = { id: 'u1', role: 'user', content: 'Audit this layout' };
      const assistantMessage: Message = {
        id: 'a1',
        role: 'assistant',
        content: 'Here is the audit.',
        status: 'complete',
      };

      const { container } = render(
        createElement(MessageList, {
          messages: [userMessage, assistantMessage],
          busy: false,
          onOpen: noop,
          onRevise: noop,
          onBranch: noop,
        }),
      );

      const userTurn = container.querySelector('.user-turn');
      const userBubble = container.querySelector('.user-prompt');
      expect(userTurn?.className).toContain('items-end');
      expect(userBubble?.className).toContain('max-w-[80%]');
      expect(userBubble?.className).toContain('rounded-2xl');
      expect(userBubble?.className).toContain('bg-[var(--elevated)]');
      expect(userBubble?.className).toContain('px-4');
      expect(userBubble?.className).toContain('py-2.5');
      expect(userBubble?.className).toContain('text-[var(--text)]');

      const assistantTurn = container.querySelector('.assistant-turn');
      expect(assistantTurn?.className).toContain('w-full');
      expect(assistantTurn?.className).toContain('bg-transparent');
      expect(assistantTurn?.className).toContain('border-0');
      expect(assistantTurn?.className).toContain('text-left');
      expect(assistantTurn?.querySelector('img, .avatar')).toBeNull();
    });

    it('renders at most 1 active streaming indicator during every streaming phase', () => {
      const countActiveIndicators = (container: HTMLElement) =>
        container.querySelectorAll('[data-streaming-indicator="true"]').length;

      // Phase 1: pending busy before assistant message exists
      const pending = render(
        createElement(MessageList, {
          messages: [{ id: 'u1', role: 'user', content: 'Hi' }],
          busy: true,
          onOpen: noop,
          onRevise: noop,
          onBranch: noop,
        }),
      );
      expect(countActiveIndicators(pending.container)).toBe(1);
      expect(pending.container.querySelectorAll('.kavora-thinking-wrap')).toHaveLength(1);
      expect(pending.container.querySelectorAll('.is-streaming')).toHaveLength(0);
      pending.unmount();

      // Phase 2: streaming assistant message with empty content (thinking)
      const thinking = render(
        createElement(MessageList, {
          messages: [
            { id: 'u1', role: 'user', content: 'Hi' },
            { id: 'a1', role: 'assistant', content: '', status: 'streaming' },
          ],
          busy: true,
          onOpen: noop,
          onRevise: noop,
          onBranch: noop,
        }),
      );
      expect(countActiveIndicators(thinking.container)).toBe(1);
      expect(thinking.container.querySelectorAll('.kavora-thinking-wrap')).toHaveLength(1);
      expect(thinking.container.querySelectorAll('.is-streaming')).toHaveLength(0);
      thinking.unmount();

      // Phase 3: streaming assistant message with tokens arriving
      const streamingText = render(
        createElement(MessageList, {
          messages: [
            { id: 'u1', role: 'user', content: 'Hi' },
            { id: 'a1', role: 'assistant', content: 'Streaming reply...', status: 'streaming' },
          ],
          busy: true,
          onOpen: noop,
          onRevise: noop,
          onBranch: noop,
        }),
      );
      expect(countActiveIndicators(streamingText.container)).toBe(1);
      expect(streamingText.container.querySelectorAll('.kavora-thinking-wrap')).toHaveLength(0);
      expect(streamingText.container.querySelectorAll('.is-streaming')).toHaveLength(1);
      streamingText.unmount();

      // Phase 4: searching web during streaming
      const searching = render(
        createElement(MessageTurn, {
          message: {
            id: 'a2',
            role: 'assistant',
            content: '',
            status: 'streaming',
            search: { status: 'searching', sources: [] },
          },
          busy: true,
          onOpen: vi.fn(),
          onRevise: vi.fn(),
          onBranch: vi.fn(),
        }),
      );
      expect(countActiveIndicators(searching.container)).toBe(1);
      expect(searching.container.querySelectorAll('.kavora-thinking-wrap')).toHaveLength(0);
      expect(searching.container.querySelectorAll('.is-streaming')).toHaveLength(0);
    });
  });

  describe('WorkspaceShell layout', () => {
    it('uses clean flex layout with WorkbenchPanel, ComposerDock, and updated welcome heading', () => {
      const source = readFileSync(
        resolve(process.cwd(), 'src/components/layout/WorkspaceShell.tsx'),
        'utf8',
      );
      expect(source).toContain('className="workspace flex');
      expect(source).toContain('className="stage flex flex-1 flex-col min-w-0 min-h-0"');
      expect(source).toContain('What can I help with?');
      expect(source).toContain('WorkbenchPanel');
      expect(source).toContain('ComposerDock');
    });
  });
});
