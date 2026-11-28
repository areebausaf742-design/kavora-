'use client';

import { Fragment, type ReactNode } from 'react';
import {
  hasVisualContent,
  parseComparisonMarkdown,
  parseInline,
  type ComparisonBlock,
  type InlineToken,
} from '@/features/compare/comparison-markdown';

function Inline({ tokens }: { tokens: InlineToken[] }) {
  return (
    <>
      {tokens.map((token, index) => {
        const key = `${token.type}-${index}`;
        if (token.type === 'code')
          return (
            <code key={key} className="rounded-[var(--radius-sm)] bg-elevated px-1 py-0.5 font-mono text-[0.9em] text-foreground">
              {token.text}
            </code>
          );
        if (token.type === 'strong')
          return (
            <strong key={key} className="font-semibold text-foreground">
              {token.text}
            </strong>
          );
        if (token.type === 'emphasis')
          return (
            <em key={key} className="italic">
              {token.text}
            </em>
          );
        if (token.type === 'link')
          return (
            <a
              key={key}
              href={token.href}
              target={token.href.startsWith('#') ? undefined : '_blank'}
              rel={token.href.startsWith('#') ? undefined : 'noopener noreferrer'}
              className="text-foreground underline decoration-border underline-offset-2 transition hover:decoration-foreground"
            >
              {token.text}
            </a>
          );
        return <Fragment key={key}>{token.text}</Fragment>;
      })}
    </>
  );
}

function Heading({ level, children }: { level: 1 | 2 | 3 | 4; children: ReactNode }) {
  if (level <= 2)
    return <h3 className="mb-2 mt-5 text-base font-semibold tracking-tight text-foreground first:mt-0">{children}</h3>;
  return <h4 className="mb-1.5 mt-4 text-sm font-semibold text-foreground first:mt-0">{children}</h4>;
}

const ALIGN_CLASS = { left: 'text-left', center: 'text-center', right: 'text-right' } as const;

/**
 * Comparison card answer renderer.
 *
 * Prose-only answers keep the plain `whitespace-pre-wrap` presentation the
 * comparison view has always used, so ordinary text answers look unchanged.
 *
 * Answers that contain **visual content** (a Markdown table or image) switch to
 * structured blocks, because that is exactly where plain text destroys
 * information:
 * - Tables get their own horizontal scroll container, so a wide comparison stays
 *   intact (never clipped) and never forces the card grid wider than the phone.
 * - Images render full-width, lazy-loaded, with a meaningful alt fallback.
 */
export function ComparisonAnswer({
  content,
  className = '',
}: {
  content: string;
  className?: string;
}) {
  const blocks = parseComparisonMarkdown(content);

  if (!hasVisualContent(blocks))
    return (
      <div className={`whitespace-pre-wrap break-words text-sm leading-7 text-foreground ${className}`}>
        {content}
      </div>
    );

  return (
    <div className={`space-y-3 text-sm leading-7 text-foreground ${className}`}>
      {blocks.map((block, index) => (
        <Block key={`${block.type}-${index}`} block={block} />
      ))}
    </div>
  );
}

function Block({ block }: { block: ComparisonBlock }) {
  if (block.type === 'heading')
    return (
      <Heading level={block.level}>
        <Inline tokens={block.tokens} />
      </Heading>
    );
  if (block.type === 'paragraph')
    return (
      <p className="break-words">
        <Inline tokens={block.tokens} />
      </p>
    );
  if (block.type === 'quote')
    return (
      <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
        <Inline tokens={block.tokens} />
      </blockquote>
    );
  if (block.type === 'list') {
    const ListTag = block.ordered ? 'ol' : 'ul';
    return (
      <ListTag className={`space-y-1.5 pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'}`}>
        {block.items.map((item, index) => (
          <li key={index} className="break-words pl-0.5">
            <Inline tokens={item} />
          </li>
        ))}
      </ListTag>
    );
  }
  if (block.type === 'code')
    return (
      <figure className="overflow-hidden rounded-[var(--radius-md)] border border-border bg-surface">
        {block.language && (
          <figcaption className="border-b border-border px-3 py-1.5 font-mono text-xs text-muted-foreground">
            {block.language}
          </figcaption>
        )}
        {/* Wide code scrolls inside the card instead of stretching the layout. */}
        <pre className="overflow-x-auto px-3 py-3 text-xs leading-6 text-foreground">
          <code className="font-mono">{block.code}</code>
        </pre>
      </figure>
    );
  if (block.type === 'table')
    return (
      <figure className="min-w-0">
        <div className="w-full overflow-x-auto overscroll-x-contain rounded-[var(--radius-md)] border border-border">
          <table className="w-full min-w-full border-collapse text-xs">
            <thead>
              <tr className="bg-elevated/60">
                {block.table.headers.map((header, index) => (
                  <th
                    key={index}
                    scope="col"
                    className={`whitespace-nowrap border-b border-border px-3 py-2 font-semibold text-foreground ${ALIGN_CLASS[block.table.align[index] ?? 'left']}`}
                  >
                    <Inline tokens={parseInline(header)} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.table.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-border/60 last:border-0">
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className={`border-b border-border/60 px-3 py-2 align-top text-muted-foreground ${ALIGN_CLASS[block.table.align[cellIndex] ?? 'left']}`}
                    >
                      <Inline tokens={parseInline(cell)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </figure>
    );
  return (
    <figure className="space-y-1.5">
      {/* eslint-disable-next-line @next/next/no-img-element -- model-authored answer image, unknown intrinsic size */}
      <img
        src={block.src}
        alt={block.alt || 'Comparison illustration'}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className="max-h-72 w-full rounded-[var(--radius-md)] border border-border object-contain"
      />
      {block.alt && <figcaption className="text-xs text-muted-foreground">{block.alt}</figcaption>}
    </figure>
  );
}