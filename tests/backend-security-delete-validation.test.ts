// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
const withOwner = vi.hoisted(() => vi.fn(async () => new Response(null, { status: 204 })));
vi.mock('@/server/db/request-owner', () => ({ withRequestOwner: withOwner }));
import { POST } from '@/app/api/user/delete-data/route';

describe('delete-data request validation', () => {
  it('rejects non-object JSON without invoking deletion', async () => {
    for (const body of ['null', '[]', 'true', '"chats"', '123']) {
      withOwner.mockClear();
      const response = await POST(new Request('https://example.com/api/user/delete-data', { method: 'POST', body }));
      expect(response.status, body).toBe(400);
      expect(withOwner).not.toHaveBeenCalled();
    }
  });
  it('rejects oversized bodies without invoking deletion', async () => {
    withOwner.mockClear();
    const response = await POST(new Request('https://example.com/api/user/delete-data', { method: 'POST', body: 'x'.repeat(4097) }));
    expect(response.status).toBe(413);
    expect(withOwner).not.toHaveBeenCalled();
  });
  it('allows valid scope objects through the owner guard', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-key');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.test/');
    withOwner.mockClear();
    const response = await POST(new Request('https://example.com/api/user/delete-data', { method: 'POST', body: '{"scope":"chats"}' }));
    expect(response.status).toBe(204);
    expect(withOwner).toHaveBeenCalledOnce();
  });
});
