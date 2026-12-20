import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Sql } from '../db.js';
import { audit } from '../audit.js';
import { AskError, pdfPages } from '../ask.js';
import { recordPdf } from '../record-copy.js';
import { requirePermission } from '../auth.js';
import { loadBatch } from './batches.js';

const body = z.object({ question: z.string().trim().min(3).max(500) });
const KEEP_MS = 120_000, PER_MINUTE = 6, PER_DAY = 300;

// TI-P13: a question about one record, answered from the very PDF the person can download (server/ask.ts). Every question
// with its answer, sources and model is in the audit trail. Nothing is written to the batch.
export function askRoutes(app: FastifyInstance, sql: Sql) {
  const read = new Map<number, { at: number; pages: Promise<string[]> }>();
  const asked = new Map<number, number[]>();
  let day = '', today = 0;
  const pagesOf = (id: number, l: NonNullable<Awaited<ReturnType<typeof loadBatch>>>) => {
    for (const [k, v] of read) if (Date.now() - v.at > KEEP_MS) read.delete(k);
    const have = read.get(id);
    if (have) return have;
    const made = { at: Date.now(), pages: recordPdf(app, sql, l, app.product.name).then((r) => pdfPages(r.pdf)) };
    made.pages.catch(() => read.delete(id));
    read.set(id, made);
    return made;
  };
  app.post<{ Params: { id: string } }>('/api/batches/:id/ask', { preHandler: requirePermission() }, async (req, reply) => {
    if (!app.ai) return reply.code(404).send({ error: 'not_found' });
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    const q = body.safeParse(req.body);
    if (id === null || !q.success) return reply.code(400).send({ error: 'invalid', message: 'Write a question of 3 to 500 characters.' });
    const l = await loadBatch(sql, id);
    if (!l) return reply.code(404).send({ error: 'not_found' });
    const user = req.user!, now = Date.now(), date = new Date(now).toISOString().slice(0, 10);
    if (date !== day) { day = date; today = 0; }
    const mine = (asked.get(user.id) ?? []).filter((t) => now - t < 60_000);
    if (mine.length >= PER_MINUTE || today >= PER_DAY) return reply.code(429).send({ error: 'too_many', message: today >= PER_DAY ? 'No more questions today.' : 'Too many questions. Wait a minute.' });
    asked.set(user.id, [...mine, now]);
    today++;
    try {
      const { at, pages } = pagesOf(id, l);
      const a = await app.ai.ask(await pages, q.data.question);
      await audit(sql, { actorId: user.id, action: 'batch.record_asked', objectType: 'batch', objectId: id, new: { question: q.data.question, ...a } });
      return { ...a, readAt: new Date(at).toISOString() };
    } catch (e) {
      if (!(e instanceof AskError)) throw e;
      await audit(sql, { actorId: user.id, action: 'batch.record_asked', objectType: 'batch', objectId: id, new: { question: q.data.question, problem: e.code } });
      return reply.code(503).send({ error: 'ai_unavailable', message: e.message });
    }
  });
}
