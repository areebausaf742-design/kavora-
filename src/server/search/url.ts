/** Maximum accepted URL length for a web source. */
export const MAX_SOURCE_URL_LENGTH = 2048;

/** Query parameters that only carry tracking state and never change the page. */
const TRACKING_PARAM =
  /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|twclid|igshid|yclid|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|oly_anon_id|oly_enc_id|vero_id|ref|ref_src|spm)$/i;

/**
 * Normalize an untrusted provider URL. Only absolute http(s) URLs without
 * embedded credentials are accepted; anything else returns `null`.
 */
export function normalizeSourceUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SOURCE_URL_LENGTH) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  if (!url.hostname || url.hostname.length > 253) return null;
  url.hash = '';
  return url.toString();
}

/** Hostname for display: lowercase, without a leading `www.`. */
export function domainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Key used to collapse equivalent URLs: scheme-insensitive, case-insensitive
 * host, `www.` removed, default ports stripped, trailing slashes removed,
 * tracking parameters dropped, and remaining query parameters sorted.
 */
export function canonicalUrlKey(url: string): string {
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const isDefaultPort =
      (parsed.protocol === 'https:' && parsed.port === '443') ||
      (parsed.protocol === 'http:' && parsed.port === '80');
    const port = parsed.port && !isDefaultPort ? `:${parsed.port}` : '';
    const path = parsed.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
    const params = [...parsed.searchParams.entries()]
      .filter(([name]) => !TRACKING_PARAM.test(name))
      .sort(([a, aValue], [b, bValue]) =>
        a === b ? aValue.localeCompare(bValue) : a.localeCompare(b),
      );
    const query = new URLSearchParams(params).toString();
    return `${host}${port}${path}${query ? `?${query}` : ''}`;
  } catch {
    return url.trim().toLowerCase();
  }
}
