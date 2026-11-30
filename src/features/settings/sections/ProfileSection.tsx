'use client';

import { useState, type FormEvent } from 'react';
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
    if (!displayName.trim()) return;
    setBusy(true);
    try {
      await updateDisplayName(displayName);
      refreshUser();
      toast.success('Display name saved');
    } catch {
      toast.error('Could not save your display name.');
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;
    setBusy(true);
    try {
      await signInWithPassword(email, password);
      refreshUser();
      setPassword('');
      toast.success('Signed in');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    refreshUser();
    toast.success('Signed out');
  };

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Profile" backHref="/settings" />
      <div className="kv-settings-cards">
        {user ? (
          <>
            <SettingsCard label="Account">
              <SettingsRow label="Email" value={user.email ?? '—'} />
              <SettingsRow label="Sign out" icon={LogOut} onClick={() => void handleSignOut()} />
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
          </>
        ) : (
          <form className="kv-settings-field" onSubmit={(event) => void signIn(event)}>
            <p className="kv-settings-copy">
              Sign in to sync your settings across devices. Without an account, settings are stored
              on this device only.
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
          </form>
        )}
      </div>
    </div>
  );
}
