// Screen 4: the process. Left: the stages in order. Middle: the steps of the selected stage, added from the block
// library. Right: the selected stage's or step's settings.
import { useState, type FormEvent } from 'react';
import type { MasterData } from '../api-designer.js';
import { findBlock } from '../../../shared/blocks/index.js';
import { stepTitle } from '../../../shared/engine/batch.js';
import type { MasterDoc, Stage, Step, TimeLimit } from '../../../shared/master/schema.js';
import { move, newKey, newStage, searchBlocks, stepFrom, stepRefWords, withoutStage, withoutStep, type Place } from './model.js';
import { StepSettings } from './StepSettings.js';
import { ChipSet, Order } from './ui.js';

/** Engine change 5: the master's time limits, from a step's start or end to another's, at most N hours (TI-17). */
function TimeLimits({ doc, onChange }: { doc: MasterDoc; onChange: (d: MasterDoc) => void }) {
  const list = doc.timeLimits ?? [];
  const put = (timeLimits: TimeLimit[]) => onChange(timeLimits.length ? { ...doc, timeLimits } : (({ timeLimits: _, ...d }) => d)(doc));
  const set = (i: number, l: TimeLimit) => put(list.map((x, j) => (j === i ? l : x)));
  const steps = doc.stages.flatMap((s) => s.steps.map((t) => ({ ref: `${s.key}/${t.key}`, label: `${s.name} › ${stepTitle(doc, t)}` })));
  const point = (i: number, l: TimeLimit, which: 'from' | 'to') => (
    <>
      <select aria-label={`${l.name || 'Time limit'}: ${which} step`} value={l[which].step} onChange={(e) => set(i, { ...l, [which]: { ...l[which], step: e.target.value } })}>
        <option value="">(choose a step)</option>{steps.map((x) => <option key={x.ref} value={x.ref}>{x.label}</option>)}
        {/* Fix S5: a step no longer in the master stays shown, named, so the author picks another one. */}
        {l[which].step && !steps.some((x) => x.ref === l[which].step) && <option value={l[which].step}>{stepRefWords(doc, l[which].step)}</option>}</select>
      <select aria-label={`${l.name || 'Time limit'}: ${which} start or end`} value={l[which].at} onChange={(e) => set(i, { ...l, [which]: { ...l[which], at: e.target.value as 'start' } })}>
        <option value="start">its start</option><option value="end">its end</option></select>
    </>
  );
  return (
    <div className="card">
      <div className="d-section-head"><h2>Time limits</h2><span className="muted small">From one step's start or end to another's, at most so many hours; an overrun needs a deviation note.</span></div>
      {list.map((l, i) => (
        <div className="form-grid" key={l.key}>
          <label>Name<input aria-label={`Time limit ${i + 1} name`} value={l.name} placeholder="e.g. Start of compounding to filtration" onChange={(e) => set(i, { ...l, name: e.target.value })} /></label>
          <label>From{point(i, l, 'from')}</label>
          <label>To{point(i, l, 'to')}</label>
          <label>At most (hours)<input type="number" min={0.1} step="any" aria-label={`Time limit ${i + 1} hours`} value={l.hours} onChange={(e) => set(i, { ...l, hours: Number(e.target.value) || 1 })} /></label>
          <label>Validated maximum (hours, if known)<input type="number" min={0.1} step="any" aria-label={`Time limit ${i + 1} validated maximum`} value={l.validatedMaxHours ?? ''}
            onChange={(e) => { const { validatedMaxHours: _, ...rest } = l; set(i, Number(e.target.value) > 0 ? { ...rest, validatedMaxHours: Number(e.target.value) } : rest); }} /></label>
          <button type="button" className="link" onClick={() => put(list.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" onClick={() => put([...list, { key: newKey('time limit', list.map((x) => x.key)), name: '', from: { step: '', at: 'start' }, to: { step: '', at: 'end' }, hours: 8 }])}>+ Add a time limit</button>
    </div>
  );
}

// What a step's flow means, in the step list.
const FLOW_NOTE: Record<Step['flow']['kind'], string> = { none: '', 'repeat-until': 'repeated until its check passes', 'optional-with-reason': 'optional', 'qa-hold': 'QA hold' };
const KIND_LABEL: Record<Stage['kind'], string> = { normal: 'Stage', preparation: 'Preparation', 'sub-batch': 'Sub-batches' };
// Rows that select an item are not buttons, so a read-only (disabled) form can still be browsed.
const pickable = (onPick: () => void) => ({ role: 'button', tabIndex: 0, onClick: onPick, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } } });

export function Process({ doc, onChange, md, place, onPlace, editable, onFormula }: {
  doc: MasterDoc; onChange: (d: MasterDoc | ((d: MasterDoc) => MasterDoc)) => void; md: MasterData; place: Place; onPlace: (p: Place) => void; editable: boolean; onFormula?: () => void;
}) {
  const [library, setLibrary] = useState(false);
  const [q, setQ] = useState('');
  const si = Math.min(place.stage ?? 0, Math.max(doc.stages.length - 1, 0));
  const stage = doc.stages[si];
  const ti = place.step !== undefined && stage && place.step < stage.steps.length ? place.step : undefined;
  const setStages = (stages: Stage[]) => onChange({ ...doc, stages });
  const putStage = (s: Stage) => setStages(doc.stages.map((x, i) => (i === si ? s : x)));
  const setSteps = (steps: Step[]) => stage && putStage({ ...stage, steps });
  const select = (stageIndex: number, step?: number) => onPlace({ tab: 'process', stage: stageIndex, step });
  const addStage = () => { setStages([...doc.stages, newStage(`Stage ${doc.stages.length + 1}`, doc.stages.map((s) => s.key))]); select(doc.stages.length); };
  const addStep = (blockId: string) => {
    if (!stage) return;
    const b = findBlock({ id: blockId, version: Math.max(...searchBlocks('').filter((x) => x.id === blockId).map((x) => x.version)) })!;
    const at = ti === undefined ? stage.steps.length : ti + 1;
    const steps = [...stage.steps];
    steps.splice(at, 0, stepFrom(b, stage.steps.map((t) => t.key)));
    setSteps(steps); select(si, at); setLibrary(false); setQ('');
  };
  const roles = [...new Set(doc.stages.map((s) => s.role).filter(Boolean)
    .concat(['Dispensing officer', 'Compounding operator', 'Washing operator', 'Aseptic operator', 'Sterilisation operator', 'Filling operator',
      'Visual inspector', 'QC microbiologist', 'Packing operator', 'Warehouse officer', 'Packing supervisor']))];
  const machineTypes = [...new Set(md.equipment.filter((e) => e.active && e.type).map((e) => e.type!))].sort();
  // Rooms are allowed by their area, or one by one by their code (not every room of an area in every block).
  const areas = [...[...new Set(md.rooms.filter((r) => r.active && r.area).map((r) => r.area!))].sort(), ...md.rooms.filter((r) => r.active).map((r) => r.code).sort()];
  // A room reads with its name and area (as the header's dispensing rooms); an area says it is every room of it (run 3, H2).
  const roomText = (o: string) => { const r = md.rooms.find((x) => x.code === o); return r ? `${r.code} · ${r.name}${r.area ? ` (${r.area})` : ''}` : `${o} (area: any room of it)`; };
  // A stage with steps is removed after the app's own question (never the browser's confirm box).
  const [removing, setRemoving] = useState<number | null>(null);
  const removeStage = (i: number) => { onChange(withoutStage(doc, i)); select(Math.max(0, i - 1)); setRemoving(null); };
  // A step is moved by its key in the latest document, never by a row number read before the list was drawn again (run 2, G2).
  const moveStep = (key: string, by: -1 | 1) => {
    let to: number | undefined;
    onChange((d) => {
      const steps = d.stages[si]?.steps ?? [];
      const j = steps.findIndex((x) => x.key === key);
      if (j < 0 || j + by < 0 || j + by >= steps.length) return d;
      to = j + by;
      return { ...d, stages: d.stages.map((x, i) => (i === si ? { ...x, steps: move(steps, j, by) } : x)) };
    });
    if (to !== undefined) select(si, to);
  };
  // A step is removed after the same question as a stage (run 2, G1).
  const [removingStep, setRemovingStep] = useState<string | null>(null);
  const stepToRemove = stage?.steps.find((t) => t.key === removingStep);
  const removeStep = (key: string) => { onChange((d) => { const ti = d.stages[si]?.steps.findIndex((t) => t.key === key) ?? -1; return ti < 0 ? d : withoutStep(d, si, ti); }); select(si); setRemovingStep(null); };

  return (<>
    <div className="process">
      <div className="card col stages-col">
        <div className="d-section-head"><h2>Stages</h2></div>
        <ol className="olist">
          {doc.stages.map((s, i) => (
            <li key={s.key} className={i === si ? 'on' : ''}>
              <span className="ol-main" {...pickable(() => select(i))} aria-current={i === si}><b>{i + 1}. {s.name}</b><small>{KIND_LABEL[s.kind]}{s.kind === 'sub-batch' && s.count ? ` × ${s.count}` : ''} · {s.steps.length} step{s.steps.length === 1 ? '' : 's'} · {s.roomTypes.length ? s.roomTypes.join(', ') : 'no rooms chosen'}</small></span>
              {editable && <Order index={i} count={doc.stages.length} what={s.name} onMove={(by) => { setStages(move(doc.stages, i, by)); select(i + by); }}
                onRemove={() => (s.steps.length ? setRemoving(i) : removeStage(i))} />}
            </li>
          ))}
        </ol>
        {!doc.stages.length && <p className="muted small">No stages yet.</p>}
        <button type="button" onClick={addStage}>+ Add a stage</button>
      </div>

      <div className="card col steps-col">
        {stage ? (
          <>
            <div className="d-section-head"><h2>Steps of {stage.name}</h2></div>
            <div className={ti === undefined ? 'stage-pick on' : 'stage-pick'} {...pickable(() => select(si))}>Stage settings</div>
            <ol className="olist">
              {stage.steps.map((t, j) => {
                const b = findBlock(t.block);
                return (
                  <li key={t.key} className={j === ti ? 'on' : ''}>
                    <span className="ol-main" {...pickable(() => select(si, j))} aria-current={j === ti}><b>{j + 1}. {b ? stepTitle(doc, t) : t.block.id}</b><small>{[t.checker && 'checked', t.critical && 'critical', FLOW_NOTE[t.flow.kind]].filter(Boolean).join(' · ')}</small></span>
                    {editable && <Order index={j} count={stage.steps.length} what={stepTitle(doc, t)} onMove={(by) => moveStep(t.key, by)}
                      onRemove={() => setRemovingStep(t.key)} />}
                  </li>
                );
              })}
            </ol>
            {library ? (
              <div className="library">
                <input className="search" autoFocus aria-label="Search the block library" placeholder="Search: weigh, mix, dry, yield…" value={q} onChange={(e) => setQ(e.target.value)} />
                <div className="pick-list">
                  {searchBlocks(q).map((b) => (
                    <button type="button" key={b.id} className="pick block-pick" onClick={() => addStep(b.id)}>
                      <b>{b.name}</b><span className="muted small">{b.instruction}</span>
                    </button>
                  ))}
                  {!searchBlocks(q).length && <p className="muted small">No block found.</p>}
                </div>
                <div className="actions"><button type="button" onClick={() => setLibrary(false)}>Close</button></div>
              </div>
            ) : <button type="button" onClick={() => setLibrary(true)}>+ Add a step</button>}
          </>
        ) : <p className="muted">Add a stage first.</p>}
      </div>

      {removing !== null && doc.stages[removing] && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Remove a stage">
          <form className="card dialog" onSubmit={(e: FormEvent) => { e.preventDefault(); removeStage(removing); }}>
            <h2>Remove {doc.stages[removing]!.name}?</h2>
            <p>The stage and its {doc.stages[removing]!.steps.length} steps are removed from this draft.</p>
            <div className="actions"><button type="button" onClick={() => setRemoving(null)}>Cancel</button><button className="primary" type="submit">Remove the stage</button></div>
          </form>
        </div>
      )}
      {stepToRemove && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Remove a step">
          <form className="card dialog" onSubmit={(e: FormEvent) => { e.preventDefault(); removeStep(stepToRemove.key); }}>
            <h2>Remove {stepTitle(doc, stepToRemove)}?</h2>
            <p>The step and its settings are removed from this draft.</p>
            <div className="actions"><button type="button" onClick={() => setRemovingStep(null)}>Cancel</button><button className="primary" type="submit">Remove the step</button></div>
          </form>
        </div>
      )}
      <div className="card col settings-col">
        {stage && ti !== undefined ? (
          <StepSettings key={`${si}/${stage.steps[ti]!.key}`} doc={doc} si={si} ti={ti} onChange={(t) => setSteps(stage.steps.map((x, k) => (k === ti ? t : x)))} onFormula={onFormula} />
        ) : stage ? (
          <StageForm doc={doc} si={si} stage={stage} onChange={putStage} roles={roles} machineTypes={machineTypes} areas={areas} roomText={roomText} />
        ) : null}
      </div>
    </div>
    <TimeLimits doc={doc} onChange={onChange} />
  </>
  );
}

function StageForm({ doc, si, stage, onChange, roles, machineTypes, areas, roomText }: {
  doc: MasterDoc; si: number; stage: Stage; onChange: (s: Stage) => void; roles: string[]; machineTypes: string[]; areas: string[]; roomText: (o: string) => string;
}) {
  const earlier = doc.stages.slice(0, si).filter((s) => s.produces);
  // A stage it uses that is no longer an earlier one (removed, moved after it, or no longer producing): listed ticked,
  // so the author can untick it (the master check refuses it).
  const stale = stage.uses.filter((k) => !earlier.some((s) => s.key === k));
  return (
    <div className="stage-form">
      <h2>Stage settings</h2>
      <label>Name<input value={stage.name} onChange={(e) => onChange({ ...stage, name: e.target.value })} /></label>
      <div className="form-grid">
        <label>Kind<select value={stage.kind} onChange={(e) => { const kind = e.target.value as Stage['kind']; const { count: _, ...rest } = stage; onChange(kind === 'sub-batch' ? { ...rest, kind, count: stage.count ?? 2 } : { ...rest, kind }); }}>
          <option value="normal">Normal stage</option><option value="preparation">Preparation (e.g. binder solution)</option><option value="sub-batch">Sub-batches (done several times)</option></select></label>
        {/* TI-23, TI-28: an aseptic stage's steps are only for aseptic operators. */}
        <label className="check"><input type="checkbox" checked={!!stage.aseptic} onChange={(e) => { const { aseptic: _, ...rest } = stage; onChange(e.target.checked ? { ...rest, aseptic: true } : rest); }} />Aseptic stage (only aseptic operators)</label>
        {/* Engine change 3: results that come later (EM plates, BIs, bioburden) start after an earlier step and close before production signs. */}
        {stage.kind === 'preparation' && <label>Starts after (results that come later)
          <select value={stage.startsAfter ?? ''} onChange={(e) => { const { startsAfter: _, ...rest } = stage; onChange(e.target.value ? { ...rest, startsAfter: e.target.value } : rest); }}>
            <option value="">(any time: a preparation another stage uses)</option>
            {doc.stages.slice(0, si).flatMap((x) => x.steps.map((t) => <option key={`${x.key}/${t.key}`} value={`${x.key}/${t.key}`}>{x.name} › {stepTitle(doc, t)}</option>))}
            {/* Fix S5: a step no longer earlier in the master stays shown, named, so the author picks another one. */}
            {stage.startsAfter && !doc.stages.slice(0, si).some((x) => x.steps.some((t) => `${x.key}/${t.key}` === stage.startsAfter)) && <option value={stage.startsAfter}>{stepRefWords(doc, stage.startsAfter)}{stepRefWords(doc, stage.startsAfter).includes('(removed)') ? '' : ' (not an earlier stage)'}</option>}
          </select></label>}
        {stage.kind === 'sub-batch' && <label>Number of sub-batches<input type="number" min={2} max={50} value={stage.count ?? 2} onChange={(e) => onChange({ ...stage, count: Number(e.target.value) })} /></label>}
        <label>Responsible role<input list="roles" value={stage.role} onChange={(e) => onChange({ ...stage, role: e.target.value })} /></label>
        <datalist id="roles">{roles.map((r) => <option key={r} value={r} />)}</datalist>
      </div>
      {/* TI-11: the machines and rooms the floor is offered stand in these rooms (balances also in a dispensing area). */}
      <ChipSet label="Rooms this stage may run in (an area, or a room)" values={stage.roomTypes} options={areas} text={roomText} onChange={(roomTypes) => onChange({ ...stage, roomTypes })}
        empty="None chosen yet: choose the rooms (needed when the stage works machines or names a room)" />
      {/* A10 (fix round 21 Nov 2026): a product need not share another product's rooms. */}
      <p className="muted small">An area allows all its rooms; a room picked by its code allows only that room, so this product can have rooms of its own (a new room is added in master data first).</p>
      <ChipSet label="Allowed machine types" values={stage.machineTypes} options={machineTypes} onChange={(machineTypes) => onChange({ ...stage, machineTypes })} empty="Any machine type" />
      <fieldset className="checklist">
        <legend>Intermediate produced</legend>
        <label className="check"><input type="checkbox" checked={!!stage.produces} onChange={(e) => { const { produces: _, ...rest } = stage; onChange(e.target.checked ? { ...rest, produces: { name: '', holdHours: 24 } } : rest); }} />This stage produces an intermediate</label>
        {stage.produces && (
          <div className="form-grid">
            <label>Intermediate<input aria-label="Intermediate name" value={stage.produces.name} placeholder="e.g. dried granules" onChange={(e) => onChange({ ...stage, produces: { ...stage.produces!, name: e.target.value } })} /></label>
            <label>Hold time (hours)<input type="number" min={1} step="any" value={stage.produces.holdHours ?? ''}
              onChange={(e) => { const { holdHours: _, ...p } = stage.produces!; const h = Number(e.target.value); onChange({ ...stage, produces: e.target.value && h > 0 ? { ...p, holdHours: h } : p }); }} /></label>
            <label>Validated maximum hold (hours, if known)<input type="number" min={1} step="any" aria-label="Validated maximum hold" value={stage.produces.validatedMaxHours ?? ''}
              onChange={(e) => { const { validatedMaxHours: _, ...p } = stage.produces!; const h = Number(e.target.value); onChange({ ...stage, produces: h > 0 ? { ...p, validatedMaxHours: h } : p }); }} /></label>
          </div>
        )}
      </fieldset>
      {(earlier.length > 0 || stale.length > 0) && (
        <fieldset className="checklist">
          <legend>Uses the intermediate of</legend>
          {earlier.map((s) => (
            <label key={s.key} className="check"><input type="checkbox" checked={stage.uses.includes(s.key)}
              onChange={(e) => onChange({ ...stage, uses: e.target.checked ? [...stage.uses, s.key] : stage.uses.filter((k) => k !== s.key) })} />{s.name} ({s.produces!.name})</label>
          ))}
          {stale.map((k) => (
            <label key={`stale-${k}`} className="check"><input type="checkbox" checked onChange={() => onChange({ ...stage, uses: stage.uses.filter((x) => x !== k) })} />
              {doc.stages.find((s) => s.key === k)?.name ?? k} <span className="error small">(not an earlier stage with an intermediate: untick it)</span></label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
