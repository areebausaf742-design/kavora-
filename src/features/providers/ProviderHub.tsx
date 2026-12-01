'use client';

import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Input } from '@/components/ui';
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

const navigation = [
  ['Workspace', '/'],
  ['Arena', '/compare'],
  ['Prompts', '/prompts'],
  ['Memory', '/memory'],
  ['Workflows', '/workflows'],
  ['Analytics', '/analytics'],
  ['Artifacts', '/artifacts'],
];

const control =
  'rounded-[var(--radius-sm)]! border! border-border/60! bg-elevated! px-3! py-1.5! text-xs! font-medium! text-foreground! transition-colors! hover:bg-background! disabled:opacity-50!';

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
  const { name, models } = providers[provider];
  const apiKey = state.keys[provider] ?? '';
  const rememberKey = state.rememberKeys?.[provider] === true;
  const model = modelFor(state, provider, tier);
  const active = state.activeProvider === provider;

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

  return (
    <article
      aria-label={name}
      className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-border/60 bg-surface p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-foreground">{name}</h2>
        {result?.valid && (
          <span className="text-xs font-medium text-success">
            {result.mode === 'server-env' ? 'Server Env' : 'Connected · Live'}
          </span>
        )}
      </div>
      <label className="grid gap-1.5 text-sm">
        <span className="text-xs font-medium text-muted-foreground">{name} API key</span>
        <Input
          className="w-full! rounded-[var(--radius-sm)]! border! border-border/60! bg-background! px-3! py-2! text-sm! text-foreground! placeholder:text-muted-foreground! disabled:opacity-50!"
          value={apiKey}
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          disabled={pending}
          placeholder="Leave blank to check server configuration"
          onChange={(event) => {
            setResult(undefined);
            save({ ...state, keys: { ...state.keys, [provider]: event.target.value } });
          }}
        />
      </label>
      <div className="grid gap-1.5 text-xs text-muted-foreground">
        <label className="flex w-fit items-center gap-2">
          <input
            type="checkbox"
            checked={rememberKey}
            disabled={pending}
            aria-describedby={`${provider}-remember-key-warning`}
            onChange={(event) =>
              save({
                ...state,
                rememberKeys: { ...state.rememberKeys, [provider]: event.target.checked },
              })
            }
          />
          Remember key on this device
        </label>
        <p id={`${provider}-remember-key-warning`}>
          Stored in your browser unencrypted. Anyone with access to this browser profile can read
          it.
        </p>
        <Button
          type="button"
          className={`${control} w-fit`}
          disabled={pending || (!apiKey && !rememberKey)}
          onClick={() => {
            setResult(undefined);
            const keys = { ...state.keys };
            const rememberKeys = { ...state.rememberKeys };
            delete keys[provider];
            delete rememberKeys[provider];
            save({ ...state, keys, rememberKeys });
          }}
        >
          Delete saved key
        </Button>
      </div>
      <div className="grid gap-2">
        <span className="text-xs font-medium text-muted-foreground">Model mapping</span>
        <div role="group" aria-label={`${name} tiers`} className="flex flex-wrap gap-1.5">
          {tierIds.map((id) => (
            <Button
              key={id}
              disabled={pending}
              className={`rounded-[var(--radius-sm)]! border! px-2.5! py-1! text-xs! transition-colors! ${
                tier === id
                  ? 'border-border/60! bg-elevated! font-medium! text-foreground!'
                  : 'border-transparent! bg-transparent! text-muted-foreground! hover:bg-elevated/60! hover:text-foreground!'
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
          className="flex flex-wrap gap-1.5"
        >
          {models.map((id) => (
            <Button
              key={id}
              disabled={pending}
              className={`rounded-[var(--radius-sm)]! border! px-2.5! py-1! font-mono! text-xs! transition-colors! ${
                model === id
                  ? 'border-border/60! bg-elevated! font-medium! text-foreground!'
                  : 'border-border/40! bg-transparent! text-muted-foreground! hover:bg-elevated/60! hover:text-foreground!'
              }`}
              aria-pressed={model === id}
              onClick={() => {
                setResult(undefined);
                save({
                  ...state,
                  models: {
                    ...state.models,
                    [provider]: { ...state.models[provider], [tier]: id },
                  },
                });
              }}
            >
              {id}
            </Button>
          ))}
        </div>
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        <Button className={control} disabled={pending} onClick={verify}>
          {pending ? 'Verifying…' : 'Verify Connection'}
        </Button>
        <Button
          className={
            active
              ? 'rounded-[var(--radius-sm)]! border! border-transparent! bg-primary! px-3! py-1.5! text-xs! font-medium! text-primary-foreground! transition-colors! hover:bg-primary-hover!'
              : control
          }
          aria-pressed={active}
          onClick={() => save({ ...state, activeProvider: active ? null : provider })}
        >
          {active ? 'Active Brain' : 'Set as Active Brain'}
        </Button>
      </div>
      {result && (
        <p role="status" className="text-xs text-muted-foreground">
          {result.message}
          {result.valid && result.mode === 'live-cloud' ? ` · ${result.latencyMs} ms` : ''}
        </p>
      )}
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
        setError(
          cause instanceof Error && cause.message.includes('no longer supported')
            ? 'A saved provider model is no longer supported. Choose a valid model in Provider Hub.'
            : 'Browser storage is unavailable.',
        );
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
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border/60 bg-background">
        <nav
          aria-label="Kavora navigation"
          className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-2 px-6 py-3.5 text-sm"
        >
          <Link href="/providers" aria-current="page" className="font-semibold text-foreground">
            Provider Hub
          </Link>
          {navigation.map(([label, href]) => (
            <Link key={href} href={href} className="text-muted-foreground hover:text-foreground">
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto flex max-w-7xl flex-col gap-6 px-6 py-8">
        <section className="border-b border-border/60 pb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Bring your own key
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Connect a provider, map models to Kavora tiers, and choose your active brain. Keys are
            kept for this browser tab’s session unless you choose to remember them.
          </p>
        </section>
        <section className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-6">
          <div>
            <h2 className="text-sm font-medium text-foreground">Clean Workspace Mode</h2>
            <p id="clean-help" className="mt-0.5 text-xs text-muted-foreground">
              Hide saved demo threads without deleting your own conversations.
            </p>
          </div>
          <Button
            role="switch"
            className={`rounded-[var(--radius-sm)]! border! px-3! py-1.5! text-xs! font-medium! transition-colors! ${
              state.cleanMode
                ? 'border-transparent! bg-primary! text-primary-foreground!'
                : 'border-border/60! bg-surface! text-foreground! hover:bg-elevated!'
            }`}
            disabled={!ready}
            aria-checked={state.cleanMode}
            aria-describedby="clean-help"
            onClick={() => update(() => setCleanMode(localStorage, state, !state.cleanMode))}
          >
            Real AI Only Mode · {state.cleanMode ? 'On' : 'Off'}
          </Button>
        </section>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <section
          aria-label="Available providers"
          className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
        >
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
          className="flex w-fit items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
        >
          Back to Workspace <ArrowUpRight size={14} aria-hidden />
        </Link>
      </main>
    </div>
  );
}
