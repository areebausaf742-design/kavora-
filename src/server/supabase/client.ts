/** Server-side PostgREST access. Fail closed when unconfigured or unavailable. */
function config() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  return url && key ? { url, key } : null;
}

export function isSupabaseConfigured(): boolean { return !!config(); }

export async function supabaseUpsert(table: string, rows: Record<string, unknown>[]): Promise<boolean> {
  const settings = config();
  if (!settings || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) return false;
  if (!rows.length) return true;
  try {
    const response = await fetch(`${settings.url}/rest/v1/${table}`, {
      method: 'POST',
      headers: { apikey: settings.key, Authorization: `Bearer ${settings.key}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows),
    });
    return response.ok;
  } catch { return false; }
}

export async function supabaseSelect<T>(table: string, query = ''): Promise<T[]> {
  const settings = config();
  if (!settings || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) return [];
  try {
    const response = await fetch(`${settings.url}/rest/v1/${table}${query ? `?${query.replace(/^\?/, '')}` : ''}`, {
      headers: { apikey: settings.key, Authorization: `Bearer ${settings.key}` },
    });
    if (!response.ok) return [];
    const data: unknown = await response.json();
    return Array.isArray(data) ? data as T[] : [];
  } catch { return []; }
}

export async function supabaseDelete(table: string, id: string): Promise<boolean> {
  const settings = config();
  if (!settings || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) return false;
  try {
    const response = await fetch(`${settings.url}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { apikey: settings.key, Authorization: `Bearer ${settings.key}` },
    });
    return response.ok;
  } catch { return false; }
}
