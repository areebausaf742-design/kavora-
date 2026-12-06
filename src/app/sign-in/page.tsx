import type { Metadata } from 'next';
import '@/styles/auth.css';
import { AuthForm } from '@/components/auth/AuthForm';

export const metadata: Metadata = {
  title: 'Sign in',
  description: 'Sign in to a verified Kavora account to manage plugin connections.',
  robots: { index: false, follow: false },
};

/**
 * Account entry point for verified-account features (plugin connections).
 *
 * Server-rendered shell only: the session lives in the browser
 * (`localStorage`, shared with settings sync), so the form itself is a
 * client component. `next` is validated client-side by
 * `isSafeReturnPath` before any redirect, mirroring the server's
 * `validateReturnToPath` rules for OAuth return targets.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const target = Array.isArray(next) ? next[0] : next;
  return <AuthForm {...(target ? { next: target } : {})} />;
}
