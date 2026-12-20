import { useState, type FormEvent } from 'react';
import { api, type Me } from '../api.js';
import { pdfLink, plainClock, plainError } from '../api-floor.js';
import { product } from '../product.js';

interface Reply { found: boolean; answer: string; sources: { page: number; quote: string }[]; readAt: string }
const IDEAS = product.packing
  ? ['Was there any deviation, and what was done?', 'Which packing materials and lots were used?', 'Who cleaned the packing room and when?', 'How many packs were made?']
  : ['Was there any deviation, and what was done?', 'Which raw material lots were used?', 'Who cleaned the filling room and when?', 'Which results were out of limits?'];

// Questions about this record, answered by an AI from the record only (server/ask.ts). Only where the installation has it.
export function Ask({ me, batchId }: { me: Me; batchId: number }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ q: string; r: Reply }[]>([]);
  if (!me.ai) return null;
  const ask = async (question: string) => {
    if (busy || question.trim().length < 3) return;
    setBusy(question); setError('');
    try { const r = await api<Reply>('POST', `/api/batches/${batchId}/ask`, { question }); setDone((x) => [{ q: question, r }, ...x]); setQ(''); } catch (e) { setError(plainError(e)); }
    setBusy('');
  };
  return (
    <section className="dash-panel ask" aria-label="Ask about this record">
      <div className="panel-head"><h2>Ask about this record</h2><span className="muted">AI reads this record only. It cannot change, sign or approve anything.</span></div>
      <form className="ask-row" onSubmit={(e: FormEvent) => { e.preventDefault(); void ask(q); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} aria-label="Your question" placeholder="Type a question about this batch" />
        <button className="big" disabled={!!busy || q.trim().length < 3}>Ask</button>
      </form>
      <div className="ask-ideas">{IDEAS.map((x) => <button key={x} type="button" disabled={!!busy} onClick={() => void ask(x)}>{x}</button>)}</div>
      {busy && <p className="ask-wait" role="status"><b>{busy}</b>Reading the whole record. This takes about 10 to 30 seconds.</p>}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div aria-live="polite">
        {done.map(({ q: asked, r }, i) => (
          <article key={done.length - i} className="ask-a">
            <h3>{asked}</h3>
            <p className="ask-text">{r.answer}</p>
            {r.sources.length > 0 && <ul>{r.sources.map((s) => <li key={s.page}><a href={`${pdfLink(batchId)}?view=1#page=${s.page}`} target="_blank" rel="noopener">Page {s.page}</a> <q>{s.quote}</q></li>)}</ul>}
            {r.found && !r.sources.length && <p className="notice bad">No page could be confirmed for this answer. Look it up in the record.</p>}
            <small>AI answer from the record as read at {plainClock(r.readAt)}. Check it in the record before you use it.</small>
          </article>
        ))}
      </div>
    </section>
  );
}
