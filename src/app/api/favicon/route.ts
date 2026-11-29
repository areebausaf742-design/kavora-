export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_DOMAIN_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Normalize a user-supplied domain into a bare hostname, or null when the
 * value is missing or not a valid hostname. Only http(s) URLs are accepted
 * as input; anything else (javascript:, data:, paths, credentials) is
 * rejected so the proxy never becomes an open redirect or tracker.
 */
export function normalizeFaviconDomain(raw: string | null): string | null {
  if (typeof raw !== 'string') return null;
  let domain = raw.trim().toLowerCase();
  if (!domain) return null;
  if (/[\s<>"'`\\]/.test(domain)) return null;
  if (domain.includes('@')) return null;
  if (/^https?:\/\//i.test(domain)) {
    domain = domain.replace(/^https?:\/\//i, '');
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(domain)) {
    return null;
  }
  domain = domain.split('/')[0] ?? '';
  domain = domain.split('?')[0] ?? '';
  domain = domain.split('#')[0] ?? '';
  domain = domain.split(':')[0] ?? '';
  domain = domain.replace(/^www\./, '');
  domain = domain.replace(/\.$/, '');
  if (!domain || domain.length > MAX_DOMAIN_LENGTH) return null;
  if (domain.startsWith('.') || domain.startsWith('-') || domain.includes('..')) {
    return null;
  }
  const labels = domain.split('.');
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!label || label.length > MAX_LABEL_LENGTH) return null;
    if (!/^[a-z0-9-]+$/.test(label)) return null;
    if (label.startsWith('-') || label.endsWith('-')) return null;
  }
  const tld = labels[labels.length - 1] ?? '';
  if (!/^[a-z]{2,}$/.test(tld) && !/^\d+$/.test(tld)) return null;
  return domain;
}

function hashDomain(domain: string): number {
  let hash = 5381;
  for (let i = 0; i < domain.length; i += 1) {
    hash = ((hash << 5) + hash + domain.charCodeAt(i)) >>> 0;
  }
  return hash;
}

const MONOGRAM_PAIRS: Array<{ bg: string; fg: string }> = [
  { bg: '#111110', fg: '#f4f3ef' },
  { bg: '#f2f0e8', fg: '#141413' },
  { bg: '#1a1a19', fg: '#f4f3ef' },
  { bg: '#e5e2d9', fg: '#141413' },
  { bg: '#2c2b29', fg: '#faf9f5' },
  { bg: '#dcdad3', fg: '#0a0a0a' },
];

/** Deterministic warm-monochrome monogram badge for a validated domain. */
export function buildFaviconSvg(domain: string): string {
  const letter = (domain[0] ?? '?').toUpperCase();
  const pair = MONOGRAM_PAIRS[hashDomain(domain) % MONOGRAM_PAIRS.length] ?? MONOGRAM_PAIRS[0]!;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" role="img" aria-label="${escapeXml(domain)}"><rect width="32" height="32" rx="7" fill="${pair.bg}"/><text x="16" y="22" font-family="system-ui, sans-serif" font-size="16" font-weight="600" text-anchor="middle" fill="${pair.fg}">${escapeXml(letter)}</text></svg>`;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const domain = normalizeFaviconDomain(url.searchParams.get('domain'));
  if (!domain) {
    return Response.json(
      { error: 'Invalid or missing domain' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return new Response(buildFaviconSvg(domain), {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
