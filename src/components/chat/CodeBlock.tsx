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
    <figure className="code-block kv-code-block my-5 overflow-hidden rounded-[var(--radius-md)] border border-[var(--hairline)] bg-[var(--surface)] text-left">
      <figcaption className="kv-code-header flex items-center justify-between gap-3 border-b border-[var(--hairline)] bg-[var(--surface)]">
        <span className="code-language kv-code-lang font-mono text-xs leading-4 text-muted-foreground">{language}</span>
        <span className="code-actions flex items-center gap-1">
          <Button
            className="kv-code-copy inline-flex items-center justify-center rounded-[var(--radius-sm)] border-0 bg-transparent text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
            aria-label={copied ? 'Copied' : 'Copy code'}
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <Check className="size-3.5" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
          </Button>
          {onOpen && (
            <Button
              className="kv-code-copy inline-flex items-center justify-center rounded-[var(--radius-sm)] border-0 bg-transparent text-muted-foreground transition-colors hover:bg-elevated hover:text-foreground"
              aria-label="Open in Artifact Panel"
              onClick={() => onOpen(artifact)}
            >
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </span>
      </figcaption>
      <pre
        tabIndex={0}
        aria-label={artifact.title}
        className="kv-code-body m-0 overflow-x-auto bg-[var(--surface)] p-4 px-5 font-mono leading-5"
      >
        <code>{artifact.code}</code>
      </pre>
    </figure>
  );
});
