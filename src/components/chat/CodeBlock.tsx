'use client';
import { Check, Copy, PanelRightOpen } from 'lucide-react';
import { useState } from 'react';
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
export function CodeBlock({
  artifact,
  onOpen,
}: {
  artifact: Artifact;
  onOpen?: (artifact: Artifact) => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <figure className="code-block">
      <figcaption>
        <span className="code-language">{artifact.language}</span>
        <span className="code-lines">{artifact.code.split('\n').length} lines</span>
        <span className="code-actions">
          <Button
            className="text-action"
            onClick={async () => setCopied(await copyText(artifact.code))}
          >
            {copied ? <Check /> : <Copy />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          {onOpen && (
            <Button
              className="icon"
              aria-label="Open in Artifact Panel"
              onClick={() => onOpen(artifact)}
            >
              <PanelRightOpen />
            </Button>
          )}
        </span>
      </figcaption>
      <pre tabIndex={0} aria-label={artifact.title}>
        <code>{artifact.code}</code>
      </pre>
    </figure>
  );
}
