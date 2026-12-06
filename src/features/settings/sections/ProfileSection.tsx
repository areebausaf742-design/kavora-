'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { signInWithPassword, signOut, updateDisplayName, useSettings } from '../use-settings';

export function ProfileSection() {
  const { user, refreshUser } = useSettings();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const saveDisplayName = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await updateDisplayName(trimmed);
      refreshUser();
      setDisplayName('');
      toast.success('Display name saved');
    } catch {
      toast.error('Could not save your display name.');
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password || busy) return;
    setBusy(true);
    try {
      await signInWithPassword(email.trim(), password);
      refreshUser();
      setEmail('');
      setPassword('');
      setDisplayName('');
      toast.success('Signed in');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await signOut();
      refreshUser();
      setDisplayName('');
      setEmail('');
      setPassword('');
      toast.success('Signed out');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not sign out.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Profile" backHref="/settings" />
      <div className="kv-settings-cards" aria-busy={busy}>
        {user ? (
          <div key="authenticated-profile" className="kv-settings-cards">
            <SettingsCard label="Account">
              <SettingsRow label="Status" value="Signed in" />
              <SettingsRow label="Account" value={user.email ?? user.displayName ?? '—'} />
              <SettingsRow
                label={busy ? 'Signing out…' : 'Sign out'}
                icon={LogOut}
                onClick={() => void handleSignOut()}
              />
            </SettingsCard>
            <form className="kv-settings-field" onSubmit={(event) => void saveDisplayName(event)}>
              <label className="kv-settings-field-label" htmlFor="display-name">
                Display name
              </label>
              <input
                id="display-name"
                className="kv-settings-input"
                type="text"
                autoComplete="name"
                maxLength={80}
                value={displayName}
                placeholder={user.displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <button
                type="submit"
                className="kv-settings-submit"
                disabled={busy || !displayName.trim()}
              >
                Save display name
              </button>
            </form>
          </div>
        ) : (
          <div key="guest-profile" className="kv-settings-cards">
            <SettingsCard label="Account">
              <SettingsRow label="Status" value="Guest (this device only)" />
            </SettingsCard>
            <form className="kv-settings-field" onSubmit={(event) => void signIn(event)}>
              <p className="kv-settings-copy">
                Sign in to sync your settings across devices. Without an account, settings are
                stored on this device only.
              </p>
              <label className="kv-settings-field-label" htmlFor="sign-in-email">
                Email
              </label>
              <input
                id="sign-in-email"
                className="kv-settings-input"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <label className="kv-settings-field-label" htmlFor="sign-in-password">
                Password
              </label>
              <input
                id="sign-in-password"
                className="kv-settings-input"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button type="submit" className="kv-settings-submit" disabled={busy}>
                {busy ? 'Signing in…' : 'Sign in'}
              </button>
              <p className="kv-settings-copy">
                No account yet? <Link href="/sign-in?next=%2Fsettings%2Fprofile">Create one</Link>{' '}
                to sync settings and connect plugins.
              </p>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
