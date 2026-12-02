'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Brain, MessageSquareText } from 'lucide-react';
import { toast } from 'sonner';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { BottomSheet, SheetOption } from '../BottomSheet';
import { readSupabaseSession, useSettings } from '../use-settings';
import {
  RESPONSE_STYLE_OPTIONS,
  SETTINGS_MAX_SYSTEM_INSTRUCTIONS,
  responseStyleLabel,
  type ResponseStyle,
} from '../settings-schema';

type SaveStatus = 'idle' | 'saving' | 'saved-account' | 'saved-local';

const DEBOUNCE_SAVE_MS = 500;
const emptySubscribe = () => () => {};

export function PersonalizeSection() {
  const { data, user, ready, update } = useSettings();
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [styleSheetOpen, setStyleSheetOpen] = useState(false);
  const [draftOverride, setDraftOverride] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [persisting, setPersisting] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, []);

  const displayedInstructions = mounted
    ? (draftOverride ?? data.chat.systemInstructions)
    : '';

  const persistInstructions = useCallback(
    async (value: string) => {
      const seq = ++saveSeqRef.current;
      setSaveStatus('saving');
      setPersisting(true);
      update({ chat: { systemInstructions: value } });

      const session = readSupabaseSession();
      if (!session) {
        if (!mountedRef.current || seq !== saveSeqRef.current) return;
        setDraftOverride(null);
        setDirty(false);
        setPersisting(false);
        setSaveStatus('saved-local');
        return;
      }

      try {
        const response = await fetch('/api/settings', {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ chat: { systemInstructions: value } }),
        });
        if (!mountedRef.current || seq !== saveSeqRef.current) return;
        setDraftOverride(null);
        setDirty(false);
        setPersisting(false);
        if (response.ok) {
          setSaveStatus('saved-account');
        } else {
          setSaveStatus('saved-local');
          toast.error('Could not sync custom instructions to your account. Saved locally.');
        }
      } catch {
        if (!mountedRef.current || seq !== saveSeqRef.current) return;
        setDraftOverride(null);
        setDirty(false);
        setPersisting(false);
        setSaveStatus('saved-local');
        toast.error('Offline — custom instructions saved locally.');
      }
    },
    [update],
  );

  const handleInstructionsChange = (nextValue: string) => {
    setDraftOverride(nextValue);
    setDirty(true);
    setSaveStatus('saving');

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void persistInstructions(nextValue);
    }, DEBOUNCE_SAVE_MS);
  };

  const handleExplicitSave = () => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void persistInstructions(displayedInstructions);
  };

  const pickResponseStyle = (style: ResponseStyle) => {
    update({ chat: { responseStyle: style } });
    setStyleSheetOpen(false);
  };

  const resolvedStatus: SaveStatus =
    saveStatus !== 'idle'
      ? saveStatus
      : ready
        ? user
          ? 'saved-account'
          : 'saved-local'
        : 'idle';

  const statusLabel = !mounted
    ? null
    : resolvedStatus === 'saving'
      ? 'Saving...'
      : resolvedStatus === 'saved-account'
        ? 'Saved to account'
        : resolvedStatus === 'saved-local'
          ? 'Saved locally'
          : null;

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Personalize Kavora" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Response">
          <SettingsRow
            label="Response style"
            value={mounted ? responseStyleLabel(data.chat.responseStyle) : 'Balanced'}
            icon={MessageSquareText}
            onClick={() => setStyleSheetOpen(true)}
          />
          <SettingsRow label="Memory" icon={Brain} href="/memory" />
        </SettingsCard>

        <div className="kv-settings-field">
          <div className="flex items-center justify-between gap-2">
            <label className="kv-settings-field-label" htmlFor="system-instructions">
              Custom instructions
            </label>
            {statusLabel ? (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex items-center rounded-full border border-[var(--kv-settings-border)] bg-[var(--kv-settings-card-bg)] px-2.5 py-0.5 text-sm text-[var(--kv-settings-muted)]"
              >
                {statusLabel}
              </span>
            ) : null}
          </div>
          <textarea
            id="system-instructions"
            className="kv-settings-textarea"
            rows={4}
            maxLength={SETTINGS_MAX_SYSTEM_INSTRUCTIONS}
            value={displayedInstructions}
            placeholder="Standing instructions for Kavora, e.g. always answer in British English."
            onChange={(event) => handleInstructionsChange(event.target.value)}
          />
          <div className="flex items-center justify-between gap-2">
            <p className="kv-settings-field-hint">
              Applied after Kavora&rsquo;s own rules. They can never override them.
            </p>
            <span className="shrink-0 text-sm tabular-nums text-[var(--kv-settings-muted)]">
              {displayedInstructions.length} / {SETTINGS_MAX_SYSTEM_INSTRUCTIONS}
            </span>
          </div>
          <button
            type="button"
            className="kv-settings-submit"
            disabled={!dirty || persisting}
            onClick={handleExplicitSave}
          >
            {persisting ? 'Saving…' : 'Save instructions'}
          </button>
        </div>
      </div>

      <BottomSheet
        open={styleSheetOpen}
        onClose={() => setStyleSheetOpen(false)}
        title="Response style"
        listRole="radiogroup"
      >
        {RESPONSE_STYLE_OPTIONS.map((option) => (
          <SheetOption
            key={option.value}
            label={option.label}
            selected={mounted && data.chat.responseStyle === option.value}
            onSelect={() => pickResponseStyle(option.value)}
          />
        ))}
      </BottomSheet>
    </div>
  );
}
