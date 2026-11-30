import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { PATCH } from '@/app/api/settings/route';
import {
  DEFAULT_EXTENDED_SETTINGS,
  extendedSettingsPatchSchema,
  mergeExtendedSettings,
  parseExtendedSettings,
} from '@/server/settings/schema';
import { resetSettingsStoreForTests } from '@/server/settings/store';

const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

function guestCookie(ownerId: string): string {
  const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000;
  const sig = createHmac('sha256', DEV_SECRET).update(`${ownerId}.${expiresAt}`).digest('hex');
  return `kv_guest=${ownerId}.${expiresAt}.${sig}`;
}

function requestWithCookie(ownerId: string, method: string, body?: unknown): Request {
  const headers = new Headers({ cookie: guestCookie(ownerId) });
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new Request('http://localhost/api/settings', {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  resetSettingsStoreForTests();
});

describe('settings merge + validation', () => {
  it('validates the contract default JSON against the zod schema', () => {
    const parsed = extendedSettingsPatchSchema.safeParse(DEFAULT_EXTENDED_SETTINGS);
    expect(parsed.success).toBe(true);
    expect(parseExtendedSettings(DEFAULT_EXTENDED_SETTINGS)).toEqual(DEFAULT_EXTENDED_SETTINGS);
  });

  it('deep-merges a partial patch over stored settings', async () => {
    const owner = 'settings-merge-owner-1';
    const patch = await PATCH(requestWithCookie(owner, 'PATCH', { chat: { followUps: true } }));
    expect(patch.status).toBe(200);
    const first = (await patch.json()) as { data: { chat: { followUps: boolean; responseStyle: string } } };
    expect(first.data.chat.followUps).toBe(true);
    expect(first.data.chat.responseStyle).toBe('balanced');

    const second = await PATCH(
      requestWithCookie(owner, 'PATCH', { chat: { responseStyle: 'technical' } }),
    );
    expect(second.status).toBe(200);
    const merged = (await second.json()) as { data: { chat: { followUps: boolean; responseStyle: string } } };
    expect(merged.data.chat.followUps).toBe(true);
    expect(merged.data.chat.responseStyle).toBe('technical');
  });

  it('rejects unknown keys', async () => {
    const owner = 'settings-unknown-owner-1';
    const response = await PATCH(requestWithCookie(owner, 'PATCH', { chat: { bogus: true } }));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects customInstructions over 1500 chars', async () => {
    const owner = 'settings-long-owner-1';
    const response = await PATCH(
      requestWithCookie(owner, 'PATCH', { chat: { customInstructions: 'x'.repeat(1501) } }),
    );
    expect(response.status).toBe(400);
  });

  it('mergeExtendedSettings preserves untouched sections', () => {
    const merged = mergeExtendedSettings(DEFAULT_EXTENDED_SETTINGS, {
      appearance: { theme: 'dark' },
    });
    expect(merged.appearance.theme).toBe('dark');
    expect(merged.chat.responseStyle).toBe('balanced');
    expect(merged.voice.playbackSpeed).toBe(1);
  });
});
