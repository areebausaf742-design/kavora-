// @vitest-environment node
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ address: '', host: '', calls: 0 }));
vi.mock('node:http', () => ({
  request: (url: URL, options: { lookup: (host: string, opts: unknown, cb: (err: null, address: string, family: number) => void) => void }, callback: (res: Readable & { statusCode: number; headers: Record<string, string> }) => void) => {
    state.calls++;
    state.host = url.hostname;
    options.lookup(url.hostname, {}, (_err, address) => { state.address = address; });
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => {
      const res = Readable.from([Buffer.from('public page')]) as Readable & { statusCode: number; headers: Record<string, string> };
      res.statusCode = 200;
      res.headers = { 'content-type': 'text/plain' };
      callback(res);
    };
    return req;
  },
}));
import { fetchFullPage } from '@/server/search/page-fetcher';

it('pins the socket lookup to the validated answer even when global fetch is passed', async () => {
  const lookup = vi.fn().mockResolvedValueOnce(['8.8.8.8']).mockResolvedValueOnce(['127.0.0.1']);
  const result = await fetchFullPage('http://rebind.example/path', { lookup, fetchImpl: globalThis.fetch });
  expect(result.ok).toBe(true);
  expect(result.text).toBe('public page');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(state).toEqual({ address: '8.8.8.8', host: 'rebind.example', calls: 1 });
});
