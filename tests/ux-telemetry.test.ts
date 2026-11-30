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

describe('interaction observation', () => {
  beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = ''; });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it('ignores unrelated mutations and network activity but observes control changes', async () => {
    const events: UXFrictionEvent[] = [];
    const button = document.createElement('button');
    const background = document.createElement('div');
    document.body.append(button, background);
    const fetchMock = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal('fetch', fetchMock);
    const original = window.fetch;
    const collector = startUXFrictionTelemetry({ onBatch: batch => events.push(...batch) });
    button.click(); background.textContent = 'unrelated'; await window.fetch('/background');
    await Promise.resolve(); await vi.advanceTimersByTimeAsync(500); collector.flush();
    expect(window.fetch).toBe(original);
    expect(events.filter(e => e.type === 'dead_click')).toHaveLength(1);
    events.length = 0;
    button.click(); button.setAttribute('aria-expanded', 'true');
    await Promise.resolve(); await vi.advanceTimersByTimeAsync(500); collector.flush();
    expect(events.filter(e => e.type === 'dead_click')).toHaveLength(0);
    collector.stop(); vi.unstubAllGlobals();
  });
  it('resets a rage sequence after its window and resolves nested targets', () => {
    let time = 0; const events: UXFrictionEvent[] = [];
    const button = document.createElement('button'); button.innerHTML = '<span></span>';
    document.body.append(button);
    const span = button.firstElementChild as HTMLElement;
    const collector = startUXFrictionTelemetry({ now: () => time, onBatch: batch => events.push(...batch) });
    span.click(); time = 100; button.click(); time = 200; span.click(); time = 300; span.click();
    time = 1000; button.click(); time = 1100; span.click(); time = 1200; button.click(); collector.flush();
    expect(events.filter(e => e.type === 'rage_click')).toHaveLength(2);
    collector.stop();
  });
  it('detects only marked retry actions following streaming completion', async () => {
    let time = 100; const events: UXFrictionEvent[] = [];
    const turn = document.createElement('article'); turn.className = 'assistant-turn'; turn.dataset.status = 'streaming';
    const retry = document.createElement('button'); retry.dataset.uxAction = 'prompt-retry';
    const unrelated = document.createElement('button'); document.body.append(turn, retry, unrelated);
    const collector = startUXFrictionTelemetry({ now: () => time, onBatch: batch => events.push(...batch) });
    retry.click(); turn.dataset.status = 'complete'; await Promise.resolve();
    unrelated.click(); time = 500; retry.click(); time = 20_000; retry.click(); collector.flush();
    expect(events.filter(e => e.type === 'prompt_retry')).toHaveLength(1);
    collector.stop();
  });
  it('bounds route timing to navigation intents and ignores arbitrary clicks', () => {
    let time = 0; const events: UXFrictionEvent[] = [];
    const button = document.createElement('button'); const link = document.createElement('a'); link.href = '/settings';
    document.body.append(button, link);
    const collector = startUXFrictionTelemetry({ now: () => time, onBatch: batch => events.push(...batch) });
    button.click(); time = 1000; collector.routeChanged('/memory');
    link.addEventListener('click', e => e.preventDefault()); link.click(); time = 1600; collector.routeChanged('/settings'); collector.routeChanged('/settings'); collector.flush();
    expect(events.filter(e => e.selector === 'route-transition')).toHaveLength(1);
    collector.stop();
  });
});

describe('endpoint hardening', () => {
  beforeEach(() => { resetUXFrictionStore(); vi.stubEnv('UX_TELEMETRY_REPORT_TOKEN', 'secret'); vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', ''); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it('rejects invalid payloads, oversized streams, cross-origin requests and invalid authorization', async () => {
    const post = (body: string, headers?: HeadersInit) => POST(new Request('https://example.com/api/telemetry/ux', { method: 'POST', body, headers }));
    expect((await post('{}')).status).toBe(400);
    expect((await post('x'.repeat(17000))).status).toBe(413);
    expect((await post('{}', { origin: 'https://attacker.example' })).status).toBe(403);
    expect((await GET(new Request('https://example.com/api/telemetry/ux', { headers: { authorization: 'secret' } }))).status).toBe(401);
  });
  it('returns 503 when durable storage fails', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-key'); vi.stubEnv('SUPABASE_URL', 'https://example.test');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const body = JSON.stringify({ events: [{ type: 'dead_click', routePath: '/', selector: 'button', viewport: 'desktop', count: 1 }] });
    expect((await POST(new Request('http://localhost/api/telemetry/ux', { method: 'POST', body }))).status).toBe(503);
    expect((await GET(new Request('http://localhost/api/telemetry/ux', { headers: { authorization: 'Bearer secret' } }))).status).toBe(503);
  });
});
