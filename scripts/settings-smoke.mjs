#!/usr/bin/env node
/**
 * Settings backend smoke test: hits a base URL and exercises every endpoint
 * once with contract examples. Prints PASS/FAIL per line. Under 30s.
 *
 * Usage: node scripts/settings-smoke.mjs [baseUrl]
 */

const baseUrl = (process.argv[2] ?? 'http://localhost:3000').replace(/\/+$/, '');
const results = [];

async function check(name, fn) {
  try {
    const ok = await fn();
    results.push({ name, ok: Boolean(ok) });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name} ${error instanceof Error ? error.message : ''}`);
  }
}

function jsonResponse(response) {
  return response.json().catch(() => ({}));
}

async function main() {
  let cookie = '';
  const headers = () => (cookie ? { cookie } : {});
  const captureCookie = (response) => {
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
  };

  await check('GET /api/settings', async () => {
    const response = await fetch(`${baseUrl}/api/settings`, { headers: headers() });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && Boolean(body.data);
  });

  await check('PATCH /api/settings', async () => {
    const response = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ chat: { followUps: true } }),
    });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && body.data?.chat?.followUps === true;
  });

  await check('POST /api/memories', async () => {
    const response = await fetch(`${baseUrl}/api/memories`, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'smoke memory' }),
    });
    captureCookie(response);
    const body = await jsonResponse(response);
    return (response.status === 200 || response.status === 201) && Boolean(body.memory?.id);
  });

  await check('GET /api/memories', async () => {
    const response = await fetch(`${baseUrl}/api/memories`, { headers: headers() });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && Array.isArray(body.memories);
  });

  await check('GET /api/usage', async () => {
    const response = await fetch(`${baseUrl}/api/usage`, { headers: headers() });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && typeof body.count === 'number' && body.limit === 40;
  });

  await check('GET /api/me', async () => {
    const response = await fetch(`${baseUrl}/api/me`, { headers: headers() });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && Boolean(body.displayName) && Boolean(body.initials);
  });

  await check('GET /api/export', async () => {
    const response = await fetch(`${baseUrl}/api/export`, { headers: headers() });
    captureCookie(response);
    const disposition = response.headers.get('content-disposition') ?? '';
    const text = await response.text();
    return response.status === 200 && disposition.includes('attachment') && text.includes('settings');
  });

  await check('POST /api/chat (quota path)', async () => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello.' }] }),
    });
    captureCookie(response);
    // 200 (stream) or 429 quota_exceeded both prove the route is wired.
    if (response.status === 429) {
      const body = await jsonResponse(response);
      return body.error?.code === 'quota_exceeded';
    }
    await response.text();
    return response.status === 200;
  });

  await check('POST /api/auth/otp (validation)', async () => {
    const response = await fetch(`${baseUrl}/api/auth/otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    return response.status === 400;
  });

  await check('POST /api/auth/verify (validation)', async () => {
    const response = await fetch(`${baseUrl}/api/auth/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', token: 'x' }),
    });
    return response.status === 400;
  });

  await check('GET /api/health', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    const body = await jsonResponse(response);
    return response.status === 200 && body.version === '2.4.1' && Boolean(body.build);
  });

  await check('DELETE /api/conversations (confirm required)', async () => {
    const response = await fetch(`${baseUrl}/api/conversations`, {
      method: 'DELETE',
      headers: headers(),
    });
    captureCookie(response);
    return response.status === 400;
  });

  await check('DELETE /api/conversations (confirmed)', async () => {
    const response = await fetch(`${baseUrl}/api/conversations`, {
      method: 'DELETE',
      headers: { ...headers(), 'x-confirm': 'delete-all' },
    });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && typeof body.deleted === 'number';
  });

  await check('POST /api/shares (validation)', async () => {
    const response = await fetch(`${baseUrl}/api/shares`, {
      method: 'POST',
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    captureCookie(response);
    return response.status === 400;
  });

  await check('GET /api/shares', async () => {
    const response = await fetch(`${baseUrl}/api/shares`, { headers: headers() });
    captureCookie(response);
    const body = await jsonResponse(response);
    return response.status === 200 && Array.isArray(body.shares);
  });

  await check('GET /api/shares/:token (unknown)', async () => {
    const response = await fetch(`${baseUrl}/api/shares/does-not-exist-token`);
    return response.status === 404;
  });

  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
}

main();
