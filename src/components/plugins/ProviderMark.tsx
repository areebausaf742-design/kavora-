export type ProviderKey = 'github' | 'supabase' | 'vercel' | 'linear' | 'figma';

export function ProviderMark({ provider }: { provider: ProviderKey }) {
  if (provider === 'github') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M12 .9a11.1 11.1 0 0 0-3.51 21.63c.56.1.76-.24.76-.54v-2.1c-3.1.68-3.76-1.32-3.76-1.32-.5-1.29-1.23-1.63-1.23-1.63-1.01-.69.08-.68.08-.68 1.12.08 1.71 1.15 1.71 1.15 1 1.71 2.62 1.22 3.26.93.1-.72.39-1.22.71-1.5-2.48-.28-5.09-1.24-5.09-5.52 0-1.22.44-2.21 1.15-2.99-.12-.29-.5-1.42.11-2.95 0 0 .94-.3 3.05 1.14a10.62 10.62 0 0 1 5.55 0c2.11-1.44 3.04-1.14 3.04-1.14.61 1.53.23 2.66.12 2.95.71.78 1.14 1.77 1.14 2.99 0 4.29-2.61 5.23-5.1 5.51.4.35.76 1.02.76 2.06v3.1c0 .3.2.65.77.54A11.1 11.1 0 0 0 12 .9Z" />
      </svg>
    );
  }
  if (provider === 'vercel') {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <path d="M20 8 34 32H6L20 8Z" fill="currentColor" />
      </svg>
    );
  }
  if (provider === 'supabase') {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <path d="M22.4 5.7c.9-1.3 2.9-.7 2.9.9v9.1h7.1c1.5 0 2.2 1.7 1.3 2.8L17.6 34.3c-.9 1.2-2.9.6-2.9-.9v-9.1H7.6c-1.5 0-2.2-1.7-1.3-2.8L22.4 5.7Z" fill="currentColor" />
      </svg>
    );
  }
  if (provider === 'linear') {
    return (
      <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <circle cx="20" cy="20" r="14" fill="none" stroke="currentColor" strokeWidth="4" />
        <path d="m11 15 14 14M15 10l15 15M9 20l11 11" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <path d="M14 5h6v10h-6a5 5 0 1 1 0-10Zm6 0h6a5 5 0 1 1 0 10h-6V5Zm-6 12h6v10h-6a5 5 0 1 1 0-10Zm12 0a5 5 0 1 1 0 10h-1v-10h1Z" fill="currentColor" />
      <path d="M20 15v2" stroke="var(--surface)" strokeWidth="1" />
    </svg>
  );
}
