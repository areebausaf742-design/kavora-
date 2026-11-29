'use client';
import { memo, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import {
  VisualExplanationCard,
  VisualExplanationStrip,
  isSafeImageUrl,
  type VisualExplanationImage,
} from './VisualExplanationCard';

const STREAMING_SPLIT_THRESHOLD = 1000;
const MIN_BLOCK_CHUNK_CHARS = 600;

/** Optional source metadata used to label inline citation pills on hover. */
export interface CitationSource {
  domain?: string;
  title?: string;
}

function CopyablePre({ children }: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState('Copy code');
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(ref.current?.querySelector('code')?.textContent ?? '');
      setStatus('Copied');
      setCopied(true);
    } catch {
      setStatus('Copy failed');
      setCopied(false);
    }
  }
  return (
    <pre ref={ref} className="kv-code-body relative max-w-full overflow-x-auto border border-[var(--hairline)] bg-[var(--surface)]">
      <button type="button" onClick={copy} className="kv-code-copy sticky left-full top-2 z-10" aria-label={status}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </button>
      {children}
    </pre>
  );
}

/**
 * When a paragraph contains only images (plus whitespace), return the image
 * list so the caller can render a hero plus grid gallery. Mixed text and
 * image paragraphs return null and render normally.
 */
function paragraphImages(node: unknown): VisualExplanationImage[] | null {
  if (!node || typeof node !== 'object') return null;
  const children = (node as { children?: unknown[] }).children;
  if (!Array.isArray(children)) return null;
  const images: VisualExplanationImage[] = [];
  for (const child of children) {
    if (!child || typeof child !== 'object') return null;
    const record = child as {
      type?: string;
      tagName?: string;
      value?: string;
      properties?: Record<string, unknown>;
    };
    if (record.type === 'text') {
      if (typeof record.value === 'string' && record.value.trim() !== '') return null;
      continue;
    }
    if (record.type === 'element' && record.tagName === 'img') {
      const props = record.properties ?? {};
      const src = typeof props.src === 'string' ? props.src : '';
      const alt = typeof props.alt === 'string' ? props.alt : undefined;
      const title = typeof props.title === 'string' ? props.title : undefined;
      images.push({ src, alt, title });
      continue;
    }
    return null;
  }
  return images.length > 1 ? images : null;
}

function citationTitle(sources: CitationSource[] | undefined, href: string): string {
  const match = /(\d+)$/.exec(href);
  const index = match ? Number(match[1]) : Number.NaN;
  const source =
    sources && Number.isFinite(index) ? sources[index - 1] : undefined;
  const domain = source?.domain?.trim() ?? '';
  const title = source?.title?.trim() ?? '';
  if (domain || title) return [domain, title].filter(Boolean).join(' — ');
  return 'View source';
}

function createMarkdownComponents(
  sources?: CitationSource[],
): Components {
  return {
    p: ({ node, children, ...props }) => {
      const images = paragraphImages(node);
      if (images) {
        return <VisualExplanationStrip images={images} />;
      }
      return node?.children.some((child) => child.type === 'element' && child.tagName === 'img')
        ? <div {...props}>{children}</div>
        : <p {...props}>{children}</p>;
    },
    img: ({ node, src, alt, title }) => {
      void node;
      const imageSrc = typeof src === 'string' ? src : '';
      return <VisualExplanationCard key={imageSrc} src={imageSrc} alt={alt} title={title ?? undefined} />;
    },
    pre: ({ node, children }) => {
      void node;
      return <CopyablePre>{children}</CopyablePre>;
    },
    table: (props) => {
      const { node, ...rest } = props;
      void node;
      return (
        <div className="kavora-table-wrap kv-msg-table-wrap overflow-x-auto max-w-full">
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
        return (
          <a
            {...rest}
            className="citation-ref kv-msg-citation inline-flex h-4 w-4 min-h-4 min-w-4 items-center justify-center leading-4 font-semibold"
            title={citationTitle(sources, href)}
          />
        );
      }
      const external = /^https?:\/\//i.test(href);
      return external ? <a {...rest} target="_blank" rel="noopener noreferrer" /> : <a {...rest} />;
    },
  };
}

export const markdownComponents: Components = createMarkdownComponents();

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({ content, sources }: { content: string; sources?: CitationSource[] }) {
  const components = useMemo(() => createMarkdownComponents(sources), [sources]);
  return <Markdown components={components} urlTransform={(url, key, node) => node.tagName === 'img' && key === 'src' ? (isSafeImageUrl(url) ? url : '') : defaultUrlTransform(url)}>{content}</Markdown>;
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
  sources,
}: {
  content: string;
  streaming?: boolean;
  sources?: CitationSource[];
}) {
  const blocks = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(content) : [content]),
    [content, streaming],
  );

  if (blocks.length === 1) {
    return <MemoMarkdownBlock content={blocks[0]!} sources={sources} />;
  }

  return (
    <>
      {blocks.map((block, index) => (
        <MemoMarkdownBlock key={index} content={block} sources={sources} />
      ))}
    </>
  );
});
