'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { KeyRound, LoaderCircle, X } from 'lucide-react';

/**
 * Inline access-token form for providers that do not use an OAuth redirect
 * (Supabase).
 *
 * The token lives only in component state for the duration of the request:
 * it is never written to `localStorage`, never placed in the URL, and the
 * field is cleared the moment the submission settles. Rendered in-place inside
 * the marketplace (not a portal) so it stays keyboard reachable and never
 * traps focus on a page that is not signed in.
 */
export function AccessTokenDialog({
  providerName,
  tokenLabel,
  helpUrl,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  providerName: string;
  tokenLabel: string;
  helpUrl?: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (token: string) => Promise<void> | void;
}) {
  const [token, setToken] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const inputId = useId();
  const errorId = useId();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  const submit = async () => {
    if (busy) return;
    const value = token.trim();
    if (!value) {
      setLocalError(`${tokenLabel} is required.`);
      inputRef.current?.focus();
      return;
    }
    setLocalError(null);
    try {
      await onSubmit(value);
    } finally {
      // Never keep the secret in state after the attempt settles, whether it
      // succeeded or failed.
      setToken('');
    }
  };

  const shownError = localError ?? error;

  return (
    <div className="kv-plugin-token-backdrop" role="presentation">
      <div
        className="kv-plugin-token-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <button
          type="button"
          className="kv-plugin-token-close"
          aria-label="Close"
          onClick={onCancel}
          disabled={busy}
        >
          <X aria-hidden="true" />
        </button>

        <span className="kv-plugin-token-icon" aria-hidden="true">
          <KeyRound />
        </span>
        <h2 id={titleId}>Connect {providerName}</h2>
        <p id={descriptionId} className="kv-plugin-token-description">
          {providerName} does not use an OAuth redirect. Paste a {tokenLabel} and Kavora will verify
          it once, then store it encrypted with the same protection used for GitHub.
        </p>

        <form
          className="kv-plugin-token-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label htmlFor={inputId}>{tokenLabel}</label>
          <input
            id={inputId}
            ref={inputRef}
            type="password"
            name="access-token"
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              if (localError) setLocalError(null);
            }}
            placeholder="Paste your token"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            aria-invalid={shownError ? true : undefined}
            aria-describedby={shownError ? errorId : undefined}
            disabled={busy}
          />
          {shownError && (
            <p id={errorId} className="kv-plugin-token-error" role="alert">
              {shownError}
            </p>
          )}
          <p className="kv-plugin-token-hint">
            The token is sent once over an encrypted connection and is never shown again.
            {helpUrl && (
              <>
                {' '}
                <a href={helpUrl} target="_blank" rel="noreferrer noopener">
                  Where do I find my {providerName} token?
                </a>
              </>
            )}
          </p>

          <div className="kv-plugin-token-actions">
            <button
              type="button"
              className="kv-plugin-text-action"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
            <button type="submit" className="kv-plugin-action" disabled={busy}>
              {busy ? (
                <>
                  <LoaderCircle aria-hidden="true" className="is-spinning" /> Verifying…
                </>
              ) : (
                'Save token'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
