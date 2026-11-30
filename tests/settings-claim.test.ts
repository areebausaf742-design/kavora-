import { beforeEach, describe, expect, it } from 'vitest';
import { claimGuestData } from '@/server/settings/owner';
import { DEFAULT_EXTENDED_SETTINGS } from '@/server/settings/schema';
import {
  createMemory,
  incrementUsage,
  listMemories,
  readSettings,
  readUsage,
  resetSettingsStoreForTests,
  writeSettings,
} from '@/server/settings/store';

beforeEach(() => {
  resetSettingsStoreForTests();
});

describe('guest claim', () => {
  it('copies guest settings when the user has none', async () => {
    const guest = 'claim-guest-1';
    const user = 'claim-user-1';
    const guestSettings = {
      ...DEFAULT_EXTENDED_SETTINGS,
      chat: { ...DEFAULT_EXTENDED_SETTINGS.chat, followUps: true },
    };
    await writeSettings(guest, guestSettings, 3);
    await claimGuestData(guest, user);
    const claimed = await readSettings(user);
    expect(claimed?.data.chat.followUps).toBe(true);
    expect(await readSettings(guest)).toBeNull();
  });

  it('keeps the user settings when they already exist', async () => {
    const guest = 'claim-guest-2';
    const user = 'claim-user-2';
    await writeSettings(guest, {
      ...DEFAULT_EXTENDED_SETTINGS,
      chat: { ...DEFAULT_EXTENDED_SETTINGS.chat, followUps: true },
    }, 1);
    await writeSettings(user, {
      ...DEFAULT_EXTENDED_SETTINGS,
      chat: { ...DEFAULT_EXTENDED_SETTINGS.chat, temporaryChat: true },
    }, 5);
    await claimGuestData(guest, user);
    const claimed = await readSettings(user);
    expect(claimed?.data.chat.temporaryChat).toBe(true);
    expect(claimed?.data.chat.followUps).toBe(false);
  });

  it('unions memories by text and sums today usage', async () => {
    const guest = 'claim-guest-3';
    const user = 'claim-user-3';
    await createMemory(guest, 'shared fact', 'user');
    await createMemory(guest, 'guest only', 'user');
    await createMemory(user, 'shared fact', 'user');
    await createMemory(user, 'user only', 'user');
    const today = new Date().toISOString().slice(0, 10);
    await incrementUsage(guest, today);
    await incrementUsage(guest, today);
    await incrementUsage(user, today);

    await claimGuestData(guest, user);

    const memories = await listMemories(user);
    const texts = memories.map((m) => m.text).sort();
    expect(texts).toEqual(['guest only', 'shared fact', 'user only']);
    expect(await listMemories(guest)).toHaveLength(0);
    expect(await readUsage(user, today)).toBe(3);
  });
});
