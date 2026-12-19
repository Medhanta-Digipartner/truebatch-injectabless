import { useState } from 'react';
import { api } from '../api.js';
import { plainError } from '../api-floor.js';

interface Report { id: string; kind: string; title: string; reference?: string; source: string; url?: string; verdict?: 'pass' | 'fail'; problem?: string }

/** The reports of the other products attached to the batch record (client review, 19 Dec 2026), each opened as its own PDF. */
export function Reports({ batchId }: { batchId: number }) {
  const [list, setList] = useState<Report[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true); setError('');
    try { setList(await api<Report[]>('GET', `/api/batches/${batchId}/reports`)); } catch (e) { setError(plainError(e)); }
    setBusy(false);
  };
  return (
    <section className="dash-panel" aria-label="Reports attached">
      <div className="panel-head"><h2>Reports attached</h2></div>
      <p className="muted small">Dispensing, cleaning and calibration, in-process and release tests, environment and machine data, read from the products that own them. All of them are inside the batch record PDF too.</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      {!list ? <button className="big" disabled={busy} onClick={() => void open()}>{busy ? 'Reading the reports…' : 'Show the reports'}</button>
        : !list.length ? <p className="muted">No other product has a report of this batch yet.</p>
        : <ul className="reports">{list.map((r) => (
          <li key={r.id} className={r.problem || r.verdict === 'fail' ? 'bad' : undefined}>
            <span><b>{r.title}{r.reference ? ` ${r.reference}` : ''}</b><small>From {r.source}{r.problem ? `. ${r.problem}` : ''}</small></span>
            <a className="button" href={`/api/batches/${batchId}/reports/${encodeURIComponent(r.id)}/pdf`} target="_blank" rel="noreferrer">Open the PDF</a>
            {r.url && <a href={r.url} target="_blank" rel="noreferrer">Open in {r.source}</a>}
          </li>))}</ul>}
    </section>
  );
}
