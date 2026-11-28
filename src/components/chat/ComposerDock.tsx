'use client';
import { useRef, useState } from 'react';
import { ArrowUp, Check, ChevronDown, Paperclip, Sparkles, Square, X } from 'lucide-react';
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
      <p className="composer-caption">
        Responses stream from Kavora when connected · Conversations stay on this device.
      </p>
    </div>
  );
}
