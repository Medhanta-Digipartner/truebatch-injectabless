import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../server/app.js';
import { small } from './engine-fixture.js';
import { fakeSignOn, freshApp, login, seedUser, TEST_PROOF_KEY, type TestApp } from './helpers.js';
import { AskError, checked, geminiAi, onPage, pdfPages, type Answer, type RecordAi } from '../server/ask.js';
import { pageFrame, render } from '../server/pdf.js';

// The shared test master is built from test-only blocks (test/test-blocks.ts).
vi.mock('../shared/blocks/index.js', async (original) => (await import('./test-blocks.js')).withTestBlocks(original as never));

const pages = ['Batch record TI260001\nReleased: GEETA, 20 Dec 2026, 12:11 IST', 'Defective units | 0 units | 1 unit\nSeal check 2: 1 of 20 ampoule tips leaked\n(filling needle 4)'];

describe('TI-P13 questions about a record', () => {
  it('TI-P13 the text of a record is read page by page, as the PDF shows it', async () => {
    const pdf = await render(pageFrame('Batch record TI260001', 'MEERA', [{ text: 'Lot NV/26/0101: 0.08823 kg' }, { text: 'Second page', pageBreak: 'before' }]));
    const text = await pdfPages(pdf);
    expect(text).toHaveLength(2);
    expect(text[0]).toContain('Lot NV/26/0101: 0.08823 kg');
    expect(text[1]).toContain('Second page');
    expect(text[1]).not.toContain('NV/26/0101');
  });

  it('TI-P13 a source is shown only when its words stand on the page it names', () => {
    expect(onPage(pages[1], '1 of 20 ampoule tips leaked')).toBe(true);
    expect(onPage(pages[1], 'ampoule tips leaked (filling needle 4)')).toBe(true);
    expect(onPage('Waiting for the | Not checked\neffectiveness check | yet\nand QA closure', 'Waiting for the effectiveness check and QA closure')).toBe(true);
    expect(onPage(pages[1], 'defective units 3 units')).toBe(false);
    expect(onPage(pages[1], '2 of 20 ampoule tips leaked')).toBe(false);
    expect(onPage(pages[0], '1 of 20 ampoule tips leaked')).toBe(false);
    expect(onPage(undefined, 'x')).toBe(false);
    expect(onPage(pages[0], ' ')).toBe(false);
    expect(checked(pages, [{ page: 9, quote: 'Released: GEETA' }, { page: 2, quote: 'never written here' }, { page: 1, quote: 'Released: GEETA' }, { page: 1, quote: 'Batch record TI260001' }])).toEqual([{ page: 1, quote: 'Released: GEETA' }]);
  });

  describe('the service', () => {
    let server: Server, url = '';
    const seen: { path: string; key: unknown; body: string }[] = [];
    let reply: (path: string) => { status: number; body: unknown };
    const says = (a: unknown, modelVersion = 'm-1') => ({ status: 200, body: { modelVersion, candidates: [{ content: { parts: [{ text: typeof a === 'string' ? a : JSON.stringify(a) }] } }] } });
    beforeAll(async () => {
      server = createServer((req, res) => { let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => { seen.push({ path: req.url!, key: req.headers['x-goog-api-key'], body }); const r = reply(req.url!); res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(r.body)); }); });
      await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => { server.close(); });
    const ai = () => geminiAi({ apiKey: 'test-only', baseUrl: url, models: ['strong', 'quick'], timeoutMs: 3000 });
    const good = { found: true, answer: 'One tip leaked.', sources: [{ page: 2, quote: '1 of 20 ampoule tips leaked' }, { page: 1, quote: 'not there at all' }] };

    it('TI-P13 the strong model answers from the pages; a source that is not on its page is left out; the key is in no address', async () => {
      reply = () => says(good);
      expect(await ai().ask(pages, 'What leaked?')).toEqual({ found: true, answer: 'One tip leaked.', sources: [good.sources[0]!], model: 'm-1' } satisfies Answer);
      expect(seen.at(-1)).toMatchObject({ path: '/v1beta/models/strong:generateContent', key: 'test-only' });
      expect(seen.at(-1)!.body).toContain('=== PAGE 2 ===');
      expect(seen.at(-1)!.body).toContain('What leaked?');
    });
    it('TI-P13 the second model answers when the first cannot; without any answer it says so and never makes one up', async () => {
      reply = (p) => (p.includes('strong') ? { status: 503, body: {} } : says(good, 'm-2'));
      expect((await ai().ask(pages, 'x?')).model).toBe('m-2');
      reply = () => says('no json');
      await expect(ai().ask(pages, 'x?')).rejects.toMatchObject({ code: 'rejected' });
      reply = () => ({ status: 429, body: {} });
      await expect(ai().ask(pages, 'x?')).rejects.toBeInstanceOf(AskError);
    });
    it('TI-P13 "not in the record" carries no source', async () => {
      reply = () => says({ found: false, answer: 'The record does not show it.', sources: [{ page: 1, quote: 'Released: GEETA' }] });
      expect(await ai().ask(pages, 'x?')).toMatchObject({ found: false, sources: [] });
    });
  });

  describe('on a batch', () => {
    let t: TestApp, b = 0, cookie = '', fail = false;
    const heard: { pages: readonly string[]; question: string }[] = [];
    const stub: RecordAi = { ask: async (p, question) => { heard.push({ pages: p, question }); if (fail) throw new AskError('timeout', 'The AI service took too long. Ask again.'); return { found: true, answer: 'TI', sources: [{ page: 1, quote: 'x' }], model: 'm-1' }; } };
    const ask = (question: unknown, at = b) => t.app.inject({ method: 'POST', url: `/api/batches/${at}/ask`, headers: { cookie, 'content-type': 'application/json' }, payload: JSON.stringify({ question }) });
    beforeAll(async () => {
      t = await freshApp(undefined, false, undefined, stub);
      const asha = await seedUser(t.owner, 'asha', ['truebatch_injectables.batch.operate']);
      cookie = (await login(t.app, 'asha')).cookie;
      const doc = small([{ steps: [{}] }]);
      const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${asha}) returning id::int`;
      for (const state of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${state} where id = ${v!.id}`;
      b = (await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('TI260001', ${v!.id}, ${asha}) returning id::int`)[0]!.id;
    });
    afterAll(async () => { await t.close(); });

    it('TI-P13 the answer comes from the record as downloaded; question, answer and sources are in the audit trail; the batch is not touched', async () => {
      const events = async () => (await t.owner`select (select count(*) from step_events)::int as s, (select count(*) from batch_events)::int as b`)[0];
      const before = await events();
      const r = await ask('Which batch is this?');
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toMatchObject({ found: true, answer: 'TI', sources: [{ page: 1, quote: 'x' }] });
      expect(heard[0]!.pages[0]).toContain('TI260001');
      expect(await events()).toEqual(before);
      const [a] = await t.owner<{ new_value: object; object_id: string }[]>`select new_value, object_id from audit_log where action = 'batch.record_asked'`;
      expect(a).toMatchObject({ object_id: String(b), new_value: { question: 'Which batch is this?', answer: 'TI', model: 'm-1' } });
      expect((await t.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json()).toMatchObject({ ai: true });
    });
    it('TI-P13 no session, no batch, no question: refused; the service off is said, and six questions a minute are the most', async () => {
      expect((await t.app.inject({ method: 'POST', url: `/api/batches/${b}/ask`, headers: { 'content-type': 'application/json' }, payload: '{"question":"Who?"}' })).statusCode).toBe(401);
      expect((await ask('Who signed?', 99999)).statusCode).toBe(404);
      expect((await ask('')).statusCode).toBe(400);
      expect((await ask('x'.repeat(501))).statusCode).toBe(400);
      fail = true;
      const r = await ask('Who signed?');
      expect([r.statusCode, r.json().message]).toEqual([503, 'The AI service took too long. Ask again.']);
      fail = false;
      const codes = []; for (let i = 0; i < 5; i++) codes.push((await ask('Who signed?')).statusCode);
      expect(codes).toEqual([200, 200, 200, 200, 429]);
    });
    it('TI-P13 an installation without a key does not offer it', async () => {
      const off = await buildApp({ sql: t.sql, signOn: fakeSignOn(), proofKey: TEST_PROOF_KEY, master: t.master, webRoot: '/nonexistent' });
      const c = (await login(off, 'asha')).cookie;
      expect((await off.inject({ method: 'POST', url: `/api/batches/${b}/ask`, headers: { cookie: c, 'content-type': 'application/json' }, payload: '{"question":"Who signed?"}' })).statusCode).toBe(404);
      expect((await off.inject({ method: 'GET', url: '/api/me', headers: { cookie: c } })).json()).not.toHaveProperty('ai');
      await off.close();
    });
  });
});
