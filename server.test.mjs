import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from './server.ts';

function activity(list) {
  let handlers;
  plugin({
    rpc: { register: (_, methods) => { handlers = methods; } },
    sdk: { threads: { events: { list }, queuedMessages: { list: async () => ({ messages: [] }) } } },
  });
  return (threadId = 'chat') => handlers.activity({ threadId });
}

const context = { seq: 1, type: 'thread/contextWindowUsage/updated', data: { contextWindowUsage: { usedTokens: 40, modelContextWindow: 100 } } };
const item = { id: 'a', type: 'commandExecution' };
test('reads only newer events, preserves open work, and closes it on completion', async () => {
  const rows = [context, { seq: 2, type: 'item/started', data: { item } }];
  const cursors = [];
  const read = activity(async ({ threadId, afterSeq }) => {
    cursors.push(afterSeq);
    return threadId === 'chat' ? rows.filter(r => r.seq > Number(afterSeq || 0)).reverse() : [];
  });
  assert.equal((await read()).kind, 'run');
  assert.equal((await read()).kind, 'run');
  assert.equal((await read('another')).kind, 'none');
  rows.push({ seq: 3, type: 'item/completed', data: { item: { ...item, status: 'failed' } } });
  const failed = await read();
  assert.equal(failed.kind, 'none');
  assert.equal(failed.failed, 1);
  assert.equal(failed.context, .4);
  rows.push({ seq: 4, type: 'turn/completed', data: { status: 'completed' } });
  const finished = await read();
  assert.equal(finished.turn, 'ok');
  assert.equal(finished.failed, 0);
  assert.deepEqual(cursors, [undefined, '2', undefined, '2', '3']);
});

test('oversized output backs off item reads while keeping context and turn status', async () => {
  let heavy = 0;
  const read = activity(async ({ types, afterSeq }) => {
    if (types.includes('item/completed')) {
      heavy++;
      throw new Error('HTTP 413: Event response exceeds the 8 MiB limit');
    }
    return afterSeq ? [{ seq: 2, type: 'system/thread/interrupted', data: {} }] : [context];
  });
  assert.equal((await read()).context, .4);
  assert.equal((await read()).turn, 'interrupted');
  assert.equal(heavy, 1);
});

test('other event errors remain visible', async () => {
  const read = activity(async () => { throw new Error('unavailable'); });
  await assert.rejects(read(), /unavailable/);
});
