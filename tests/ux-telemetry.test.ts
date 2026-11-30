import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startUXFrictionTelemetry, normalizeUXFrictionEvent, type UXFrictionEvent } from '@/lib/telemetry/ux-friction';
import { resetUXFrictionStore } from '@/server/telemetry/ux-friction-store';
import { GET, POST } from '@/app/api/telemetry/ux/route';

describe('privacy-safe UX friction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetUXFrictionStore();
    vi.stubEnv('UX_TELEMETRY_REPORT_TOKEN', 'test-secret');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    document.body.innerHTML = '';
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('batches one rage click for three rapid clicks, not spaced clicks', () => {
    const batches: UXFrictionEvent[][] = [];
    let time = 0;
    const collector = startUXFrictionTelemetry({ now: () => time, onBatch: events => batches.push([...events]) });
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.click(); time = 200; button.click(); time = 400; button.click();
    collector.flush();
    expect(batches.flat().filter(event => event.type === 'rage_click')).toHaveLength(1);
    const other = document.createElement('button'); document.body.appendChild(other);
    time = 1000; other.click(); time = 2000; other.click(); time = 3000; other.click();
    collector.flush();
    expect(batches.flat().filter(event => event.type === 'rage_click')).toHaveLength(1);
    collector.stop();
  });

  it('never includes user text, identifiers or arbitrary fields', () => {
    const secret = 'private prompt jane@example.com';
    const normalized = normalizeUXFrictionEvent({ type: 'rage_click', routePath: `/chat/${secret}?q=${secret}`, selector: secret, viewport: 'mobile', count: 3, prompt: secret });
    expect(JSON.stringify(normalized)).not.toContain(secret);
    expect(normalized).toMatchObject({ routePath: '/other', selector: 'interactive' });
    const batches: UXFrictionEvent[][] = [];
    const collector = startUXFrictionTelemetry({ onBatch: events => batches.push([...events]) });
    const button = document.createElement('button'); button.textContent = secret; button.id = secret;
    document.body.appendChild(button); button.click(); button.click(); button.click(); collector.flush(); collector.stop();
    expect(JSON.stringify(batches)).not.toContain(secret);
  });

  it('ingests and ranks deterministically, protecting diagnostics', async () => {
    const event = { type: 'dead_click', routePath: '/', selector: 'button', viewport: 'desktop', count: 1 };
    const rage = { ...event, type: 'rage_click', routePath: '/settings', count: 3 };
    const response = await POST(new Request('http://localhost/api/telemetry/ux', { method: 'POST', body: JSON.stringify({ events: [event, rage] }) }));
    expect(response.status).toBe(204);
    expect((await GET(new Request('http://localhost/api/telemetry/ux'))).status).toBe(401);
    const request = () => new Request('http://localhost/api/telemetry/ux', { headers: { authorization: 'Bearer test-secret' } });
    const first = await (await GET(request())).json();
    const second = await (await GET(request())).json();
    expect(first).toEqual(second);
    expect(first.hotspots.map((item: { type: string }) => item.type)).toEqual(['rage_click', 'dead_click']);
  });
});
