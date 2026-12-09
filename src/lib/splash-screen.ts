export const SPLASH_SESSION_STORAGE_KEY = 'kavora:splash-screen:shown';

/**
 * Runs before the body is painted on a repeat visit so the server-rendered
 * splash does not briefly cover the page before the client effect can remove it.
 */
export const SPLASH_SESSION_CHECK_SCRIPT = `try {
  if (window.sessionStorage.getItem(${JSON.stringify(SPLASH_SESSION_STORAGE_KEY)}) === 'true') {
    document.documentElement.setAttribute('data-kavora-splash-seen', 'true');
  }
} catch {}`;
