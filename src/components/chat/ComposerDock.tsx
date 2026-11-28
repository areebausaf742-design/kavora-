'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUp, Check, ChevronDown, FileCode2, Globe, Paperclip, Sparkles, Square, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { Button, DropdownMenu, Input, MenuItem, Tooltip } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { models } from '@/lib/mock-threads';
import { estimateTokens } from '@/lib/token-estimator';
export function ComposerDock({
  modelId,
  selectModel,
  streaming,
  onSend,
  onStop,
  initialDraft = '',
  extended,
  onExtendedChange,
}: {
  modelId: string;
  selectModel: (id: string) => void;
  streaming: boolean;
  onSend: (text: string, extended: boolean) => boolean;
  onStop: () => void;
  initialDraft?: string;
  extended: boolean;
  onExtendedChange: (extended: boolean) => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [context, setContext] = useState<{ name: string; text: string } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const send = () => {
    const text = [
      draft.trim(),
      context ? `Attached context (${context.name}):\n${context.text}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (text.length > 20000) {
      toast.error('Shorten the message or remove some context before sending.');
      return;
    }
    if (text && onSend(text, extended)) {
      setDraft('');
      setContext(null);
      textarea.current?.focus();
    }
  };
  const promptText = [draft, context?.text ?? ''].filter(Boolean).join('\n\n');
  const tokenEstimate = estimateTokens(promptText);
  return (
    <div className="composer-wrap">
      <p className="command-eyebrow inline-flex items-center rounded-full border border-border bg-surface px-3 py-1 text-xs text-text-muted">
        KAVORA OS • REACT TOOLS • HYBRID RAG • 5-PROVIDER BYOK
      </p>
      <form
        className="composer-dock"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="sr-only" htmlFor="composer-message">
          Message Kavora
        </label>
        <div className="composer-input-grow">
          <div className="composer-input-mirror" aria-hidden="true">
            {draft + '\n'}
          </div>
          <Textarea
            ref={textarea}
            id="composer-message"
            className="composer-input"
            placeholder="Ask Kavora anything..."
            maxLength={10000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!streaming) send();
              }
            }}
          />
        </div>
        {context && (
          <div className="context-chip">
            <Paperclip />
            {context.name}
            <Button className="icon" aria-label="Remove context" onClick={() => setContext(null)}>
              <X />
            </Button>
          </div>
        )}
        <div className="composer-toolbar">
          <div className="composer-options">
            <DropdownMenu
              trigger={
                <Button className="composer-pill" aria-label="Composer model">
                  {models.find((m) => m.id === modelId)?.name}
                  <ChevronDown />
                </Button>
              }
            >
              {models.map((m) => (
                <MenuItem key={m.id} onSelect={() => selectModel(m.id)}>
                  {m.name}
                  {m.id === modelId && <Check />}
                </MenuItem>
              ))}
            </DropdownMenu>
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-1 text-xs text-text-muted">
              <Zap aria-hidden="true" className="size-3" /> ReAct Tools
            </span>
            <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-1 text-xs text-text-muted">
              <Globe aria-hidden="true" className="size-3" /> Hybrid RAG
            </span>
            <Button
              className="composer-pill thinking-toggle"
              aria-label="Extended Thinking"
              aria-pressed={extended}
              onClick={() => onExtendedChange(!extended)}
            >
              <Sparkles />
              <span>Extended Thinking</span>
            </Button>
            <Tooltip label="Attach a text file · stays on this device">
              <Button
                className="icon"
                aria-label="Attach context"
                onClick={() => fileInput.current?.click()}
              >
                <Paperclip />
              </Button>
            </Tooltip>
            <Input
              ref={fileInput}
              className="sr-only"
              tabIndex={-1}
              type="file"
              aria-label="Context file"
              accept=".txt,.md,.json,.csv,.ts,.tsx,.js,.py"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                if (file.size > 10000) {
                  toast.error('Choose a text file smaller than 10 KB.');
                  return;
                }
                try {
                  setContext({ name: file.name, text: await file.text() });
                } catch {
                  toast.error('Could not read this file. Try a plain text file.');
                }
              }}
            />
          </div>
          <div className="composer-send">
            <span
              className="token-counter"
              aria-label={`Approximately ${tokenEstimate} prompt tokens`}
            >
              ~{tokenEstimate.toLocaleString()} <span>tokens</span>
            </span>
            {streaming ? (
              <Button className="send-button" aria-label="Stop response" onClick={onStop}>
                <Square />
              </Button>
            ) : (
              <Button
                type="submit"
                className="send-button"
                aria-label="Send message"
                disabled={!draft.trim() && !context}
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
      </form>
      <div className="capability-grid grid grid-cols-1 sm:grid-cols-2" aria-label="Kavora capabilities">
        {[
          {
            title: 'Live Intelligence & Research',
            description: 'Synthesize distributed consensus protocols with live Wikipedia & citation grounding',
            badge: 'Web + RAG',
            prompt: 'Synthesize distributed consensus protocols with live Wikipedia research and citation grounding.',
            icon: Globe,
          },
          {
            title: 'Code Security & Complexity Audit',
            description: 'Audit a TypeScript & SQL payment service for injection risks and cyclomatic complexity',
            badge: 'AST Analyzer',
            prompt: 'Audit a TypeScript and SQL payment service for injection risks and cyclomatic complexity.',
            icon: FileCode2,
          },
          {
            title: 'Exact Math & SLO Modeling',
            description: "Calculate Little's Law concurrency and p95/p99 latency budgets for 12,000 req/s",
            badge: 'Math Solver',
            prompt: "Calculate Little's Law concurrency and p95/p99 latency budgets for 12,000 requests per second.",
            icon: Zap,
          },
          {
            title: 'System Architecture & Artifacts',
            description: 'Design a multi-region event-driven microservices blueprint with TypeScript schemas',
            badge: 'Artifact Studio',
            prompt: 'Design a multi-region event-driven microservices blueprint with TypeScript schemas.',
            icon: Sparkles,
          },
        ].map(({ title, description, badge, prompt, icon: Icon }) => (
          <button
            key={title}
            type="button"
            aria-label={title}
            className="group flex min-h-28 flex-col items-start rounded-xl border border-border bg-surface p-4 text-left transition-colors hover:border-accent hover:bg-elevated"
            disabled={streaming}
            onClick={() => onSend(prompt, extended)}
          >
            <span className="mb-3 flex w-full items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium text-text">
                <Icon aria-hidden="true" className="size-4 text-accent" /> {title}
              </span>
              <span className="shrink-0 rounded-full bg-elevated px-2 py-1 text-xs text-text-muted">{badge}</span>
            </span>
            <span className="text-xs leading-relaxed text-text-muted">{description}</span>
          </button>
        ))}
      </div>
      <nav aria-label="Direct Studio launches" className="studio-launches flex flex-wrap items-center justify-center gap-2">
        {[
          { label: 'Open Model Arena →', href: '/compare' },
          { label: 'Knowledge Vault RAG →', href: '/memory' },
          { label: 'DAG Workflows →', href: '/workflows' },
          { label: 'Connect API Keys →', href: '/providers' },
        ].map((studio) => (
          <Link
            key={studio.href}
            href={studio.href}
            className="rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-text-muted no-underline transition-colors hover:bg-elevated hover:text-text"
          >
            {studio.label}
          </Link>
        ))}
      </nav>
      <style jsx global>{`
        .welcome { position: relative; }
        .welcome-mark, .welcome > .eyebrow { display: none !important; }
        .welcome > .starter-prompts { max-height: 0; overflow: hidden; opacity: 0; margin: 0; }
        .welcome h2 { padding-top: var(--s7); }
        .welcome .command-eyebrow {
          position: absolute;
          top: var(--s5);
          left: 50%;
          transform: translateX(-50%);
          white-space: nowrap;
        }
        .welcome .capability-grid {
          display: grid;
          gap: var(--s3);
          margin-top: var(--s4);
        }
        .welcome .studio-launches { margin-top: var(--s3); }
        .dock-anchor .capability-grid, .dock-anchor .studio-launches { display: none; }
      `}</style>
      <p className="composer-caption">
        Responses stream from Kavora when connected · Conversations stay on this device.
      </p>
    </div>
  );
}
