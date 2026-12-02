'use client';

import Link from 'next/link';
import { ArrowUpRight, Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  isApiKey,
  providers,
  verifyConnection,
  type Provider,
  type Verification,
} from '@/lib/ai/provider-client';
import {
  defaultState,
  PROVIDER_STORAGE_KEY,
  modelFor,
  providerIds,
  readProviderState,
  saveProviderState,
  setCleanMode,
  tierIds,
  tiers,
  type ProviderState,
  type Tier,
} from './provider-store';

// Real application routes only — retired destinations are never linked.
const navigation = [
  ['Workspace', '/'],
  ['Providers', '/providers'],
  ['Memory', '/memory'],
  ['Artifacts', '/artifacts'],
  ['Settings', '/settings'],
] as const;

const SEGMENT_BASE =
  'kv-segment rounded-[var(--radius-sm)] font-medium whitespace-nowrap';

function ProviderCard({
  provider,
  state,
  save,
}: {
  provider: Provider;
  state: ProviderState;
  save: (next: ProviderState) => void;
}) {
  const [tier, setTier] = useState<Tier>('kavora');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Verification>();
  const [saved, setSaved] = useState(false);
  const { name, models } = providers[provider];
  // Some providers advertise the same model id for more than one tier (Gemini
  // maps both its Kavora and Kavora Pro lanes to `gemini-3.8-flash`). The raw
  // list would render two identical buttons under duplicate React keys, so the
  // picker shows each distinct id exactly once; tier defaults still resolve
  // through `modelFor`, which keeps its index-based mapping.
  const distinctModels = Array.from(new Set<string>(models));
  const apiKey = state.keys[provider] ?? '';
  const rememberKey = state.rememberKeys?.[provider] === true;
  const model = modelFor(state, provider, tier);
  const active = state.activeProvider === provider;

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2400);
    return () => window.clearTimeout(timer);
  }, [saved]);

  function persist(next: ProviderState) {
    setResult(undefined);
    setSaved(true);
    save(next);
  }

  async function verify() {
    setPending(true);
    const key = apiKey.trim();
    try {
      if (key && !isApiKey(key)) throw new Error('invalid');
      if (key) {
        setResult(await verifyConnection({ provider, model, apiKey: key }));
      } else {
        const response = await fetch('/api/providers/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider, model }),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error('verification');
        setResult(await response.json());
      }
    } catch {
      setResult({
        valid: false,
        mode: 'local-fallback',
        provider,
        latencyMs: 0,
        message:
          key && !isApiKey(key)
            ? 'Enter a valid API key without internal spaces.'
            : 'Verification failed. Try again.',
      });
    } finally {
      setPending(false);
    }
  }

  const feedback = result?.message ?? (saved ? 'Changes saved to this browser.' : '');

  return (
    <article aria-label={name} className="kv-feature-card kv-provider-card">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="truncate text-sm font-semibold text-foreground">{name}</h2>
          <p className="kv-feature-meta">
            {active ? 'Active brain for this workspace' : 'Configured but not active'}
          </p>
        </div>
        {result?.valid ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-success">
            <Check aria-hidden="true" className="size-3.5" />
            {result.mode === 'server-env' ? 'Server Env' : 'Connected · Live'}
          </span>
        ) : null}
      </header>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${provider}-api-key`} className="kv-feature-overline">
          {name} API key
        </label>
        <Input
          id={`${provider}-api-key`}
          className="h-10 rounded-[var(--radius-sm)] border-[var(--border)] bg-[var(--bg)] px-3 text-sm text-foreground placeholder:text-muted-foreground"
          value={apiKey}
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          disabled={pending}
          placeholder="Leave blank to check server configuration"
          onChange={(event) =>
            persist({ ...state, keys: { ...state.keys, [provider]: event.target.value } })
          }
        />
        <p className="kv-feature-meta">
          Sent only to {name} from this browser. Never stored on Kavora servers.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label className="flex min-h-10 items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-[var(--accent)]"
            checked={rememberKey}
            disabled={pending}
            aria-describedby={`${provider}-remember-key-warning`}
            onChange={(event) =>
              persist({
                ...state,
                rememberKeys: { ...state.rememberKeys, [provider]: event.target.checked },
              })
            }
          />
          Remember key on this device
        </label>
        <p id={`${provider}-remember-key-warning`} className="kv-feature-meta">
          Stored in your browser unencrypted. Anyone with access to this browser profile can read
          it.
        </p>
        <Button
          type="button"
          variant="ghost"
          className="h-10 w-fit px-3 text-sm"
          disabled={pending || (!apiKey && !rememberKey)}
          onClick={() => {
            const keys = { ...state.keys };
            const rememberKeys = { ...state.rememberKeys };
            delete keys[provider];
            delete rememberKeys[provider];
            persist({ ...state, keys, rememberKeys });
          }}
        >
          Delete saved key
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <span className="kv-feature-overline">Model mapping</span>
        <div role="group" aria-label={`${name} tiers`} className="kv-segmented w-fit">
          {tierIds.map((id) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              disabled={pending}
              className={`${SEGMENT_BASE} ${
                tier === id ? 'bg-[var(--elevated)] text-foreground' : 'text-muted-foreground'
              }`}
              aria-pressed={tier === id}
              onClick={() => {
                setTier(id);
                setResult(undefined);
              }}
            >
              {tiers[id]}
            </Button>
          ))}
        </div>
        <div
          role="group"
          aria-label={`${name} models for ${tiers[tier]}`}
          className="kv-provider-models"
        >
          {distinctModels.map((id) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              disabled={pending}
              className={`${SEGMENT_BASE} font-mono ${
                model === id ? 'bg-[var(--elevated)] text-foreground' : 'text-muted-foreground'
              }`}
              aria-pressed={model === id}
              onClick={() =>
                persist({
                  ...state,
                  models: {
                    ...state.models,
                    [provider]: { ...state.models[provider], [tier]: id },
                  },
                })
              }
            >
              {id}
            </Button>
          ))}
        </div>
      </div>

      <footer className="mt-auto flex flex-wrap items-center gap-2 border-t border-[var(--hairline)] pt-4">
        <Button type="button" variant="outline" className="h-10" disabled={pending} onClick={verify}>
          {pending ? 'Verifying…' : 'Verify Connection'}
        </Button>
        <Button
          type="button"
          variant={active ? 'primary' : 'outline'}
          className="h-10"
          aria-pressed={active}
          onClick={() => persist({ ...state, activeProvider: active ? null : provider })}
        >
          {active ? 'Active Brain' : 'Set as Active Brain'}
        </Button>
      </footer>

      <p role="status" aria-live="polite" className="kv-feature-meta min-h-5">
        {feedback}
        {result?.valid && result.mode === 'live-cloud' ? ` · ${result.latencyMs} ms` : ''}
      </p>
    </article>
  );
}

export function ProviderHub() {
  const [state, setState] = useState(defaultState);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    const hydrate = () => {
      if (!mounted) return;
      try {
        setState(readProviderState(localStorage));
        setReady(true);
      } catch (cause) {
        // A saved model that no longer exists (or unreadable storage) must not
        // dead-end the page: the banner below tells the user to choose a valid
        // model, so the provider cards have to render for that to be possible.
        // Fall back to defaults; the next successful save overwrites the bad
        // entry, and `update()` clears the error.
        setState(defaultState);
        setError(
          cause instanceof Error && cause.message.includes('no longer supported')
            ? 'A saved provider model is no longer supported. Choose a valid model in Provider Hub.'
            : 'Browser storage is unavailable.',
        );
        setReady(true);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === PROVIDER_STORAGE_KEY || event.key === null) hydrate();
    };
    queueMicrotask(hydrate);
    window.addEventListener('storage', onStorage);
    return () => {
      mounted = false;
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  function update(next: () => ProviderState) {
    try {
      setState(next());
      setError('');
    } catch {
      setError(
        'Could not save settings. Check that browser storage is available and workspace data is readable.',
      );
    }
  }

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <main className="kv-feature-page">
        <nav aria-label="Kavora navigation" className="kv-feature-nav">
          {navigation.map(([label, href]) => (
            <Link
              key={href}
              href={href}
              aria-current={href === '/providers' ? 'page' : undefined}
            >
              {label}
            </Link>
          ))}
        </nav>

        <header className="kv-feature-header">
          <div className="min-w-0">
            <h1 className="kv-feature-title">Bring your own key</h1>
            <p className="kv-feature-description">
              Connect a provider, map models to Kavora tiers, and choose your active brain. Keys are
              kept for this browser tab’s session unless you choose to remember them.
            </p>
          </div>
          <p className="kv-feature-meta shrink-0 tabular-nums">
            {providerIds.length} providers · {state.activeProvider ? '1 active' : 'none active'}
          </p>
        </header>

        {error ? (
          <p role="alert" className="mb-6 text-sm text-danger">
            {error}
          </p>
        ) : null}

        <section
          aria-label="Clean Workspace Mode"
          className="kv-feature-card mb-6 flex flex-wrap items-center justify-between gap-4 p-5"
        >
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">Clean Workspace Mode</h2>
            <p id="clean-help" className="kv-feature-meta mt-1">
              Hide saved demo threads without deleting your own conversations.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-10 shrink-0"
            disabled={!ready}
            role="switch"
            aria-checked={state.cleanMode}
            aria-describedby="clean-help"
            onClick={() => update(() => setCleanMode(localStorage, state, !state.cleanMode))}
          >
            Real AI Only Mode · {state.cleanMode ? 'On' : 'Off'}
          </Button>
        </section>

        <section aria-label="Available providers" className="kv-provider-grid">
          {ready &&
            providerIds.map((provider) => (
              <ProviderCard
                key={provider}
                provider={provider}
                state={state}
                save={(next) =>
                  update(() => {
                    saveProviderState(localStorage, next);
                    return next;
                  })
                }
              />
            ))}
        </section>

        <Link
          href="/"
          className="mt-10 inline-flex min-h-10 items-center gap-1.5 text-sm text-muted-foreground transition hover:text-foreground"
        >
          Back to Workspace <ArrowUpRight size={14} aria-hidden />
        </Link>
      </main>
    </div>
  );
}
