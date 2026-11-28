'use client';

import Link from 'next/link';
import { Activity, ArrowUpRight, KeyRound, Layers3, Plug, ShieldCheck } from 'lucide-react';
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
  'rounded-lg border border-border bg-elevated px-3 py-2 text-sm text-text hover:bg-surface disabled:opacity-50';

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
  const model = modelFor(state, provider, tier);
  const active = state.activeProvider === provider;
  const status = result?.valid
    ? result.mode === 'server-env'
      ? 'Server Env'
      : 'Connected · Live'
    : 'Not Configured';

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
      className="flex flex-col gap-5 rounded-2xl border border-border bg-surface p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="rounded-xl border border-border bg-elevated p-2">
            <Plug size={18} aria-hidden />
          </span>
          <h2 className="text-lg font-semibold">{name}</h2>
        </div>
        <span className="rounded-full border border-border bg-elevated px-3 py-1 text-xs text-text-muted">
          {status}
        </span>
      </div>
      <label className="grid gap-2 text-sm">
        <span className="flex items-center gap-2">
          <KeyRound size={14} aria-hidden /> {name} API key
        </span>
        <Input
          className={`${control} w-full`}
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
      <div className="grid gap-2">
        <div className="flex items-center gap-2 text-sm">
          <Layers3 size={14} aria-hidden /> Model mapping
        </div>
        <div role="group" aria-label={`${name} tiers`} className="flex flex-wrap gap-2">
          {tierIds.map((id) => (
            <Button
              key={id}
              disabled={pending}
              className={`${control} aria-pressed:font-semibold`}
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
          className="flex flex-wrap gap-2"
        >
          {models.map((id) => (
            <Button
              key={id}
              disabled={pending}
              className={`rounded-full border border-border px-3 py-1 text-xs ${model === id ? 'bg-elevated font-semibold text-text' : 'text-text-muted hover:bg-elevated'}`}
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
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button className={control} disabled={pending} onClick={verify}>
          {pending ? 'Verifying…' : 'Verify Connection'}
        </Button>
        <Button
          className={control}
          aria-pressed={active}
          onClick={() => save({ ...state, activeProvider: active ? null : provider })}
        >
          {active ? 'Active Brain' : 'Set as Active Brain'}
        </Button>
      </div>
      {result && (
        <p role="status" className="text-sm text-text-muted">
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
    queueMicrotask(() => {
      if (!mounted) return;
      try {
        setState(readProviderState(localStorage));
        setReady(true);
      } catch {
        setError('Browser storage is unavailable.');
      }
    });
    return () => {
      mounted = false;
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
    <div className="min-h-screen bg-bg text-text">
      <header className="border-b border-border bg-surface">
        <nav
          aria-label="Kavora navigation"
          className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-3 px-6 py-4 text-sm"
        >
          <Link
            href="/providers"
            aria-current="page"
            className="flex items-center gap-2 font-semibold"
          >
            <Activity size={18} aria-hidden /> Provider Hub
          </Link>
          {navigation.map(([label, href]) => (
            <Link key={href} href={href} className="text-text-muted hover:text-text">
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto flex max-w-7xl flex-col gap-8 px-6 py-10">
        <section className="rounded-2xl border border-border bg-surface p-8">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-border bg-elevated px-3 py-1 text-xs text-text-muted">
            <Activity size={14} aria-hidden /> LIVE AI · CONNECTOR STUDIO
          </div>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-5xl">Bring your own key</h1>
          <p className="mt-3 max-w-2xl text-text-muted">
            Connect a provider, map models to the Kavora tiers, and choose your active brain. Keys
            are masked on screen, stored unencrypted in this browser, and sent directly to the
            selected provider for verification.
          </p>
        </section>
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-elevated p-6">
          <div className="max-w-2xl">
            <h2 className="flex items-center gap-2 font-semibold">
              <ShieldCheck size={18} aria-hidden /> Clean Workspace Mode
            </h2>
            <p id="clean-help" className="mt-2 text-sm text-text-muted">
              Remove saved demo threads without deleting your own. This saves your Real AI Only
              preference; Workspace chat does not yet use provider settings.
            </p>
          </div>
          <Button
            role="switch"
            className={control}
            disabled={!ready}
            aria-checked={state.cleanMode}
            aria-describedby="clean-help"
            onClick={() => update(() => setCleanMode(localStorage, state, !state.cleanMode))}
          >
            Disable Demo Threads / Real AI Only Mode{' '}
            <span aria-hidden>· {state.cleanMode ? 'On' : 'Off'}</span>
          </Button>
        </section>
        {error && (
          <p role="alert" className="text-sm text-text">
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
          className="flex w-fit items-center gap-2 text-sm text-text-muted hover:text-text"
        >
          Back to Workspace <ArrowUpRight size={14} aria-hidden />
        </Link>
      </main>
    </div>
  );
}
