// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createRedisSteeringStore } from '@/server/research/steering-store';
import type { SteeringRunRecord } from '@/server/research/steering-store';

const config = { url: 'https://steering.test', token: 'test-token' };

function atomicRedisFake() {
  const records = new Map<string, SteeringRunRecord>();
  const calls: string[][] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
    const command = JSON.parse(String(init?.body)) as string[];
    calls.push(command);
    const operation = command[0]!;
    const key = operation === 'EVAL' ? command[3] : command[1];
    if (operation === 'SET') {
      const record = JSON.parse(command[2]!) as SteeringRunRecord;
      records.set(key!, record);
      return Response.json({ result: 'OK' });
    }
    if (operation === 'GET') {
      return Response.json({ result: records.has(key!) ? JSON.stringify(records.get(key!)) : null });
    }
    if (operation === 'DEL') {
      return Response.json({ result: records.delete(key!) ? 1 : 0 });
    }
    if (operation === 'EVAL') {
      const script = command[1]!;
      const record = records.get(key!);
      if (script.includes('KAVORA_ATOMIC_PUSH')) {
        if (!record) return Response.json({ result: null });
        const signal = JSON.parse(command[4]!) as SteeringRunRecord['signals'][number];
        const cap = Number(command[5]);
        record.signals = [...record.signals, signal].slice(-cap);
        return Response.json({ result: JSON.stringify(record) });
      }
      if (script.includes('KAVORA_ATOMIC_TAKE')) {
        if (!record) return Response.json({ result: null });
        const signals = record.signals;
        record.signals = [];
        return Response.json({ result: JSON.stringify(signals) });
      }
    }
    throw new Error(`Unexpected Redis command: ${operation}`);
  });
  return { fetchImpl, calls, records };
}

describe('Redis steering atomicity', () => {
  it('uses one Lua round trip per push and never performs GET/SET read-modify-write', async () => {
    const redis = atomicRedisFake();
    const store = createRedisSteeringStore(config, { fetchImpl: redis.fetchImpl });
    await store.create({ runId: 'run-atomic-push', ownerId: 'owner', query: 'q' });

    await Promise.all([
      store.push('run-atomic-push', { action: 'addHint', hint: 'first useful hint' }),
      store.push('run-atomic-push', { action: 'addHint', hint: 'second useful hint' }),
    ]);

    const pushes = redis.calls.filter(([operation]) => operation === 'EVAL');
    expect(pushes).toHaveLength(2);
    expect(pushes.every((call) => call[1]?.includes('KAVORA_ATOMIC_PUSH'))).toBe(true);
    expect(redis.calls.filter(([operation]) => operation === 'GET')).toHaveLength(0);
    expect(redis.records.get('kavora:steer:run-atomic-push')?.signals).toHaveLength(2);
  });

  it('atomically drains once and returns an empty list to a concurrent second taker', async () => {
    const redis = atomicRedisFake();
    const store = createRedisSteeringStore(config, { fetchImpl: redis.fetchImpl });
    await store.create({ runId: 'run-atomic-take', ownerId: 'owner', query: 'q' });
    await store.push('run-atomic-take', { action: 'stopEarly' });
    redis.calls.length = 0;

    const [first, second] = await Promise.all([
      store.take('run-atomic-take'),
      store.take('run-atomic-take'),
    ]);

    expect([first, second].filter((signals) => signals?.length === 1)).toHaveLength(1);
    expect([first, second].filter((signals) => signals?.length === 0)).toHaveLength(1);
    const takes = redis.calls.filter(([operation]) => operation === 'EVAL');
    expect(takes).toHaveLength(2);
    expect(takes.every((call) => call[1]?.includes('KAVORA_ATOMIC_TAKE'))).toBe(true);
    expect(redis.calls.filter(([operation]) => operation === 'GET')).toHaveLength(0);
  });
});
