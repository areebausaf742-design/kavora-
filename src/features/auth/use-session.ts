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

/**
 * Read the stored session status synchronously.
 *
 * Use this inside async handlers (e.g. after a request is rejected with 401):
 * reading `localStorage` at that moment is current, while a `status` captured
 * from the last render can be stale — most importantly it is `'none'` during
 * the hydration render, which would misreport a signed-in user as a guest.
 */
export function readSessionStatus(): SessionSnapshot['status'] {
  return parseSessionSnapshot(getSessionSnapshot()).status;
}
