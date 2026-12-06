'use client';

import { useSyncExternalStore } from 'react';
import {
  getSessionSnapshot,
  parseSessionSnapshot,
  subscribeToSession,
  type SessionSnapshot,
} from './supabase-session';

/**
 * Reactive view of the stored Supabase Auth session.
 *
 * Reads only `localStorage` — it never verifies anything. The server verifies
 * every Bearer token independently, so this is UI state (show the account
 * banner, prompt re-authentication), never an authorization decision.
 */
export function useSessionSnapshot(): SessionSnapshot {
  const snapshot = useSyncExternalStore(subscribeToSession, getSessionSnapshot, () => 'none\u0000');
  return parseSessionSnapshot(snapshot);
}
