import { useEffect, useRef, useState } from "react";
import {
  type Claim, type Group, type Reading, type Reply, type Visit,
  blank, claims, compare, comparisons, confidence, coverage, examples, gaps, grade,
  hasObservation, hasWork, lines, moves, positions, scenes, selectClaim, sense, toggle, voice,
  access, basis, continuity, highlight, preference, ready, remember, revisionLimit, visits,
} from "@lib/review/study";
import s from "@styles/Study.module.css";

const glyphs = {
  next: "M4 12h16m-7-7 7 7-7 7",
  prev: "M20 12H4m7-7-7 7 7 7",
  left: "m15 6-6 6 6 6",
  right: "m9 6 6 6-6 6",
  down: "m5 9 7 7 7-7",
  close: "m6 6 12 12M18 6 6 18",
  reset: "M4 11a8 8 0 1 1 2 7M4 5v6h6",
  check: "m5 12 4 4L19 6",
  book: "M12 6Q7 3 3 5v14q5-2 9 0 4-2 9 0V5q-4-2-9 1v13",
  list: "M8 6h12M8 12h12M8 18h12M3 6h1M3 12h1M3 18h1",
  note: "M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6M17 3a2.4 2.4 0 0 1 3 3l-9 9-4 1 1-4z",
  plus: "M5 12h14M12 5v14",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5M12 7.5v.2",
  flag: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
};
function Icon({ name, size = 17 }: { name: keyof typeof glyphs; size?: number }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={glyphs[name]}/></svg>;
}
function Brand() {
  return <div className={s.brand}>
    <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true" fill="currentColor">
      <path d="M2 9a6 6 0 0 1 6-6h12a6 6 0 0 1 6 6v1H14a7 7 0 0 0-7 7v3l-5 4z"/>
      <path d="M10 18a5 5 0 0 1 5-5h10a5 5 0 0 1 5 5v12l-5-4H15a5 5 0 0 1-5-5z" opacity=".65"/>
    </svg>
    Persona <span>Conversation review</span>
  </div>;
}

type Stage = "Replies" | "Compare" | "Overview";
const stages: Stage[] = ["Replies", "Compare", "Overview"];
type Panel = "browse" | "restart" | "guide" | "finish";
type ChoiceProps<T extends string> = {
  values: readonly T[]; active: T | null; select: (value: T) => void; label: string; compact?: boolean;
};
function Options<T extends string>({ values, active, select, label, compact }: ChoiceProps<T>) {
  return <div className={compact ? s.compact : s.scale} role="group" aria-label={label}>
    {values.map(value => <button key={value} type="button" aria-pressed={active === value}
      onClick={() => select(value)}>{value}</button>)}
  </div>;
}

function Certainty({ current, update, overall = false }: { overall?: boolean; current: Reading["confidence"]; update: (value: Reading["confidence"]) => void }) {
  return <div className={s.certainty}>
    <span>{overall ? "How sure about the comparison?" : "How sure about the voice?"}</span>
    <Options values={confidence} active={current} label={overall ? "Confidence in the comparison" : "Confidence in this voice judgment"} compact
      select={(value) => update(value === current ? null : value)}/>
  </div>;
}

function Note({ value, update, overall = false }: { value: string; update: (text: string) => void; overall?: boolean }) {
  return <div className={s.note}>
    <label htmlFor="observation">{overall ? "What influenced your comparison?" : "What feels right or off?"}
      <small>Optional</small>
    </label>
    <textarea id="observation" value={value} rows={2} maxLength={1200} autoComplete="off" spellCheck={false}
      placeholder={overall ? "You can explain a close call, a mixed set or a tie." : "Which words or details led you to that judgment?"}
      onFocus={ev => {
        const box = ev.currentTarget;
        if (box.getBoundingClientRect().bottom > window.innerHeight - 90)
          box.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
      }}
      onChange={ev => update(ev.target.value)}/>
    {value.length > 1050 && <small role="status">{1200 - value.length} characters left</small>}
  </div>;
}

const definitions: Record<Claim, string> = {
  "No factual claim": "No detail needs checking.",
  Supported: "The message or known details back it up.",
  "Not given": "It adds a detail you weren’t told.",
  "Assumes a shared past": "It treats a past event as shared without evidence.",
  Contradicted: "The message or known details say otherwise.",
  "Can’t tell": "You don’t have enough to assess the claim.",
};

function Details({ row, edit }: { row: Reply; edit: (patch: Partial<Reply>) => void }) {
  const [open, setOpen] = useState(false);
  const count = row.claims.length + row.moves.length + Number(!!row.knowledge) + Number(!!row.continuity);
  return <div className={s.facts}>
    <button type="button" className={s.reveal} aria-expanded={open} aria-controls="detail-check" onClick={() => setOpen(!open)}>
      <Icon name="flag"/><span>Context, facts &amp; assumptions</span>
      <small>{count ? count + (count === 1 ? " observation" : " observations") : "Optional"}</small>
      <Icon name="down"/>
    </button>
    <div id="detail-check" hidden={!open}>
      <p className={s.explain}>Use only the message and the known details. A suggestion alone doesn’t mean a plan was agreed.</p>
      <h3>Does the reply state or assume anything?</h3>
      <p className={s.explain}>If it makes several claims, choose all that fit. A detail can be missing without being false.</p>
      <div className={s.checks} role="group" aria-label="Evidence for factual claims">
        {claims.map(tag => <button key={tag} type="button" aria-pressed={row.claims.includes(tag)}
          onClick={() => edit({ claims: selectClaim(row.claims, tag) })}>
          <span className={s.box}>{row.claims.includes(tag) && <Icon name="check" size={15}/>}</span>
          <span>{tag}<small>{definitions[tag]}</small></span>
        </button>)}
      </div>
      <h3>Could Jo know this at this point?</h3>
      <Options label="Knowledge access" values={access} active={row.knowledge} compact
        select={v => edit({ knowledge: row.knowledge === v ? null : v })}/>
      <h3>Does it follow the earlier exchange?</h3>
      <Options label="Continuity" values={continuity} active={row.continuity} compact
        select={v => edit({ continuity: row.continuity === v ? null : v })}/>
      <h3>What else is it doing?</h3>
      <div className={s.moves} role="group" aria-label="What the reply does">
        {moves.map(tag => <button key={tag} type="button" aria-pressed={row.moves.includes(tag)}
          onClick={() => edit({ moves: toggle(row.moves, tag) })}>{tag}</button>)}
      </div>
    </div>
  </div>;
}

function Phrase({ text, row, edit }: { text: string; row: Reply; edit: (patch: Partial<Reply>) => void }) {
  const [marking, setMarking] = useState(false);
  const [anchor, setAnchor] = useState<number | null>(null);
  const range = row.phrase;
  function pick(n: number) {
    if (anchor === null) {
      setAnchor(n);
      edit({ phrase: [n, n] });
    } else {
      edit({ phrase: [Math.min(n, anchor), Math.max(n, anchor)] });
      setAnchor(null);
      setMarking(false);
    }
  }
  return <div className={s.phrase}>
    <button type="button" className={s.minor} aria-expanded={marking}
      onClick={() => { setMarking(!marking); setAnchor(null); }}>
      {range ? <>Marked <mark>{highlight(text, range)}</mark></> : "Mark a phrase"}
    </button>
    {range && <button type="button" className={s.minor} onClick={() => {
      edit({ phrase: null }); setAnchor(null); setMarking(false);
    }}>Clear mark</button>}
    {marking && <div role="group" aria-label="Mark words" className={s.wordPicker}>
      <p>{anchor === null ? "Choose the first word." : "Choose the last word, or tap the same word again."}</p>
      {text.split(" ").map((word, n) => <button type="button" key={n} onClick={() => pick(n)}
        aria-pressed={Boolean(range && n >= range[0] && n <= range[1])}>{word}</button>)}
    </div>}
  </div>;
}

function Basis({ row, edit }: { row: Reply; edit: (patch: Partial<Reply>) => void }) {
  return <div className={s.basis}>
    <p>What’s guiding you? <small>Optional</small></p>
    <div className={s.compact} role="group" aria-label="Basis of observation">
      {basis.map(v => <button type="button" key={v} aria-pressed={row.basis.includes(v)}
        onClick={() => edit({ basis: toggle(row.basis, v),
          preference: v === "My preference" ? null : row.preference })}>{v}</button>)}
    </div>
    {row.basis.includes("My preference") && <div className={s.certainty}>
      <span>How strong is your preference?</span>
      <Options label="Preference strength" values={preference} active={row.preference} compact
        select={v => edit({ preference: row.preference === v ? null : v })}/>
    </div>}
    {row.basis.includes("I remember, but can’t verify") && <p className={s.explain}>This stays a personal recollection.</p>}
  </div>;
}

function Revisions({ entries }: { entries: Visit[] }) {
  if (!entries.length) return null;
  return <details className={s.past}>
    <summary>Earlier notes in this tab ({entries.length})</summary>
    {entries.map(({ answer, revision, skipped, afterGrouping }) => <section key={revision}>
      <b>{revision === 1 ? "First pass" : "Revision " + revision}</b>
      {afterGrouping && <small> · After grouping</small>}
      {skipped ? <p>Skipped</p> : "voice" in answer ? <>
        <p>{[answer.voice, answer.sense, answer.knowledge, answer.continuity, ...answer.gaps,
          ...answer.basis, ...answer.claims, ...answer.moves].filter(Boolean).join(" · ")}</p>
        {answer.phrase && <mark>{highlight(entries[0].text, answer.phrase)}</mark>}
        {answer.preference && <p>Preference · {answer.preference}</p>}
        {answer.examples.length > 0 && <p>Examples · {answer.examples.map(i => i + 1).join(", ")}</p>}
      </> : <p>{answer.choice}</p>}
      {answer.confidence && <p>Confidence · {answer.confidence}</p>}
      {answer.note && <p>{answer.note}</p>}
    </section>)}
  </details>;
}

function Dialog({ title, close, children }: { title: string; close: () => void; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const target = dialog.current;
    target?.showModal();
    return () => { target?.close(); };
  }, []);
  return <dialog ref={dialog} className={s.dialog} aria-labelledby="study-dialog-title"
    onCancel={ev => { ev.preventDefault(); close(); }}>
    <div className={s.dialogHead}><h2 id="study-dialog-title">{title}</h2>
      <button type="button" className={s.icon} aria-label="Close" onClick={close}><Icon name="close" size={20}/></button>
    </div>
    {children}
  </dialog>;
}

function SummaryRow({ text, detail, skipped, open }: { text: string; detail: Reply; skipped: boolean; open: () => void }) {
  return <button type="button" className={s.summaryRow} onClick={open}>
    <span className={s.mainText}>{text}<Icon name="note" size={16}/></span>
    {skipped ? <span>Skipped</span> : <span className={s.resultLine}>
      <span>Voice <b>{detail.voice || "Unrated"}</b>{detail.confidence && " · " + detail.confidence}</span>
      <span>Fit <b>{detail.sense || "Unrated"}</b></span>
      <span>Facts <b>{detail.claims.join(", ") || "Unchecked"}</b></span>
    </span>}
    {detail.phrase && <span>Marked · <mark>{highlight(text, detail.phrase)}</mark></span>}
    {detail.basis.length > 0 && <span>{detail.basis.join(" · ")}{detail.preference && " · " + detail.preference}</span>}
    {(detail.knowledge || detail.continuity) && <span>{[detail.knowledge, detail.continuity].filter(Boolean).join(" · ")}</span>}
    {detail.gaps.length > 0 && <span>Uncertain · {detail.gaps.join(" · ")}</span>}
    {detail.moves.length > 0 && <span>{detail.moves.join(" · ")}</span>}
    {detail.examples.length > 0 && <span>Linked examples · {detail.examples.map(n => n + 1).join(", ")}</span>}
    {detail.note.trim() && <span className={s.annotation}>{detail.note}</span>}
  </button>;
}
export default function Study() {
  const [readings, setReadings] = useState(blank);
  const [log, setLog] = useState<Visit[]>([]);
  const [paused, setPaused] = useState(false);
  const [scene, setScene] = useState(0);
  const [index, setIndex] = useState(0);
  const [stage, setStage] = useState<Stage>("Replies");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [orig, setOrig] = useState<Stage | null>(null);
  const [showExamples, setShowExamples] = useState(false);
  const [done, setDone] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const scenario = scenes[scene];
  const options = lines(scenario);
  const reading = readings[scene];
  const row = reading.replies[index];
  const total = options.length;
  const counts = coverage(reading);
  const last = scene === scenes.length - 1;
  const open = readings.reduce((n, r) => n + coverage(r).open, 0);
  const hasData = readings.some(hasWork) || log.length > 0;
  const position = stage === "Compare" ? -1 : index;
  const previous = visits(log, scenario, position);
  const full = previous.length >= revisionLimit;
  const canCompare = ready(log, scenario);

  function keep(skip = false) {
    if (stage === "Overview" || full || (stage === "Replies" && !skip && !hasObservation(row) && !previous.length)) return;
    setLog(v => remember(v, scenario, position, reading, previous.length));
  }

  function change(patch: Partial<Reading>) {
    if (full) return;
    setReadings(prev => prev.map((v, n) => n === scene ? { ...v, ...patch } : v));
  }
  function edit(patch: Partial<Reply>) {
    if (full) return;
    setReadings(prev => prev.map((v, n) => n !== scene ? v : {
      ...v, replies: v.replies.map((r, i) => i === index ? { ...r, ...patch } : r),
    }));
  }
  function go(next: Stage, pos = index, which = scene, origin: Stage | null = null, skip = false) {
    if (next === "Compare" && !ready(log, scenes[which])) return;
    keep(skip);
    setPanel(null);
    setOrig(origin);
    setStage(next);
    setScene(which);
    setIndex(pos);
    setShowExamples(false);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    });
  }
  function discard(finish = false) {
    setReadings(blank());
    setLog([]);
    setPaused(false);
    setPanel(null);
    setDone(finish);
    setScene(0);
    setIndex(0);
    setOrig(null);
    setStage("Replies");
    setShowExamples(false);
  }
  function next() {
    if (orig) return go(orig, index, scene, null, true);
    if (stage === "Replies") return go(index === total - 1 ? "Overview" : "Replies", Math.min(total - 1, index + 1), scene, null, true);
    if (stage === "Compare") return go("Overview");
    return last ? setPanel("finish") : go("Replies", 0, scene + 1);
  }
  function back() {
    if (orig) return go(orig);
    if (stage === "Overview") return go("Replies", total - 1);
    if (stage === "Compare") return go("Replies", total - 1);
    if (index > 0) return go("Replies", index - 1);
    if (scene > 0) go("Overview", 0, scene - 1);
  }
  const nextText = orig ? "Back to " + (orig === "Compare" ? "comparison" : "overview")
    : stage === "Replies" ? !hasObservation(row) ? "Skip reply" : index === total - 1 ? "Review notes" : "Next reply"
    : stage === "Compare" ? (!reading.choice && !reading.note.trim() ? "Skip comparison" : "Review notes") : last ? "Finish practice" : "Next conversation";
  const skipped = (n: number) => !hasObservation(reading.replies[n]) && visits(log, scenario, n).length > 0;
  const first = stage === "Replies" && !index && !scene;
  const which = "Conversation " + (scene + 1) + " of " + scenes.length;
  const comparing = stage === "Compare";
  const judging = stage === "Replies";
  const dialogs: Record<Panel, string> = {
    browse: "All six replies", restart: "Clear your practice notes?", finish: "End this practice session?", guide: "How to review a reply",
  };

  return <main className={s.study}>
    <header className={s.top}>
      <div className={s.topInner}>
        <Brand/>
        <div className={s.actions}>
          <span className={s.private}>Practice<span> · This tab only</span></span>
          {!done && !paused && <button type="button" className={s.pause} onClick={() => {
            keep(); setPaused(true);
          }}>Pause</button>}
          {!done && <button type="button" onClick={() => setPanel("guide")} className={s.help} aria-label="Review guide">
            <Icon name="info"/><span>Guide</span>
          </button>}
          {!done && hasData && <button className={s.icon} type="button" onClick={() => setPanel("restart")} aria-label="Restart practice" title="Restart practice"><Icon name="reset"/></button>}
        </div>
      </div>
    </header>
    {paused ? <section className={s.end}>
      <h1>Practice paused</h1>
      <p>Your place and notes stay in this tab until you reload, close it or end practice.</p>
      <button type="button" className={s.primary} onClick={() => setPaused(false)}>Resume practice<Icon name="next"/></button>
    </section> : done ? <section className={s.end}>
      <h1 tabIndex={-1} ref={heading}>Practice complete</h1>
      <p>Your practice notes were cleared. Nothing was sent, saved or used for training.</p>
      <button type="button" className={s.primary} onClick={() => discard()}>Start again<Icon name="next"/></button>
    </section> :
    <div className={s.shell}>
      <aside className={s.context} aria-label="Conversation context">
        <div className={s.sceneNav}>
          <span>{which}</span>
          <div>
            <button type="button" disabled={!scene} aria-label="Previous conversation" onClick={() => go("Replies", 0, scene - 1)}><Icon name="left"/></button>
            <button type="button" disabled={last} aria-label="Next conversation in list" onClick={() => go("Replies", 0, scene + 1)}><Icon name="right"/></button>
          </div>
        </div>
        <section className={s.message}>
          <h2>Fictional conversation</h2>
          <div className={s.thread}>
            {scenario.history.map(([who, text], n) => <div key={n}><b>{who}</b><span>{text}</span></div>)}
          </div>
          <h2>Sam asks Jo</h2>
          <p>{scenario.message}</p>
        </section>
        <div className={s.background}>
          {scenario.facts.length ? <>
            <h3>In this scene</h3>
            {scenario.facts.map(fact => <p key={fact}>{fact}</p>)}
          </> : <p>No other facts were given.</p>}
        </div>
        <button className={s.mobileExamples} type="button" aria-expanded={showExamples} aria-controls="examples"
          onClick={() => setShowExamples(!showExamples)}>
          <Icon name="book" size={16}/>Earlier texts from Jo
          <span>{judging && row.examples.length ? row.examples.length + " cited" : examples.length}</span><Icon name="down" size={16}/>
        </button>
        <section className={s.examples} data-show={showExamples} id="examples">
          <h2><Icon name="book" size={17}/>Earlier texts from Jo</h2>
          <p className={s.explain}>Use these separate examples for tone and wording only.</p>
          {examples.map((pair, i) => <div key={i} className={s.example}>
            <div className={s.exampleBar}>
              <span>Example {i + 1}</span>
              {judging && <button type="button" aria-label={"Cite example " + (i + 1)} aria-pressed={row.examples.includes(i)}
                onClick={() => edit({ examples: toggle(row.examples, i) })}>
                <Icon name={row.examples.includes(i) ? "check" : "plus"} size={13}/>{row.examples.includes(i) ? "Cited" : "Cite"}
              </button>}
            </div>
            <p>{pair.incoming}</p>
            <p><strong>Jo</strong>{pair.reply}</p>
          </div>)}
        </section>
        <div className={s.fiction}>Fictional practice only. Keep private conversations out of your notes.</div>
      </aside>

      <div className={s.workspace}>
        <div className={s.navLine}>
          <nav className={s.tabs} aria-label="Review stages">
            {stages.map(name => <button key={name} type="button" disabled={name === "Compare" && !canCompare}
              title={name === "Compare" && !canCompare ? "Visit or skip each reply first" : undefined} aria-current={stage === name ? "step" : undefined} onClick={() => go(name)}>{name}</button>)}
          </nav>
          <button type="button" className={s.browse} onClick={() => setPanel("browse")} aria-label="Browse all replies">
            <Icon name="list"/><span>All replies</span>
          </button>
        </div>

        <div className={s.scene} key={scene + "/" + stage + "/" + index}>
          <fieldset className={s.inputs} disabled={stage !== "Overview" && full}>
          {judging ? <>
            <section className={s.active}>
              <div className={s.counter}>
                <span>Possible reply {index + 1} of {total}</span>
                <div className={s.ticks} aria-hidden="true">
                  {reading.replies.map((r, n) => <i data-current={n === index} data-annotated={hasObservation(r)} key={n}/>)}
                </div>
              </div>
              <h1 tabIndex={-1} ref={heading}>{options[index]}</h1>
              <p>One possible reply to Sam. Judge it on its own or skip it.</p>
              <Phrase text={options[index]} row={row} edit={edit}/>
            </section>
            <section className={s.question}>
              <h2>How much does this sound like Jo?</h2>
              <Options label="Voice fit" values={voice} active={row.voice} select={v => edit(grade(row, v))}/>
              {row.voice && row.voice !== "Can’t tell" && <Certainty current={row.confidence} update={value => edit({ confidence: value })}/>}
              {row.voice === "Can’t tell" && <div className={s.uncertainty}>
                <p>What makes it hard to tell? <small>Optional</small></p>
                <div role="group" aria-label="Reasons for uncertainty" className={s.compact}>
                  {gaps.map(gap => <button key={gap} type="button" aria-pressed={row.gaps.includes(gap)}
                    onClick={() => edit({ gaps: toggle(row.gaps, gap) })}>{gap}</button>)}
                </div>
              </div>}
            </section>
            <section className={s.question}>
              <h2>Does it fit the conversation?</h2>
              <Options label="Conversation fit" values={sense} active={row.sense} select={v => edit({ sense: row.sense === v ? null : v })}/>
            </section>
            <Note value={row.note} update={v => edit({ note: v })}/>
            <Basis row={row} edit={edit}/>
            <Details row={row} edit={edit}/>
          </> : comparing ? <>
            <section className={s.headline}>
              <div className={s.eyebrow}>Optional comparison</div>
              <h1 tabIndex={-1} ref={heading}>Which set sounds more like Jo?</h1>
              <p>These are the same six replies, now grouped. Use “Lean” for a close call or “Mixed” if neither set is consistently better.</p>
            </section>
            <div className={s.pair}>
              {(["A", "B"] as Group[]).map(group => <section key={group}>
                <h2>Set {group}</h2>
                {scenario.replies[group].map((text, slot) => {
                  const n = positions(scenario).findIndex(([g, j]) => g === group && j === slot);
                  return <button type="button" key={slot} onClick={() => go("Replies", n, scene, "Compare")}>
                    <span>{text}</span><Icon name="note" size={15}/>
                  </button>;
                })}
              </section>)}
            </div>
            <p className={s.lineHelp}>Revisit a reply to add a correction. Your first pass stays separate.</p>
            <div className={s.compareGrid} role="group" aria-label="Relative voice fit">
              {comparisons.map(v => <button type="button" key={v} aria-pressed={reading.choice === v} onClick={() => change(compare(reading, v))}>{v}</button>)}
            </div>
            {reading.choice && reading.choice !== "Can’t tell" && <Certainty overall current={reading.confidence} update={value => change({ confidence: value })}/>}
            <Note value={reading.note} update={v => change({ note: v })} overall/>
          </> : <>
            <section className={s.headline}>
              <div className={s.eyebrow}>{scenario.name}</div>
              <h1 tabIndex={-1} ref={heading}>Your observations</h1>
              <p>Open any reply to edit it. Missing and uncertain answers stay separate.</p>
            </section>
            <section className={s.summary}>
              <div className={s.audit} aria-label="Voice coverage">
                <span><b>{total - counts.voiceMissing - counts.voiceUnsure}</b> Voice ratings</span>
                <span><b>{counts.voiceUnsure}</b> Can’t tell</span>
                <span><b>{counts.voiceMissing}</b> Unrated</span>
              </div>
              <button type="button" disabled={!canCompare} className={s.compareReview} onClick={() => go("Compare", index, scene, "Overview")}>
                <span className={s.mainText}>Set comparison <Icon name="note" size={16}/></span>
                <span>{canCompare ? reading.choice || "Optional · Compare now" : "Visit or skip each reply first"}{reading.confidence && " · " + reading.confidence}</span>
                {reading.note.trim() && <span className={s.annotation}>{reading.note}</span>}
              </button>
              {options.map((text, n) => <SummaryRow key={n} text={text} detail={reading.replies[n]} skipped={skipped(n)} open={() => go("Replies", n, scene, "Overview")}/>)}
            </section>
          </>}
          </fieldset>
        </div>

        {stage !== "Overview" && <Revisions entries={previous}/>}
        {stage !== "Overview" && full && <p role="status">Practice history is full for this item. Its six entries are preserved in this tab.</p>}
        <div className={s.foot}>
          {orig ? <span className={s.footHint}>Edits stay on this page</span> : first
            ? <span className={s.footHint}>Rate as much as you like</span>
            : <button type="button" className={s.back} onClick={back}><Icon name="prev" size={16}/>Back</button>}

          <button type="button" className={s.primary} onClick={next}>{nextText}<Icon name="next" size={17}/></button>
        </div>
      </div>
    </div>}
    {panel && <Dialog title={dialogs[panel]} close={() => setPanel(null)}>
      {panel === "browse" ? <>
        <p>Each line answers the same message. Open any line to add or change your observations.</p>
        <div className={s.browser}>
          {options.map((text, n) => <button key={n} type="button" aria-current={judging && n === index ? "step" : undefined}
            onClick={() => go("Replies", n, scene, stage === "Replies" ? null : stage)}>
            <span className={s.ordinal}>{n + 1}</span>
            <span>{text}<small>{hasObservation(reading.replies[n]) ? "Has observations" : skipped(n) ? "Skipped" : "Unreviewed"}</small></span>
            <Icon name="right"/>
          </button>)}
        </div>
      </> : panel === "guide" ? <div className={s.guide}>
        <h3>One message, six possible answers</h3>
        <p>The replies are alternatives. They don’t follow one another. Judge as many as you want, in any order.</p>
        <h3>Separate voice from meaning</h3>
        <p>A reply can sound exactly like Jo and still miss the point. Rate those things separately. Cite an earlier text if it helps explain your judgment.</p>
        <p>“Plausible” means it could be Jo. If the reply could come from anyone and there’s too little to judge, choose “Can’t tell”. You can say what’s missing.</p>
        <h3>Check facts only when useful</h3>
        <p>“Let’s meet at noon” proposes a time. “We agreed on noon” assumes an agreement. When evidence is missing, leave it open or choose “Can’t tell”.</p>
        <h3>Close calls count</h3>
        <p>You might feel very sure that one set is only slightly closer. You can also say both fit, neither fits or the replies are mixed. Nothing picks a winner for you.</p>
        <h3>You control what you rate</h3>
        <p>Tap a selected answer again to clear it. “Can’t tell” records uncertainty. A blank stays unrated. All notes here disappear on reload or finish.</p>
      </div> : <>
        <p>{panel === "finish" && open > 0 ? open + (open === 1 ? " reply has" : " replies have") + " no observations. That’s fine. " : ""}
          This will clear your practice notes for both conversations. Nothing will be saved or submitted.</p>
        <div className={s.confirm}>
          <button type="button" className={s.back} onClick={() => setPanel(null)}>Keep reviewing</button>
          <button type="button" className={s.primary} onClick={() => discard(panel === "finish")}>{panel === "finish" ? "End practice" : "Clear notes"}</button>
        </div>
      </>}
    </Dialog>}
  </main>;
}
