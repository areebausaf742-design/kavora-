'use client';
import { Check, Copy, PanelRightOpen } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui';
import type { Artifact } from '@/types/workspace';

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    toast.error('Copy unavailable. Select the text and copy it manually.');
    return false;
  }
}

const COPIED_FEEDBACK_MS = 1600;

export const CodeBlock = memo(function CodeBlock({
  artifact,
  onOpen,
}: {
  artifact: Artifact;
  onOpen?: (artifact: Artifact) => void;
}) {
  const [copied, setCopied] = useState(false);
  const resetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const language = (artifact.language || 'text').toLowerCase();

  useEffect(
    () => () => {
      if (resetRef.current) clearTimeout(resetRef.current);
    },
    [],
  );

  const handleCopy = async () => {
    if (!(await copyText(artifact.code))) {
      setCopied(false);
      return;
    }
    setCopied(true);
    if (resetRef.current) clearTimeout(resetRef.current);
    resetRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  };

  return (
    <figure className="code-block my-5 overflow-hidden rounded-[var(--radius-md)] border border-[var(--hairline)] bg-[var(--surface)] text-left">
      <figcaption className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--surface)] px-4 py-2">
        <span className="code-language font-mono text-xs text-muted-foreground">{language}</span>
        <span className="code-actions flex items-center gap-1">
          <Button
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border-0 bg-transparent px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check className="size-3.5" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </Button>
          {onOpen && (
            <Button
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border-0 bg-transparent px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
              aria-label="Open in Artifact Panel"
              onClick={() => onOpen(artifact)}
            >
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
              <span>Open in Workbench</span>
            </Button>
          )}
        </span>
      </figcaption>
      <pre
        tabIndex={0}
        aria-label={artifact.title}
        className="m-0 overflow-x-auto bg-[var(--surface)] p-4 font-mono text-sm leading-relaxed"
      >
        <code>{artifact.code}</code>
      </pre>
    </figure>
  );
});
