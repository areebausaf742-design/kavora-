'use client';
import { memo, useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';

const STREAMING_SPLIT_THRESHOLD = 1000;
const MIN_BLOCK_CHUNK_CHARS = 600;

export const markdownComponents: Components = {
  table: (props) => {
    const { node, ...rest } = props;
    void node;
    return (
      <div className="kavora-table-wrap">
        <table {...rest} />
      </div>
    );
  },
  a: (props) => {
    const { node, ...rest } = props;
    void node;
    const href = typeof rest.href === 'string' ? rest.href : '';
    if (href.startsWith('#source-')) {
      // In-page citation pointing at a source card; no new tab.
      return <a {...rest} className="citation-ref" />;
    }
    const external = /^https?:\/\//i.test(href);
    return external ? <a {...rest} target="_blank" rel="noopener noreferrer" /> : <a {...rest} />;
  },
};

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({ content }: { content: string }) {
  return <Markdown components={markdownComponents}>{content}</Markdown>;
});

function isUnsafeBoundaryLine(line: string): boolean {
  if (/^[ ]{0,3}(?:[-*+]|\d{1,9}[.)])\s/.test(line)) return true;
  if (/^[ ]{0,3}>/.test(line)) return true;
  if (/^[ ]{2,}\S/.test(line)) return true;
  if (/\|/.test(line)) return true;
  if (/^[ ]{0,3}[=-]+[ ]*$/.test(line)) return true;
  return false;
}

/**
 * Split long streaming Markdown into immutable completed top-level block chunks
 * plus one active trailing chunk so only the active tail is re-parsed per delta.
 */
export function splitStreamingMarkdownBlocks(markdown: string): string[] {
  if (
    markdown.length <= STREAMING_SPLIT_THRESHOLD ||
    /^[ \t]{0,3}\[[^\]]+\]:[ \t]*/m.test(markdown)
  ) {
    return [markdown];
  }

  const lines = markdown.split('\n');
  const blocks: string[] = [];
  let fence: { char: '`' | '~'; length: number } | null = null;
  let chunkStart = 0;
  let chunkLength = 0;
  let lastNonEmptyLine = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    chunkLength += line.length + 1;

    const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const rest = fenceMatch[2] ?? '';
      const char = marker[0] as '`' | '~';
      if (!fence) {
        if (char === '~' || !rest.includes('`')) {
          fence = { char, length: marker.length };
        }
      } else if (fence.char === char && marker.length >= fence.length && rest.trim() === '') {
        fence = null;
      }
      lastNonEmptyLine = line;
      continue;
    }

    if (fence) {
      if (line.trim() !== '') lastNonEmptyLine = line;
      continue;
    }

    if (line.trim() === '' && chunkLength >= MIN_BLOCK_CHUNK_CHARS && lastNonEmptyLine !== '') {
      // Find next non-empty line to verify we are not splitting inside a multi-paragraph list/blockquote/setext.
      let nextNonEmpty = '';
      for (let j = i + 1; j < lines.length; j += 1) {
        if ((lines[j] ?? '').trim() !== '') {
          nextNonEmpty = lines[j] ?? '';
          break;
        }
      }
      if (
        nextNonEmpty !== '' &&
        !isUnsafeBoundaryLine(lastNonEmptyLine) &&
        !isUnsafeBoundaryLine(nextNonEmpty)
      ) {
        const segment = lines.slice(chunkStart, i).join('\n');
        if (segment.trim()) {
          blocks.push(segment);
          chunkStart = i + 1;
          chunkLength = 0;
        }
      }
    } else if (line.trim() !== '') {
      lastNonEmptyLine = line;
    }
  }

  const tail = lines.slice(chunkStart).join('\n');
  if (tail.trim() || blocks.length === 0) {
    blocks.push(tail);
  }
  return blocks;
}

export const MemoizedMarkdown = memo(function MemoizedMarkdown({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const blocks = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(content) : [content]),
    [content, streaming],
  );

  if (blocks.length === 1) {
    return <MemoMarkdownBlock content={blocks[0]!} />;
  }

  return (
    <>
      {blocks.map((block, index) => (
        <MemoMarkdownBlock key={index} content={block} />
      ))}
    </>
  );
});
