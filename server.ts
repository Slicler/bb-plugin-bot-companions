import { defineRpcContract, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
const avatar = z.object({ color: z.string().regex(/^#[\da-f]{6}$/i), shape: z.string(), expression: z.string(), motion: z.string() });
const bot = z.object({ id: z.string(), name: z.string(), avatar, mainThreadId: z.string().nullable() });
// Bots are parsed one by one, so a single odd avatar can't blank every companion.
const registry = z.object({ bots: z.array(z.unknown()), threadBindings: z.array(z.object({threadId:z.string(),botId:z.string()})), projectOwners: z.array(z.object({projectId:z.string(),botId:z.string()})).optional() });
// What the agent is doing right now, from its open (started, not yet completed) work items.
const work = z.enum(['none', 'run', 'read', 'search', 'web', 'edit', 'tool']);
export type Work = Exclude<z.infer<typeof work>, 'none'>;
const turnEnd = z.enum(['none', 'ok', 'failed', 'interrupted']);
const friend = z.object({ id: z.string(), name: z.string(), color: z.string(), shape: z.string(), mainThreadId: z.string().nullable() });
export type Friend = z.infer<typeof friend>;
export const rpcContract = defineRpcContract({
  owner: { input: z.object({threadId:z.string(),projectId:z.string().nullable()}), output: bot.nullable() },
  activity: {
    input: z.object({threadId:z.string()}),
    output: z.object({
      kind: work,
      /** Commands that failed in a row, newest first, in the current turn. */
      failed: z.number(),
      /** Share of the context window used, 0..1, or null if not reported lately. */
      context: z.number().nullable(),
      /** Messages queued behind the running turn. */
      queued: z.number(),
      /** How the newest finished turn ended. */
      turn: turnEnd,
      /** A demo animation set from the CLI (demo), shown while the thread is working. */
      demo: z.string().nullable(),
    }),
  },
  /** Play one animation on the companions for a few seconds (for demos): `bb plugin rpc call bot-companions demo`. */
  demo: { input: z.object({ mood: z.string().nullable(), seconds: z.number().optional() }), output: z.object({ ok: z.boolean() }) },
  bots: { input: z.object({}), output: z.array(friend) },
});
const KIND: Record<string, Exclude<z.infer<typeof work>, 'none'>> = { commandExecution: 'run', fileRead: 'read', search: 'search', webSearch: 'web', fileChange: 'edit', toolCall: 'tool', imageGeneration: 'tool' };
export type Bot = z.infer<typeof bot>;
export default function plugin(bb: BbPluginApi) {
  let demo: { mood: string; until: number } | null = null;
  type Registry = { bots: Bot[]; threadBindings: { threadId: string; botId: string }[]; projectOwners?: { projectId: string; botId: string }[] };
  let cached: Registry | null = null, expires = 0;
  let pending: Promise<Registry> | null = null;
  const load = async (): Promise<Registry> => {
    const raw = await bb.sdk.plugins.callRpc({pluginId:'bots-sidebar',method:'bots_list',input:null,outputSchema:registry});
    return { ...raw, bots: raw.bots.flatMap(b => { const p = bot.safeParse(b); return p.success ? [p.data] : []; }) };
  };
  const read = async () => {
    if (cached && Date.now() < expires) return cached;
    if (!pending) pending = load().then(value => { cached=value; expires=Date.now()+5000; return value; })
      // Keep serving the last good list if the bots plugin hiccups.
      .catch(err => { if (cached) { expires = Date.now() + 2000; return cached; } throw err; })
      .finally(()=>{pending=null;});
    return pending;
  };
  // Cache only the fields used by the animation, never tool output or chat text.
  // Repeated polls can then ask for just the events after the newest sequence.
  type Events = Awaited<ReturnType<typeof bb.sdk.threads.events.list>>;
  const summarize = ({ seq, type, data }: Events[number]) => {
    const { item, status, contextWindowUsage } = data as {
      item?: { id?: string; type?: string; status?: string };
      status?: string;
      contextWindowUsage?: { usedTokens?: number; modelContextWindow?: number };
    };
    return { seq, type, status, item: item && { id: item.id, type: item.type, status: item.status },
      used: contextWindowUsage?.usedTokens, capacity: contextWindowUsage?.modelContextWindow };
  };
  type Summary = ReturnType<typeof summarize>;
  const recent = new Map<string, { rows: Summary[]; retryAt: number }>();
  const readActivity = async (threadId: string) => {
    let previous = recent.get(threadId);
    let retryAt = previous?.retryAt ?? 0;
    const metadata = ['turn/completed', 'system/thread/interrupted', 'thread/contextWindowUsage/updated'] as const;
    const all = ['item/started', 'item/completed', ...metadata] as const;
    const lite = Date.now() < retryAt;
    // Start fresh after a backoff so skipped item events don't leave stale work.
    if (!lite && retryAt) { previous = undefined; retryAt = 0; }
    const newest = previous?.rows[0]?.seq;
    const query = { threadId, order: 'desc' as const, afterSeq: newest == null ? undefined : String(newest) };
    let events: Events;
    const limit = 32;
    try {
      events = await bb.sdk.threads.events.list({ ...query, limit: String(limit), types: lite ? metadata : all });
    } catch (error) {
      if (lite || !/HTTP 413|exceeds the 8 MiB limit/.test(String(error))) throw error;
      // An individual completed tool call can exceed the entire response
      // budget. Keep turn status and context live while backing off item reads.
      retryAt = Date.now() + 30_000;
      events = await bb.sdk.threads.events.list({ threadId, order: 'desc', limit: '8', types: metadata });
      previous = undefined;
    }
    const rows = events.map(summarize);
    if (previous && events.length < limit) rows.push(...previous.rows);
    recent.delete(threadId);
    rows.length = Math.min(rows.length, 100);
    recent.set(threadId, { rows, retryAt });
    if (recent.size > 64) recent.delete(recent.keys().next().value!);
    return rows;
  };
  const activity = async (threadId: string) => {
    const rows = await readActivity(threadId);
    const done = new Set<string>();
    let kind: z.infer<typeof work> = 'none';
    let failed = 0, streak = true, context: number | null = null, turn: z.infer<typeof turnEnd> = 'none', closed = false;
    for (const row of rows) {
      // Newest first: a finished or interrupted turn closes everything older than it.
      if (row.type === 'turn/completed' || row.type === 'system/thread/interrupted') {
        if (!closed) {
          turn = row.type === 'system/thread/interrupted' ? 'interrupted' : row.status === 'completed' ? 'ok' : 'failed';
          closed = true;
        }
        if (kind !== 'none' || context !== null || done.size || failed) break;
        continue;
      }
      if (closed && row.type !== 'thread/contextWindowUsage/updated') break;
      if (row.type === 'thread/contextWindowUsage/updated') {
        if (context === null && row.used != null && row.capacity) context = Math.min(1, row.used / row.capacity);
        continue;
      }
      const item = row.item;
      if (!item?.id) continue;
      if (row.type === 'item/completed') {
        done.add(item.id);
        if (streak && item.type === 'commandExecution') {
          if (item.status === 'failed') failed++;
          else streak = false;
        }
      } else if (kind === 'none' && !done.has(item.id) && item.type && KIND[item.type] && !closed) kind = KIND[item.type];
    }
    let queued = 0;
    try {
      const q = (await bb.sdk.threads.queuedMessages.list({ threadId })) as unknown as Record<string, unknown>;
      const list = Object.values(q).find(Array.isArray) as unknown[] | undefined;
      queued = list?.length ?? 0;
    } catch {
      // Queue unavailable: no blocks to show.
    }
    return { kind, failed, context, queued, turn, demo: demo && Date.now() < demo.until ? demo.mood : null };
  };
  const friends = async () => (await read()).bots.map(b => ({ id: b.id, name: b.name, color: b.avatar.color, shape: b.avatar.shape, mainThreadId: b.mainThreadId }));
  bb.rpc.register(rpcContract, { demo: async ({ mood, seconds }) => {
    demo = mood ? { mood, until: Date.now() + (seconds ?? 6) * 1000 } : null;
    return { ok: true };
  }, activity: ({threadId}) => activity(threadId), bots: () => friends(), owner: async ({threadId,projectId}) => {
    const r = await read();
    const id = r.threadBindings.find(b=>b.threadId===threadId)?.botId
      ?? r.bots.find(b=>b.mainThreadId===threadId)?.id
      ?? r.projectOwners?.find(p=>p.projectId===projectId)?.botId;
    return r.bots.find(b=>b.id===id) ?? null;
  }});
}
