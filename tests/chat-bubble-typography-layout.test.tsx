// @vitest-environment jsdom
/**
 * Chat bubble width + assistant typography contract.
 *
 * Regression: a short prompt ("Hii bro") wrapped onto two lines inside a
 * narrow, oddly shaped bubble because the bubble's `max-width: 80%` was
 * resolved against a shrink-to-fit flex column that had no defined width (a
 * cyclic percentage, so browsers fell back to an intrinsic size). The bubble
 * now sizes itself (`w-fit`), caps against the turn width
 * (`max-w-[85%]`) and keeps its natural line.
 *
 * The assistant prose keeps a real block rhythm: leading-7 line height,
 * space-y-4 between top-level blocks and a disc list with pl-5.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MessageList } from '@/components/chat/MessageList';
import { MemoizedMarkdown } from '@/components/chat/MemoizedMarkdown';

afterEach(() => {
  cleanup();
});

const noop = () => {};
const chatCss = readFileSync(join(process.cwd(), 'src/styles/chat.css'), 'utf8');

/** The declaration block of the first rule whose selector matches `pattern`. */
function ruleBlock(pattern: RegExp): string {
  const match = pattern.exec(chatCss);
  if (!match) return '';
  const start = chatCss.indexOf('{', match.index);
  const end = chatCss.indexOf('}', start);
  return chatCss.slice(start + 1, end);
}

function renderTurn(content: string) {
  return render(
    createElement(MessageList, {
      messages: [
        { id: 'u1', role: 'user' as const, content },
        { id: 'a1', role: 'assistant' as const, content: 'Reply.', status: 'complete' as const },
      ],
      busy: false,
      onOpen: noop,
      onRevise: noop,
      onBranch: noop,
    }),
  );
}

describe('user message bubble sizing', () => {
  it('sizes the bubble to its content instead of a fixed width', () => {
    const { container } = renderTurn('Hii bro');
    const bubble = container.querySelector('.user-prompt');
    expect(bubble).not.toBeNull();
    const classes = bubble!.className;

    // Shrink-to-fit: no stretched/full-width bubble.
    expect(classes).toContain('w-fit');
    expect(classes).not.toContain('w-full');

    // Hardcoded fixed widths are gone (a `max-w-[…]` cap is fine).
    expect(classes).not.toMatch(/(?:^|\s)w-\[/);

    // The old cyclic 80% cap (which collapsed short prompts) is gone.
    expect(classes).not.toContain('max-w-[80%]');
    expect(classes).toContain('max-w-[85%]');

    // Breathing room from the new padding contract.
    expect(classes).toContain('px-4');
    expect(classes).toContain('py-2.5');
  });

  it('never lets `overflow-wrap: anywhere` break "Hii bro" across two lines', () => {
    const block = ruleBlock(/\.user-prompt\.kv-msg-user-bubble\s*\{/);
    expect(block).not.toMatch(/overflow-wrap:\s*anywhere/);
    // Wrap only at real word boundaries, and keep authored newlines.
    expect(block).toMatch(/overflow-wrap:\s*break-word/);
    expect(block).toMatch(/word-break:\s*normal/);
    expect(block).toMatch(/white-space:\s*pre-wrap/);
  });

  it('resolves the bubble percentage cap against the turn, not its own stack', () => {
    // The prompt inside the stack must not re-declare a percentage cap.
    expect(chatCss).not.toMatch(
      /\.kv-msg-user-stack\s*>\s*\.user-prompt[^{]*\{[^}]*max-width:\s*\d+%/,
    );
    // The stack itself is full-width so `max-w-[85%]` on the bubble has a
    // non-cyclic containing block.
    const stack = ruleBlock(/\.kv-msg-user-stack\s*\{/);
    expect(stack).toMatch(/width:\s*100%/);
    expect(stack).toMatch(/align-items:\s*flex-end/);
    // The row is the alignment owner: right-aligned, with room for the trigger.
    const row = ruleBlock(/\.user-row\s*\{/);
    expect(row).toMatch(/justify-content:\s*flex-end/);
    expect(row).toMatch(/align-items:\s*flex-start/);
  });

  it('declares the block rhythm once, so paragraphs never double their gap', () => {
    // Blocks are flush; the previous sibling supplies the 16px gap.
    const pRule = ruleBlock(/\.editorial-prose\.kv-msg-prose p\s*\{/);
    expect(pRule).toMatch(/margin:\s*0;/);
    const flowRule = ruleBlock(/\.editorial-prose\.kv-msg-prose > \* \+ \*\s*\{/);
    expect(flowRule).toMatch(/margin-top:\s*16px;/);

    // Nothing dangles below the last block: no trailing bottom margins.
    expect(pRule).toMatch(/margin:\s*0;/);
    const listRule = ruleBlock(
      /\.editorial-prose\.kv-msg-prose ul,\n\.editorial-prose\.kv-msg-prose ol\s*\{/,
    );
    expect(listRule).toMatch(/margin:\s*0;/);
    expect(listRule).toMatch(/padding-left:\s*20px;/);
    for (const selector of ['blockquote', 'pre', 'hr']) {
      const block = ruleBlock(new RegExp(`\\.editorial-prose\\.kv-msg-prose ${selector}\\s*\\{`));
      expect(block, `${selector} block`).toMatch(/margin:\s*0/);
    }
    // Headings own their rhythm under a `>` child selector, so the generic
    // `> * + *` rule cannot silently flatten them.
    expect(chatCss).toMatch(/\.editorial-prose\.kv-msg-prose > h2\s*\{/);
  });

  it('keeps the bubble right-aligned inside a strict left-aligned assistant turn', () => {
    const { container } = renderTurn('Hii bro');
    const turn = container.querySelector('.user-turn');
    expect(turn?.className).toContain('items-end');
    const assistant = container.querySelector('.assistant-turn');
    expect(assistant?.className).toContain('text-left');
    expect(assistant?.className).toContain('w-full');
  });
});

describe('assistant message typography', () => {
  it('gives the assistant prose a relaxed line height and block rhythm', () => {
    const { container } = renderTurn('Hii bro');
    const prose = container.querySelector('.kv-msg-prose');
    expect(prose).not.toBeNull();
    const classes = prose!.className;
    expect(classes).toContain('leading-7');
    expect(classes).toContain('space-y-4');
    expect(classes).toContain('text-left');
  });

  it('renders Markdown lists as a real disc list with pl-5', () => {
    const content = '- repo one\n- repo two\n- repo three';
    const { container } = render(createElement(MemoizedMarkdown, { content }));
    const list = container.querySelector('ul');
    expect(list).not.toBeNull();
    const classes = list!.className;
    expect(classes).toContain('list-disc');
    expect(classes).toContain('pl-5');
    expect(classes).toContain('space-y-2');
    // Lists must be real list items, not flattened paragraphs.
    expect(container.querySelectorAll('li')).toHaveLength(3);
  });

  it('renders GFM tables inside the overflow-safe table wrapper', () => {
    const content = '| Source | Best for |\n| --- | --- |\n| NASA | Cycle context |';
    const { container } = render(createElement(MemoizedMarkdown, { content }));
    expect(container.querySelector('.kavora-table-wrap table')).not.toBeNull();
    expect(container.querySelectorAll('th')).toHaveLength(2);
    expect(container.querySelectorAll('tbody td')).toHaveLength(2);
  });

  it('keeps nested and ordered lists styled as lists', () => {
    const content = '1. first\n2. second\n\n   - nested a\n   - nested b';
    const { container } = render(createElement(MemoizedMarkdown, { content }));
    expect(container.querySelector('ol')?.className).toContain('list-decimal');
    expect(container.querySelector('ol ol, ul ul, ul ol, ol ul')).not.toBeNull();
  });

  it('styles paragraphs so successive blocks are separated, not glued together', () => {
    const content = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.';
    const { container } = render(createElement(MemoizedMarkdown, { content }));
    const paragraphs = container.querySelectorAll('p');
    expect(paragraphs).toHaveLength(3);
    for (const paragraph of paragraphs) {
      // Margin between blocks is owned by space-y-4 on the wrapper.
      expect(paragraph.className).not.toContain('mb-');
    }
    const pRule = ruleBlock(/\.editorial-prose\.kv-msg-prose\s+p\s*\{/);
    expect(pRule).toMatch(/margin:\s*0;/);
  });

  it('gives the action icons a gap-2 rhythm below the message', () => {
    const { container } = renderTurn('Hii bro');
    const actions = container.querySelector('.response-actions');
    expect(actions).not.toBeNull();
    expect(actions!.className).toContain('gap-2');
    const block = ruleBlock(/\.response-actions\.kv-msg-actions\s*\{/);
    expect(block).toMatch(/gap:\s*8px/);
    // Icons stay on an 32px box so hairline icons do not jitter.
    expect(block).toMatch(/min-height:\s*32px/);
  });

  it('wraps long prompts at word boundaries instead of clipping them', () => {
    const long =
      'A much longer prompt that should wrap only because it plainly exceeds the reading column';
    const { container } = renderTurn(long);
    const bubble = container.querySelector('.user-prompt');
    expect(bubble?.className).toContain('w-fit');
    expect(bubble?.className).toContain('max-w-[85%]');
  });
});
