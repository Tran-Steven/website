import Head from "next/head";
import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import styles from "@styles/Review.module.css";

type Voice = "" | "A" | "B" | "tie" | "insufficient";
type Basis = "" | "personal" | "references" | "both";
type Flag = "clear" | "history" | "conflict" | "assertion" | "proposal" | "uncertainty" | "unclear";
type Marks = [Flag[], Flag[], Flag[]];
type Row = { voice: Voice; basis: Basis; note: string; A: Marks; B: Marks };
type Answers = { schema: "voice-and-state-2"; packet: string; complete: boolean; items: Record<string, Row> };
type Situation = {
  id: string;
  history: { role?: string; name?: string; content: string }[];
  supplied_state: { facts: string[]; authority: string };
  A: [string, string, string];
  B: [string, string, string];
};
type Packet = { tag: string; references: Record<string, { context: string; turn: string }>; items: Situation[] };
type Receipt = { submission_sha256: string; submitted_at: string; packet_sha256: string };
type Delivery = "pending" | "published" | null;
type ReviewState = { packet?: Packet; draft: Answers | null; revision: number; savedAt: string | null; receipt: Receipt | null; delivery: Delivery; githubUrl: string | null };
type SubmissionResult = { receipt: Receipt; delivery: Delivery; githubUrl: string | null };
type SaveStatus = "saved" | "queued" | "saving" | "error" | "conflict";
type SubmissionPhase = "idle" | "confirm" | "sending" | "retry";

type Side = "A" | "B";
type Stage = "voice" | "reason" | "facts" | "summary";
type Step = { stage: Stage; position: number; reply: number };

const sides = ["A", "B"] as const;
const voiceOptions = [
  { value: "A", label: "Set A" }, { value: "B", label: "Set B" },
  { value: "tie", label: "Both fit equally" },
  { value: "insufficient", label: "I can’t tell" },
] as const;
const basisOptions: { value: Basis; label: string }[] = [
  { value: "personal", label: "I know her" },
  { value: "references", label: "The examples" },
  { value: "both", label: "Both" },
];
const details: { value: Flag; label: string; hint: string }[] = [
  { value: "proposal", label: "Suggests a plan", hint: "Offers an idea or an option." },
  { value: "uncertainty", label: "Checks or sounds unsure", hint: "Checks a detail or admits she isn’t sure." },
  { value: "history", label: "Invents a shared memory", hint: "Assumes they did something together before." },
  { value: "conflict", label: "Goes against a fact", hint: "Goes against the message or a listed fact." },
  { value: "assertion", label: "Assumes a new detail", hint: "States a new fact, habit or commitment without support." },
];

function emptyAnswers(packet: Packet): Answers {
  return {
    schema: "voice-and-state-2",
    packet: packet.tag,
    complete: false,
    items: Object.fromEntries(packet.items.map(({ id }) => [id, { voice: "", basis: "", note: "", A: [[], [], []], B: [[], [], []] }])),
  };
}

function fingerprint(answers: Answers): string {
  return JSON.stringify({
    schema: answers.schema,
    packet: answers.packet,
    complete: answers.complete,
    items: Object.keys(answers.items).sort().map((id) => {
      const row = answers.items[id];
      return [id, row.voice, row.basis, row.note, row.A.map((marks) => [...marks].sort()), row.B.map((marks) => [...marks].sort())];
    }),
  });
}

function voiceComplete(row: Row): boolean {
  return !!row.voice && (row.voice === "insufficient" || (!!row.basis && !!row.note.trim()));
}

function complete(row: Row): boolean {
  return voiceComplete(row) && [...row.A, ...row.B].every((marks) => marks.length > 0);
}

class RequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`/api/review/${path}`, {
      method,
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      throw new RequestError(response.status, typeof result?.error === "string" ? result.error : "The request could not be completed.");
    }
    return result as T;
  } finally {
    window.clearTimeout(timeout);
  }
}

function useReview() {
  const [page, setPage] = useState<"loading" | "login" | "editor" | "receipt" | "unavailable">("loading");
  const [packet, setPacket] = useState<Packet | null>(null);
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [delivery, setDelivery] = useState<Delivery>(null);
  const [githubUrl, setGithubUrl] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveMessage, setSaveMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [submission, setSubmission] = useState<SubmissionPhase>("idle");
  const answersRef = useRef<Answers | null>(null);
  const savedFingerprint = useRef("");
  const revision = useRef(0);
  const authenticated = useRef(false);
  const conflicted = useRef(false);
  const alive = useRef(true);
  const loadSequence = useRef(0);
  const busyRef = useRef(false);
  const submissionRef = useRef<SubmissionPhase>("idle");
  const pendingSubmission = useRef<{ answersRaw: string; revision: number } | null>(null);
  const inFlightSave = useRef<Promise<boolean> | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCount = useRef(0);
  const saveAction = useRef<() => Promise<boolean>>(async () => false);
  const loadAction = useRef<(preserve?: boolean) => Promise<boolean>>(async () => false);

  function dirty() {
    return !!answersRef.current && fingerprint(answersRef.current) !== savedFingerprint.current;
  }

  function clearTimer() {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    saveTimer.current = null;
  }

  function changeSubmission(next: SubmissionPhase) {
    submissionRef.current = next;
    setSubmission(next);
  }

  function changeBusy(next: boolean) {
    busyRef.current = next;
    setBusy(next);
  }

  function queueSave(delay = 1200) {
    clearTimer();
    if (!alive.current || !authenticated.current || conflicted.current || pendingSubmission.current || !dirty()) return;
    saveTimer.current = setTimeout(() => { void saveAction.current(); }, delay);
  }

  function expireSession(message: string) {
    authenticated.current = false;
    clearTimer();
    setPage("login");
    setError(message);
  }

  function acceptReceipt(result: SubmissionResult) {
    if (!result?.receipt || !/^[a-f0-9]{64}$/.test(result.receipt.submission_sha256) || !/^[a-f0-9]{64}$/.test(result.receipt.packet_sha256) || !Number.isFinite(Date.parse(result.receipt.submitted_at))) {
      throw new Error("The submission receipt could not be confirmed.");
    }
    clearTimer();
    pendingSubmission.current = null;
    answersRef.current = null;
    savedFingerprint.current = "";
    conflicted.current = false;
    setAnswers(null);
    setPacket(null);
    setReceipt(result.receipt);
    setDelivery(result.delivery);
    setGithubUrl(result.githubUrl);
    changeSubmission("idle");
    setError("");
    setSaveMessage("");
    setSaveStatus("saved");
    setPage("receipt");
  }

  function markConflict() {
    clearTimer();
    conflicted.current = true;
    setSaveStatus("conflict");
    setSaveMessage("The saved review changed in another session. Your answers are still on this page. Reload the saved review before continuing.");
  }

  function markSaved(snapshot: Answers, result: { revision: number; savedAt: string | null }) {
    if (!result || !Number.isSafeInteger(result.revision) || result.revision < 0 || !result.savedAt || !Number.isFinite(Date.parse(result.savedAt))) {
      throw new Error("The saved draft could not be confirmed.");
    }
    revision.current = result.revision;
    savedFingerprint.current = fingerprint(snapshot);
    retryCount.current = 0;
    setSavedAt(result.savedAt);
    setSaveMessage("");
    setSaveStatus(dirty() ? "queued" : "saved");
    if (dirty()) queueSave();
  }

  async function saveDraft(): Promise<boolean> {
    clearTimer();
    if (inFlightSave.current) {
      const successful = await inFlightSave.current;
      if (!successful || !alive.current) return false;
      return dirty() ? saveDraft() : true;
    }
    if (!authenticated.current || conflicted.current || pendingSubmission.current) return false;
    if (!answersRef.current || !dirty()) return true;
    const snapshot = answersRef.current;
    setSaveStatus("saving");
    const operation = (async () => {
      try {
        const result = await request<{ revision: number; savedAt: string }>("draft", "PUT", { answers: snapshot, revision: revision.current });
        if (!alive.current) return false;
        markSaved(snapshot, result);
        return true;
      } catch (failure) {
        if (!alive.current) return false;
        if (failure instanceof RequestError && failure.status === 401) {
          setSaveStatus("error");
          setSaveMessage("Your latest answers have not been saved.");
          expireSession("Your session expired. Your answers are still open on this page. Sign in again to continue.");
        } else if (failure instanceof RequestError && failure.status === 409) {
          try {
            const current = await request<ReviewState>("state");
            if (!alive.current) return false;
            if (current.receipt) {
              acceptReceipt({ receipt: current.receipt, delivery: current.delivery, githubUrl: current.githubUrl });
              return true;
            }
            if (current.draft && fingerprint(current.draft) === fingerprint(snapshot)) {
              markSaved(snapshot, current);
              return true;
            }
          } catch (recoveryFailure) {
            if (recoveryFailure instanceof RequestError && recoveryFailure.status === 401) {
              expireSession("Your session expired. Your answers are still open on this page. Sign in again to continue.");
              return false;
            }
          }
          markConflict();
        } else {
          setSaveStatus("error");
          const delays = [2000, 5000, 10000];
          const delay = delays[retryCount.current];
          if (delay !== undefined && authenticated.current) {
            retryCount.current += 1;
            setSaveMessage(`Your latest answers are not saved. Retrying automatically (${retryCount.current} of ${delays.length}). Keep this page open.`);
            queueSave(delay);
          } else {
            setSaveMessage("Your latest answers are not saved. Keep this page open and retry when your connection is available.");
          }
        }
        return false;
      }
    })();
    inFlightSave.current = operation;
    try {
      return await operation;
    } finally {
      inFlightSave.current = null;
    }
  }

  saveAction.current = saveDraft;

  async function loadState(preserve = true): Promise<boolean> {
    const sequence = ++loadSequence.current;
    try {
      const result = await request<ReviewState>("state");
      if (!alive.current || sequence !== loadSequence.current) return false;
      authenticated.current = true;
      if (result.receipt) {
        acceptReceipt({ receipt: result.receipt, delivery: result.delivery, githubUrl: result.githubUrl });
        return true;
      }
      if (!result.packet || !result.packet.items.length) throw new Error("Review unavailable");
      const remote = result.draft || emptyAnswers(result.packet);
      const remoteFingerprint = fingerprint(remote);
      if (preserve && answersRef.current) {
        if (answersRef.current.packet !== remote.packet || (remoteFingerprint !== savedFingerprint.current && remoteFingerprint !== fingerprint(answersRef.current))) {
          markConflict();
        } else {
          revision.current = result.revision;
          savedFingerprint.current = remoteFingerprint;
          conflicted.current = false;
          retryCount.current = 0;
          setSavedAt(result.savedAt);
          setSaveStatus(dirty() ? "queued" : "saved");
          setSaveMessage("");
          if (dirty()) queueSave();
        }
      } else {
        clearTimer();
        answersRef.current = remote;
        savedFingerprint.current = remoteFingerprint;
        revision.current = result.revision;
        conflicted.current = false;
        pendingSubmission.current = null;
        retryCount.current = 0;
        setPacket(result.packet);
        setAnswers(remote);
        setSavedAt(result.savedAt);
        setSaveStatus("saved");
        setSaveMessage("");
        changeSubmission("idle");
      }
      setError("");
      setPage("editor");
      return true;
    } catch (failure) {
      if (!alive.current || sequence !== loadSequence.current) return false;
      if (failure instanceof RequestError && failure.status === 401) {
        expireSession(answersRef.current ? "Sign in again to reconnect. Your answers are still open on this page." : "");
      } else if (answersRef.current || receipt) {
        setError("We could not check the saved review. Your current answers have been kept. Please retry.");
      } else {
        setPage("unavailable");
        setError(failure instanceof RequestError && failure.status === 503 ? "This private review is not available yet. Please try this link again later." : "We could not open the private review. Check your connection and try again.");
      }
      return false;
    }
  }

  loadAction.current = loadState;

  useEffect(() => {
    alive.current = true;
    void loadAction.current(false);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty() || pendingSubmission.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      alive.current = false;
      loadSequence.current += 1;
      clearTimer();
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);

  function updateRow(id: string, change: (row: Row) => Row) {
    if (!answersRef.current || busyRef.current || submissionRef.current !== "idle") return;
    const next = { ...answersRef.current, items: { ...answersRef.current.items, [id]: change(answersRef.current.items[id]) } };
    answersRef.current = next;
    setAnswers(next);
    retryCount.current = 0;
    if (!conflicted.current) {
      setSaveStatus(dirty() ? "queued" : "saved");
      setSaveMessage("");
      queueSave();
    }
  }

  async function login(password: string) {
    if (busyRef.current) return;
    changeBusy(true);
    setError("");
    try {
      await request("login", "POST", { password });
      await loadState(true);
    } catch (failure) {
      setError(failure instanceof RequestError && failure.status === 401 ? "That password was not accepted. Please try again." : failure instanceof RequestError && failure.status === 429 ? "Too many sign-in attempts. Please wait a little before trying again." : "We could not sign you in. Please try again.");
    } finally {
      changeBusy(false);
    }
  }

  async function refresh(discard = false) {
    if (busyRef.current || submissionRef.current === "sending") return;
    if (discard && !window.confirm("Replace the answers on this page with the latest saved review? Any unsaved changes on this page will be discarded.")) return;
    changeBusy(true);
    clearTimer();
    if (inFlightSave.current) await inFlightSave.current;
    await loadState(!discard);
    changeBusy(false);
  }

  async function logout() {
    if (busyRef.current || submissionRef.current !== "idle") return;
    changeBusy(true);
    if (answersRef.current && !(await saveDraft())) {
      setError("Your latest answers have not been saved. Retry saving before signing out.");
      changeBusy(false);
      return;
    }
    const finishLogout = () => {
      clearTimer();
      authenticated.current = false;
      answersRef.current = null;
      savedFingerprint.current = "";
      setPacket(null);
      setAnswers(null);
      setReceipt(null);
      setError("");
      setPage("login");
    };
    try {
      await request("logout", "POST", {});
      finishLogout();
    } catch (failure) {
      if (failure instanceof RequestError && failure.status === 401) finishLogout();
      else setError("We could not sign you out. Please try again.");
    } finally {
      changeBusy(false);
    }
  }

  function confirm() {
    if (!answersRef.current || !Object.values(answersRef.current.items).every(complete) || conflicted.current || busyRef.current) return;
    setError("");
    changeSubmission("confirm");
  }

  async function sendSubmission() {
    if (!pendingSubmission.current) return;
    changeSubmission("sending");
    setError("");
    try {
      const result = await request<SubmissionResult>("submit", "POST", pendingSubmission.current);
      acceptReceipt(result);
    } catch (failure) {
      changeSubmission("retry");
      if (failure instanceof RequestError && failure.status === 401) {
        expireSession("Sign in again to check your submission. Your answers are still open and will be sent unchanged if you retry.");
      } else if (failure instanceof RequestError && failure.status === 409) {
        markConflict();
        setError("We could not confirm this submission because the saved review changed. Check its status before continuing.");
      } else {
        setError("We could not confirm your submission. Your answers remain locked on this page. Check its status or retry the same submission.");
      }
    }
  }

  async function submit() {
    if (submissionRef.current !== "confirm" || busyRef.current) return;
    changeSubmission("sending");
    setError("");
    const saved = await saveDraft();
    if (!answersRef.current) return;
    if (!saved) {
      changeSubmission("confirm");
      if (authenticated.current) setError("Your review has not been submitted. Save your latest answers before confirming.");
      return;
    }
    pendingSubmission.current = { answersRaw: JSON.stringify({ ...answersRef.current, complete: true }), revision: revision.current };
    clearTimer();
    await sendSubmission();
  }

  async function publish() {
    if (busyRef.current) return;
    changeBusy(true);
    setError("");
    try {
      const result = await request<SubmissionResult>("publish", "POST", {});
      acceptReceipt(result);
    } catch (failure) {
      if (failure instanceof RequestError && failure.status === 401) expireSession("Sign in again to check delivery of your recorded submission.");
      else setError("Your submission is recorded. Delivery could not be completed yet; please retry.");
    } finally {
      changeBusy(false);
    }
  }

  return {
    page, packet, answers, receipt, delivery, githubUrl, savedAt, saveStatus, saveMessage, error, busy, submission,
    locked: busy || submission !== "idle",
    updateRow, login, logout, refresh, confirm, submit, publish,
    cancelConfirmation: () => { if (submissionRef.current === "confirm") { changeSubmission("idle"); setError(""); } },
    retrySubmission: () => { if (!busyRef.current && submissionRef.current === "retry" && !conflicted.current) void sendSubmission(); },
    retrySave: () => { retryCount.current = 0; void saveDraft(); },
  };
}


function step(stage: Stage, position: number, reply = 0): Step {
  return { stage, position, reply };
}

function remaining(row: Row, position: number): Step {
  if (!row.voice) return step("voice", position);
  if (!voiceComplete(row)) return step("reason", position);
  const next = [...row.A, ...row.B].findIndex((marks) => marks.length === 0);
  return next === -1 ? step("summary", position) : step("facts", position, next);
}

function firstOpen(packet: Packet, answers: Answers, from = 0): Step {
  for (let offset = 0; offset < packet.items.length; offset++) {
    const i = (from + offset) % packet.items.length;
    const next = remaining(answers.items[packet.items[i].id], i);
    if (next.stage !== "summary") return next;
  }
  return step("summary", 0);
}

function withVoice(row: Row, choice: Voice): Row {
  return { ...row, voice: choice, basis: choice === "insufficient" ? "" : row.basis };
}

function withFlag(row: Row, ordinal: number, flag: Flag): Row {
  const side: Side = ordinal < 3 ? "A" : "B";
  const slot = ordinal % 3;
  const previous = row[side][slot];
  const next = flag === "clear" || flag === "unclear" ? [flag] :
    previous.includes(flag) ? previous.filter((mark) => mark !== flag) :
    [...previous.filter((mark) => mark !== "clear" && mark !== "unclear"), flag];
  return { ...row, [side]: row[side].map((tags, i) => i === slot ? next : tags) as Marks };
}

// An explicit example points at a specific reply in this same blinded row.
// Never infer a rationale, quote the conversation or overwrite typed feedback.
function splitNote(note: string) {
  const mark = note.match(/^(\[Set [AB] · Reply [123]\])(?:\n|$)/);
  const marker = mark ? mark[1] : "";
  const typed = mark ? note.slice(mark[0].length) : note;
  return { marker, typed, limit: marker ? 800 - marker.length - 1 : 800 };
}

function changeNote(note: string, typed: string) {
  const { marker, limit } = splitNote(note);
  if (typed.length > limit) return note;
  return marker && typed ? marker + "\n" + typed : marker || typed;
}

function cite(note: string, reference: string): string {
  if (!/^[AB][123]$/.test(reference)) return note;
  const marker = "[Set " + reference[0] + " · Reply " + reference[1] + "]";
  const { marker: existing, typed } = splitNote(note);
  if (existing === marker) return typed;
  const next = marker + (typed ? "\n" + typed : "");
  return next.length <= 800 ? next : note;
}

function exampleSelected(note: string, reference: string): boolean {
  const marker = "[Set " + reference[0] + " · Reply " + reference[1] + "]";
  return note === marker || note.startsWith(marker + "\n");
}

function demoAllowed(build: string | undefined, host: string, query: string) {
  const mode = new URLSearchParams(query).get("practice");
  return build === "1" && /^(?:deploy-preview-\d+|[a-f0-9]{24})--cozy-licorice-364ca4\.netlify\.app$/.test(host)
    && (mode === "1" || mode === "quick");
}

type SymbolName = "arrow" | "back" | "check" | "lock" | "book" | "spark" | "list" | "dot" | "undo" | "help" | "close" | "down" | "pen";
const glyphs: Record<SymbolName, string> = {
  arrow: "M4 12h16m-7-7 7 7-7 7",
  back: "M20 12H4m7-7-7 7 7 7",
  check: "m5 12 4 4L19 6",
  lock: "M7 10V7a5 5 0 0110 0v3M6 10h12a2 2 0 012 2v7a2 2 0 01-2 2H6a2 2 0 01-2-2v-7a2 2 0 012-2Zm6 5v1",
  book: "M12 6C9 4 6 4 2 5v14c4-1 7-1 10 1 3-2 6-2 10-1V5c-4-1-7-1-10 1Zm0 0v14",
  spark: "M10 3c0 6 3 9 8 9-5 0-8 3-8 9 0-6-3-9-8-9 5 0 8-3 8-9Zm9-1v6m3-3h-6",
  list: "M9 6h12M9 12h12M9 18h12M3 6h1m-1 6h1m-1 6h1",
  dot: "M12 3a9 9 0 110 18 9 9 0 010-18Z",
  undo: "M8 5 3 10l5 5M3 10h10c4 0 7 2 7 7v1",
  help: "M12 3a9 9 0 110 18 9 9 0 010-18Zm-3 7c0-4 6-4 6-1 0 3-3 2-3 5m0 3v.1",
  close: "M6 6l12 12m0-12L6 18",
  down: "m6 9 6 6 6-6",
  pen: "M4 20h4L21 7l-4-4L4 16v4Zm10-14 4 4",
};
function Icon({ name, size = 18 }: { name: SymbolName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" focusable="false" aria-hidden="true"><path d={glyphs[name]} /></svg>;
}

function Mark({ finish = false }: { finish?: boolean }) {
  return <svg aria-hidden="true" className={styles.mark} viewBox="0 0 66 60" fill="none">
    <g stroke="#29213f" strokeWidth="2.5" strokeLinejoin="round">
      <path fill="#ffc86c" d="M38 16c15 0 25 8 25 19 0 7-3 12-9 15l2 7-12-5C29 54 16 47 16 35c0-11 9-19 22-19Z" />
      <g className={styles.bubble}>
        <path fill="#b6a5ff" d="M26 5C12 5 3 13 3 24c0 6 3 11 9 15l-2 9 11-6c15 2 29-5 29-18C50 13 40 5 26 5Z" />
        {finish ? <path d="m17 24 6 6 12-13" strokeWidth="3.4" strokeLinecap="round"/> :
          <g fill="#29213f" stroke="none">
            <ellipse cx="19" cy="21" rx="2" ry="3"/><ellipse cx="33" cy="21" rx="2" ry="3"/>
            <path d="M20 28Q26 35 32 28" stroke="#29213f" strokeWidth="2.4" fill="none" strokeLinecap="round"/>
          </g>}
      </g>
    </g>
    <path d="M55 1c0 6 2 9 8 9-6 0-8 3-8 9 0-6-2-9-8-9 6 0 8-3 8-9Z" fill="#6a48df" />
  </svg>;
}

function Frame({ children, right, demo = false }: { children: ReactNode; right?: ReactNode; demo?: boolean }) {
  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><Mark/>Reply check</div>
      {demo ? <span className={styles.practice}><Icon name="spark" size={15}/>Practice · No saves</span> : null}
      {right}
    </header>
    {children}
  </main>;
}

function Context({ item, showFacts = false }: { item: Situation; showFacts?: boolean }) {
  const facts = item.supplied_state.facts;
  return <div className={styles.context}>
    <div className={styles.contextHead}><span className={styles.pip}/>Incoming text</div>
    {item.history.map((turn, i) => <p key={i} className={styles.incoming}>
      {(turn.name || (item.history.length > 1 && turn.role)) && <strong>{turn.name || turn.role} · </strong>}{turn.content}
    </p>)}
    {showFacts && <div className={styles.known}>
      {facts.length > 0 ? <><h3>What you know</h3><ul>{facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul></>
        : <p><strong>No extra facts.</strong> The message is all you have.</p>}
      {item.supplied_state.authority && <p className={styles.rule}>{item.supplied_state.authority}</p>}
    </div>}
  </div>;
}

function Examples({ packet, demo }: { packet: Packet; demo: boolean }) {
  return <details className={styles.examples}>
    <summary><Icon name="book" size={17}/>{demo ? "See how Jo texts" : "See how she texts"}<Icon name="down" size={16}/></summary>
    <div className={styles.examplesOpen}>
      <p>{demo ? "These are fictional examples for practice." : "These are real examples. Some overlap."} Use them for tone and wording only.</p>
      {Object.values(packet.references).map((example, i) => <div className={styles.example} key={i}>
        <p>{example.context}</p><p>{example.turn}</p>
      </div>)}
    </div>
  </details>;
}

type FlowProps = {
  packet: Packet;
  answers: Answers;
  update: (id: string, edit: (previous: Row) => Row) => void;
  demo?: boolean;
  locked?: boolean;
  finish: ReactNode;
};

function ReviewFlow({ packet, answers, update, demo = false, locked = false, finish }: FlowProps) {
  const [cursor, setCursor] = useState<Step>(() => firstOpen(packet, answers));
  const [returnTo, setReturnTo] = useState<Step | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const lastClick = useRef<{ mark: Flag; at: number } | null>(null);
  const { stage, position, reply } = cursor;
  const item = packet.items[position];
  const row = answers.items[item.id];
  const count = packet.items.length;
  const allDone = packet.items.every(({ id }) => complete(answers.items[id]));
  const side = sides[reply < 3 ? 0 : 1];
  const marks = row[side][reply % 3];
  const marked = [...row.A, ...row.B].filter((tags) => tags.length > 0).length;
  const inFacts = stage === "facts";
  const inReason = stage === "reason";
  const note = splitNote(row.note);
  const noteExpanded = showNote || !!note.typed;
  const doneHere = voiceComplete(row) ? 1 + marked : marked;

  function go(destination: Step) {
    if (locked) return;
    setDetailsOpen(false);
    setShowNote(false);
    if (destination.stage !== "summary") setReturnTo(null);
    setCursor(destination);
    requestAnimationFrame(() => {
      title.current?.focus({ preventScroll: true });
      if (!inFacts || destination.stage !== "facts" || destination.position !== position || window.innerWidth <= 760) {
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
      }
    });
  }

  function overview() {
    setReturnTo(cursor);
    go(step("summary", position));
  }

  function edit(change: (previous: Row) => Row) { update(item.id, change); }

  function chooseVoice(value: Voice) {
    edit((previous) => withVoice(previous, value));
    go(step(value === "insufficient" ? "facts" : "reason", position));
  }

  function forward(replacement?: Row) {
    const next = reply + 1;
    if (next < 6) { go(step("facts", position, next)); return; }
    const updated = replacement ? { ...answers, items: { ...answers.items, [item.id]: replacement } } : answers;
    go(firstOpen(packet, updated, position + 1));
  }

  function quick(mark: "clear" | "unclear", doubleClick: boolean) {
    // A second tap belongs to the card that just left the screen.
    const last = lastClick.current;
    if (locked || (last?.mark === mark && (doubleClick || Date.now() - last.at < 240))) return;
    lastClick.current = { mark, at: Date.now() };
    const answer = withFlag(row, reply, mark);
    edit((previous) => withFlag(previous, reply, mark));
    forward(answer);
  }

  function back() {
    if (inFacts && reply > 0) go(step("facts", position, reply - 1));
    else if (inFacts && row.voice && row.voice !== "insufficient") go(step("reason", position));
    else if (inFacts || inReason) go(step("voice", position));
    else if (position > 0) go(step("facts", position - 1, 5));
  }

  function openItem(index: number) {
    const current = answers.items[packet.items[index].id];
    go(complete(current) ? step("voice", index) : remaining(current, index));
  }

  const prompt = stage === "voice" ? (demo ? "Which sounds more like Jo?" : "Which sounds more like her?") :
    inReason ? "What tipped you off?" : inFacts ? "What does this reply do?" :
    allDone ? "Ready to finish?" : "Your progress";

  return <div className={styles.workspace} data-stage={stage}>
    <div className={styles.rail}>
      <button className={styles.overview} type="button" disabled={locked || stage === "summary"} onClick={overview}>
        <Icon name="list" size={17}/>{stage === "summary" ? "All situations" : "Situation " + (position + 1) + " of " + count}
      </button>
      <div className={styles.segments} aria-label="Review progress" role="group">
        {packet.items.map(({ id }, i) => {
          const r = answers.items[id];
          const units = (voiceComplete(r) ? 1 : 0) + [...r.A, ...r.B].filter((m) => m.length > 0).length;
          return <button type="button" key={id} aria-label={"Situation " + (i + 1) + (complete(r) ? ", complete" : ", incomplete")}
            aria-current={position === i && stage !== "summary" ? "step" : undefined} disabled={locked} onClick={() => openItem(i)}>
            <span><i style={{ width: (units * 100 / 7) + "%" }} /></span>
          </button>;
        })}
      </div>
      {stage !== "summary" && <span className={styles.phaseName}>{inFacts ? "Details · " + (reply + 1) + " / 6" : inReason ? "Your example" : "Voice"}</span>}
    </div>
    <div className={styles.scene} key={stage + "-" + position}>
      <div className={styles.intro}>
        <h1 tabIndex={-1} ref={title}>{prompt}</h1>
        {stage === "voice" && <p>Both sets answer <strong>one text.</strong> Each line is a separate way {demo ? "Jo" : "she"} might reply.</p>}
        {inReason && <p>You chose <strong>{voiceOptions.find((o) => o.value === row.voice)?.label}</strong>. Tap the line that stood out or write a few words.</p>}
        {inFacts && <p>Use only the message and any facts shown here.</p>}
        {stage === "summary" && <p>{allDone ? "You can still change any answer." : "Pick up where you left off or revisit a situation."}</p>}
      </div>

      {!inFacts && stage !== "summary" && <>
        <div className={styles.anchor}>
          {inReason ? <span className={styles.reasonText}>What helped you decide?</span> : <Context item={item}/>}
          <Examples packet={packet} demo={demo}/>
        </div>
        {inReason && <fieldset className={styles.basis} disabled={locked}>
          <legend className={styles.srOnly}>What helped you decide?</legend>
          <div className={styles.choiceRow}>
            {basisOptions.map(({ value, label }) => <button type="button" key={value}
              aria-pressed={row.basis === value} onClick={() => edit((prev) => ({ ...prev, basis: value }))}>
              {row.basis === value && <Icon name="check" size={16}/>}{label}</button>)}
          </div>
        </fieldset>}
        {!inReason && <p className={styles.caption}>Go by her wording and rhythm, even if you prefer a different answer.</p>}
        <div className={styles.pair}>
          {sides.map((group) => <section className={styles.deck} key={group} aria-label={"Set " + group} data-picked={row.voice === group && !inReason}>
            <div className={styles.deckHead}>
              <h2><span>Set {group}</span></h2>
            </div>
            <div className={styles.variants}>
              {item[group].map((text, i) => {
                const id = group + (i + 1);
                const chosen = exampleSelected(row.note, id);
                const body = <><span className={styles.tag}><span className={styles.srOnly}>Set {group} reply </span>{i + 1}</span><span className={styles.words}>{text}</span></>;
                return <div key={id} className={styles.variant}>
                  {i > 0 && <span className={styles.or} aria-hidden="true">or</span>}
                  {inReason ? <button type="button" className={styles.lineButton}
                    disabled={locked || (!chosen && cite(row.note, id) === row.note)}
                    aria-pressed={chosen} onClick={() => edit((prev) => ({ ...prev, note: cite(prev.note, id) }))}>
                    {body}<Icon name={chosen ? "check" : "dot"} size={17}/></button>
                    : <div className={styles.line}>{body}</div>}
                </div>;
              })}
            </div>
            {!inReason && <button className={styles.choose} type="button" disabled={locked} aria-pressed={row.voice === group} onClick={() => chooseVoice(group)}>
              Choose set {group}<Icon name="arrow"/></button>}
          </section>)}
        </div>

        {stage === "voice" ? <>
          <div className={styles.otherChoices}>
            <button type="button" disabled={locked} aria-pressed={row.voice === "tie"} onClick={() => chooseVoice("tie")}>Both fit equally</button>
            <button type="button" disabled={locked} aria-pressed={row.voice === "insufficient"} onClick={() => chooseVoice("insufficient")}>I can’t tell</button>
          </div>
          <p className={styles.helper}>Pick a tie only when both sound like her.</p>
        </> : <div className={styles.noteBox}>
          {!noteExpanded && <button type="button" className={styles.hintButton} disabled={locked} onClick={() => setShowNote(true)}>
            <Icon name="pen" size={16}/>{row.note.trim() ? "Add a note (optional)" : "Write a note instead"}
          </button>}
          {noteExpanded && <>
            <label htmlFor="review-note">What stood out? <span>{note.limit - note.typed.length < 60 ? (note.limit - note.typed.length) + " characters left" : "A few words are enough"}</span></label>
            <textarea className={styles.note} id="review-note" rows={2} maxLength={note.limit} disabled={locked}
              value={note.typed} onChange={(ev) => { const value = ev.target.value; edit((prev) => ({ ...prev, note: changeNote(prev.note, value) })); }}
              placeholder="A phrase, a habit, the way she jokes…" />
          </>}
        </div>}
      </>}

      {inFacts && <div className={styles.detailGrid}>
        <section className={styles.focus}>
          <Context item={item} showFacts/>
          <div key={reply} className={styles.reply} aria-live="polite" aria-atomic="true">
            <span>Set {side} · Reply {reply % 3 + 1}</span>
            <p>{item[side][reply % 3]}</p>
          </div>
          <nav className={styles.tracker} aria-label="Go to a reply">
            {sides.map((group, g) => <div key={group}><span><span>Set </span>{group}</span>
              {row[group].map((answer, i) => <button key={i} type="button"
                aria-label={"Set " + group + " reply " + (i + 1) + (answer.length ? ", answered" : ", unanswered")}
                aria-current={reply === g * 3 + i ? "step" : undefined}
                disabled={locked} data-done={answer.length > 0} onClick={() => go(step("facts", position, g * 3 + i))}>
                {answer.length > 0 && reply !== g * 3 + i ? <Icon name="check" size={16}/> : i + 1}
              </button>)}</div>)}
          </nav>
          <div className={styles.tally} role="status">{marked} of 6 checked</div>
          {row.voice === "insufficient" && <details className={styles.optionalNote}>
            <summary>Optional note about voice</summary>
            <textarea className={styles.note} aria-label="Optional note about voice" maxLength={800} rows={2} value={row.note} disabled={locked}
              onChange={(ev) => { const note = ev.target.value; edit((prev) => ({ ...prev, note })); }}/>
          </details>}
        </section>

        <section className={styles.board} aria-label="Choose what you noticed">
          <div className={styles.boardHead}><h2>Quick answer</h2><span>Tap to continue</span></div>
          <div className={styles.quick}>
            <button type="button" disabled={locked} aria-pressed={marks.includes("clear")}
              onClick={(ev) => quick("clear", ev.detail > 1)}>
              <span>None of these<small>Nothing below fits</small></span><Icon name="arrow"/></button>
            <button type="button" disabled={locked} aria-pressed={marks.includes("unclear")}
              onClick={(ev) => quick("unclear", ev.detail > 1)}>
              <span>I can’t tell<small>No need to guess</small></span><Icon name="arrow"/></button>
          </div>
          <div className={styles.boardHead}>
            <h2>Or mark what fits</h2><span>Choose any that apply</span>
          </div>
          <div className={styles.detailList}>
            {details.map((d) => <button type="button" key={d.value} disabled={locked}
              aria-pressed={marks.includes(d.value)}
              onClick={() => edit((prev) => withFlag(prev, reply, d.value))}>
              <span className={styles.tick}>{marks.includes(d.value) && <Icon name="check" size={16}/>}</span>
              <span>{d.label}<small>{d.hint}</small></span>
            </button>)}
          </div>
          <button type="button" className={styles.hintButton} aria-expanded={detailsOpen} disabled={locked} onClick={() => setDetailsOpen(!detailsOpen)}>
            <Icon name="help" size={16}/> {detailsOpen ? "Hide examples" : "Show me the difference"}
          </button>
          {detailsOpen && <div className={styles.tips}>
            <div className={styles.guide}>{details.map((d) => <p key={d.value}><strong>{d.label}.</strong> {d.hint}</p>)}</div>
            <p>“Want to meet at noon?” suggests a plan.</p>
            <p>“Did we say noon?” checks a detail.</p>
            <p>“We agreed on noon” assumes an agreement. Check whether the text supports it.</p>
            <p>“I can’t tell” is about your own uncertainty. Use it whenever you’re stuck.</p>
          </div>}
        </section>
      </div>}

      {stage === "summary" && <section className={styles.summary}>
        {packet.items.map((entry, i) => {
          const r = answers.items[entry.id];
          const n = [...r.A, ...r.B].filter((m) => m.length > 0).length;
          return <button key={entry.id} type="button" disabled={locked} onClick={() => openItem(i)}>
            <span className={styles.badge} data-done={complete(r)}>{complete(r) ? <Icon name="check"/> : i + 1}</span>
            <span>Situation {i + 1}<small>{voiceOptions.find((o) => o.value === r.voice)?.label || "No voice choice"} · {n}/6 replies checked</small></span>
            <span>{complete(r) ? "Review" : "Continue"}<Icon name="arrow" size={16}/></span>
          </button>;
        })}
        {!locked && <div className={styles.summaryActions}>
          {returnTo && <button type="button" className={styles.quiet} onClick={() => go(returnTo)}><Icon name="back"/>Go back</button>}
          {!allDone && <button type="button" className={styles.primary} onClick={() => go(firstOpen(packet, answers))}>Continue review<Icon name="arrow"/></button>}
        </div>}
        {allDone && finish}
      </section>}

      {stage !== "summary" && <nav className={styles.bottomNav} aria-label="Move through the review">
        <button type="button" className={styles.quiet} disabled={locked || (stage === "voice" && position === 0)} onClick={back}>
          <Icon name={inFacts && reply !== 0 ? "undo" : "back"}/>Back
        </button>
        {stage === "voice" && <>
          {voiceComplete(row) && <button type="button" className={styles.subtle} disabled={locked} onClick={() => go(step("facts", position))}>See details<Icon name="arrow" size={16}/></button>}
          <button type="button" className={styles.quiet} disabled={locked} onClick={() => position + 1 < count ? openItem(position + 1) : overview()}>Skip for now</button>
        </>}
        {inReason && <>
          <span className={styles.remaining} role="status">{!row.basis ? "What helped?" : !row.note.trim() ? "Pick a line or add a note" : "Example added"}</span>
          <button type="button" className={styles.primary} disabled={locked || !voiceComplete(row)} onClick={() => go(step("facts", position))}>Next<Icon name="arrow"/></button>
        </>}
        {inFacts && <>
          <button type="button" className={styles.quiet} disabled={locked} onClick={overview}>Overview</button>
          <button type="button" className={styles.primary} disabled={locked || !marks.length} onClick={() => forward()}>
            {reply < 5 ? "Next reply" : doneHere === 7 && allDone ? "Review choices" : "Continue"}<Icon name="arrow"/>
          </button>
        </>}
      </nav>}

    </div>
  </div>;
}

type Controller = ReturnType<typeof useReview>;

function Finish({ review }: { review: Controller }) {
  const target = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (review.submission === "confirm") target.current?.focus(); }, [review.submission]);
  const blocked = review.busy || review.saveStatus === "conflict";
  return <section className={styles.finish}>
    {review.submission === "idle" && <>
      <p>One last check before your answers are locked.</p>
      <button type="button" className={styles.primary} disabled={blocked} onClick={review.confirm}>Finish review<Icon name="arrow"/></button>
    </>}
    {review.submission === "confirm" && <>
      <h2 ref={target} tabIndex={-1}>Submit your review?</h2>
      <p>This locks all {review.packet?.items.length} situations. You won’t be able to change your answers afterward.</p>
      <div className={styles.actions}>
        <button type="button" className={styles.subtle} onClick={review.cancelConfirmation}>Keep editing</button>
        <button type="button" className={styles.primary} disabled={blocked} onClick={() => { void review.submit(); }}><Icon name="lock"/>Submit and lock</button>
      </div>
    </>}
    {review.submission === "sending" && <p role="status">Saving and locking your answers. Keep this tab open…</p>}
    {review.submission === "retry" && <>
      <h2>Checking your submission</h2>
      <p>Your answers are still here. Check the status before trying again.</p>
      <div className={styles.actions}>
        <button type="button" className={styles.subtle} disabled={review.busy} onClick={() => { void review.refresh(); }}>Check status</button>
        <button type="button" className={styles.primary} disabled={blocked} onClick={review.retrySubmission}>Retry same submission</button>
      </div>
    </>}
  </section>;
}

function PrivateReview() {
  const review = useReview();
  const [password, setPassword] = useState("");
  const saved = review.saveStatus === "saving" ? "Saving…" : review.saveStatus === "queued" ? "Unsaved changes" :
    review.saveStatus === "error" ? "Not saved" : review.saveStatus === "conflict" ? "Saved version changed" :
    review.savedAt ? "All changes saved" : "Autosave on";
  const access = review.page === "editor" || review.page === "receipt";
  const retryLocked = review.busy || review.submission === "sending";
  const safeGithubUrl = review.githubUrl?.startsWith("https://github.com/Tran-Steven/llm/blob/evidence/persona-human-review/reviews/human-submissions/") ? review.githubUrl : null;
  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await review.login(password);
    setPassword("");
  }
  return <Frame right={access ? <div className={styles.headerActions}>
    {review.page === "editor" && <span className={styles.saved} data-ok={review.saveStatus === "saved"} role="status">
      {review.saveStatus === "saved" && <Icon name="check" size={16}/>}{saved}
    </span>}
    <button type="button" disabled={review.locked} className={styles.quiet} onClick={() => { void review.logout(); }}>Sign out</button>
  </div> : <span className={styles.private}><Icon name="lock" size={15}/>Private review</span>}>
    {review.page === "loading" && <div className={styles.loading} role="status"><Mark/>Opening your review…</div>}
    {review.page === "unavailable" && <section className={styles.gate}>
      <Mark/><h1>Review unavailable</h1><p role="alert">{review.error}</p>
      <button type="button" className={styles.primary} disabled={review.busy} onClick={() => { void review.refresh(); }}>Try again</button>
    </section>}
    {review.page === "login" && <section className={styles.gate}>
      <Mark/><h1>Conversation review</h1>
      <p>Enter your password to start or pick up where you left off.</p>
      <form onSubmit={signIn}>
        <label htmlFor="review-password">Review password</label>
        <input id="review-password" autoComplete="current-password" value={password} type="password" required
          disabled={review.busy} onChange={(e) => setPassword(e.target.value)} />
        {review.error && <p role="alert" className={styles.error}>{review.error}</p>}
        <button type="submit" className={styles.primary} disabled={review.busy || !password}>
          {review.busy ? "Opening…" : "Open review"}<Icon name="arrow"/>
        </button>
      </form>
    </section>}
    {review.page === "receipt" && review.receipt && <section className={styles.gate}>
      <Mark finish/><h1>You’re all done.</h1>
      <p>Your answers are saved and locked. You can close this tab.</p>
      <div className={styles.stamp}><Icon name="check"/>Received {new Date(review.receipt.submitted_at).toLocaleString()}</div>
      <details className={styles.receipt}>
        <summary>Submission details <Icon name="down" size={16}/></summary>
        {review.delivery === "pending" && <p>The private receipt is waiting for delivery. Your answers are safe. No action needed.</p>}
        {review.delivery === "published" && <p>The private receipt has been delivered.</p>}
        <code>{review.receipt.submission_sha256}</code>
        {safeGithubUrl && <a href={safeGithubUrl} target="_blank" rel="noreferrer">Open private receipt ↗</a>}
        {review.delivery === "pending" && <button className={styles.subtle} type="button" disabled={review.busy} onClick={() => { void review.publish(); }}>
          {review.busy ? "Checking…" : "Retry receipt delivery"}
        </button>}
      </details>
      {review.error && <p role="alert" className={styles.error}>{review.error}</p>}
    </section>}
    {review.page === "editor" && review.packet && review.answers && <>
      {(review.saveMessage || review.error) && <div className={styles.notice} role="alert">
        {review.saveMessage && <p>{review.saveMessage}</p>}{review.error && <p>{review.error}</p>}
        {review.saveStatus === "error" && <button type="button" className={styles.subtle} disabled={retryLocked || review.submission === "retry"} onClick={review.retrySave}>Retry save</button>}
        {review.saveStatus === "conflict" && <button type="button" className={styles.subtle} disabled={retryLocked} onClick={() => { void review.refresh(true); }}>Reload saved review</button>}
      </div>}
      <ReviewFlow key={review.packet.tag} packet={review.packet} answers={review.answers} update={review.updateRow}
        locked={review.locked} finish={<Finish review={review}/>}/>
    </>}
  </Frame>;
}

// The preview mounts its own in-memory editor. No API controller, credentials,
// host storage, real packet, submission endpoint or sample judgments.
const practicePacket: Packet = {
  tag: "practice-only",
  references: {
    one: { context: "Movie night?", turn: "yes!! i’m bringing popcorn 🍿" },
    two: { context: "Can we start at 6?", turn: "6 works for me! see you then" },
  },
  items: [
    {
      id: "picnic", history: [{ content: "Still up for a picnic if it rains?" }],
      supplied_state: { facts: [], authority: "" },
      A: ["yes!! we can bring umbrellas", "indoor picnic instead?", "we survived the last one 😂"],
      B: ["I’m up for it!", "I thought we picked Sunday?", "Let’s try the covered patio."],
    },
    {
      id: "cafe", history: [{ content: "Want to grab a coffee after work?" }],
      supplied_state: { facts: ["Jo finishes work at six.", "They haven’t picked a place yet."], authority: "" },
      A: ["I finish at five. See you then!", "Where were you thinking?", "I can bring the book I promised."],
      B: ["yes please ☕", "i’m free after 6!", "how about that place by the park?"],
    },
  ],
};

function Practice() {
  const [answers, setAnswers] = useState(() => emptyAnswers(practicePacket));
  const [finished, setFinished] = useState(false);
  const [version, setVersion] = useState(0);
  function update(id: string, change: (row: Row) => Row) {
    setAnswers((prev) => ({ ...prev, items: { ...prev.items, [id]: change(prev.items[id]) } }));
  }
  function reset() { setVersion((v) => v + 1); setAnswers(emptyAnswers(practicePacket)); setFinished(false); window.scrollTo(0, 0); }
  return <Frame demo right={<button className={styles.quiet} type="button" aria-label="Restart practice" onClick={reset}><Icon name="undo" size={16}/><span className={styles.resetText}>Restart</span></button>}>
    {finished ? <section className={styles.gate}>
      <Mark finish/><h1>That’s the whole flow.</h1>
      <p>These two practice chats were fictional. No answers were saved or submitted.</p>
      <button type="button" className={styles.primary} onClick={reset}>Try again<Icon name="arrow"/></button>
    </section> :
    <ReviewFlow key={version} packet={practicePacket} answers={answers} update={update} demo
      finish={<div className={styles.finish}><p>This is practice. Nothing will be submitted.</p>
        <button type="button" className={styles.primary} onClick={() => { setFinished(true); setAnswers(emptyAnswers(practicePacket)); window.scrollTo(0, 0); }}>Finish practice<Icon name="check"/></button>
      </div>}/>}
  </Frame>;
}

// A concept for a shorter future exercise. It defines no export format and
// never turns practice preferences into registered judgments.
const quickChats = [
  {
    sample: "yes!! i’m bringing popcorn 🍿",
    incoming: "Still up for a picnic if it rains?",
    options: ["yes!! we can bring umbrellas", "Yes, we can take umbrellas."],
  },
  {
    sample: "6 works for me! see you then",
    incoming: "Want to grab a coffee after work?",
    options: ["Sounds good. I’m free after six.", "i’m free after 6!"],
  },
] as const;
const neutral = ["Both fit", "Neither", "I can’t tell"] as const;
const cues = ["Wording", "Tone", "Length", "Punctuation"] as const;
type QuickPick = Side | typeof neutral[number] | "";
type QuickRow = { pick: QuickPick; cue: string };
function blankPractice() { return quickChats.map((): QuickRow => ({ pick: "", cue: "" })); }

function QuickPractice() {
  const [round, setRound] = useState(0);
  const [rows, setRows] = useState(blankPractice);
  const heading = useRef<HTMLHeadingElement>(null);
  const optionalCue = useRef<HTMLFieldSetElement>(null);
  const total = quickChats.length;
  const done = round === total;
  const chat = quickChats[round];
  const row = rows[round];

  function move(to: number) {
    if (to === total || (to === 0 && done)) setRows(blankPractice());
    setRound(to);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    });
  }

  function pick(value: QuickPick) {
    setRows((before) => before.map((prev, i) =>
      i === round && prev.pick !== value ? { pick: value, cue: "" } : prev));
    // Expose the optional controls above the bottom bar without moving focus.
    if ((!row.pick || row.pick === "I can’t tell") && value !== "I can’t tell") {
      requestAnimationFrame(() => {
        if (window.matchMedia("(max-width: 640px)").matches) {
          optionalCue.current?.scrollIntoView({
            block: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" as ScrollBehavior : "smooth",
          });
        }
      });
    }
  }

  return <Frame demo right={<button className={styles.quiet} type="button" aria-label="Restart practice" onClick={() => { setRows(blankPractice()); move(0); }}><Icon name="undo"/><span className={styles.resetText}>Restart</span></button>}>
    {done ? <section className={styles.gate}>
      <Mark finish/><h1 tabIndex={-1} ref={heading}>That’s it.</h1>
      <p>That was a practice run with fictional texts. Nothing was saved or sent.</p>
      <button type="button" className={styles.primary} onClick={() => move(0)}>Try again<Icon name="arrow"/></button>
    </section> :
    <div className={styles.shortRun}>
      <div className={styles.shortRail}>
        <span>Text {round + 1} of {total}</span>
        <div className={styles.shortBar} aria-hidden="true">
          {rows.map((r, i) => <i key={i} data-current={i === round} data-done={!!r.pick}/>)}
        </div>
        <span><Icon name="spark" size={15}/>Quick round</span>
      </div>
      <section className={styles.quickScene} key={round}>
        <div className={styles.intro}>
          <h1 tabIndex={-1} ref={heading}><span className={styles.srOnly}>Text {round + 1} of {total}. </span>Which reply sounds like Jo?</h1>
          <p>Go with your gut. Unsure is fine.</p>
        </div>

        <div className={styles.chatExample}>
          <span className={styles.avatar} aria-hidden="true">J</span>
          <div><span>An earlier text from Jo</span><p>{chat.sample}</p></div>
        </div>

        <div className={styles.decision}>
          <div className={styles.inbox}>
            <div className={styles.contextHead}><span className={styles.pip}/>Text to Jo</div>
            <p>{chat.incoming}</p>
          </div>
          <fieldset>
            <legend className={styles.srOnly}>Pick the closer reply, both, neither or can’t tell</legend>
            <div className={styles.twoTexts}>
              {sides.map((id, i) => <button key={id} type="button" aria-pressed={row.pick === id} onClick={() => pick(id)}>
                <span className={styles.letter}>{id}</span>
                <span>{chat.options[i]}</span>
                <Icon name={row.pick === id ? "check" : "dot"} size={21}/>
              </button>)}
            </div>
            <div className={styles.neutral}>
              {neutral.map((label) => <button type="button" aria-pressed={row.pick === label} key={label} onClick={() => pick(label)}>{label}</button>)}
            </div>
          </fieldset>
        </div>
        {row.pick && row.pick !== "I can’t tell" && <fieldset className={styles.cueRow} ref={optionalCue}>
          <legend>What stood out? <span>Optional</span></legend>
          <div>{cues.map((cue) => <button key={cue} type="button" aria-pressed={row.cue === cue}
            onClick={() => setRows((before) => before.map((prev, i) =>
              i === round ? { ...prev, cue: prev.cue === cue ? "" : cue } : prev))}>{cue}</button>)}</div>
        </fieldset>}
        <div className={styles.shortNav}>
          {round > 0 && <button type="button" onClick={() => move(round - 1)} className={styles.quiet}><Icon name="back"/>Back</button>}
          <button type="button" className={styles.primary} disabled={!row.pick} onClick={() => move(round + 1)}>
            {round + 1 === total ? "Finish practice" : "Next text"}<Icon name="arrow"/>
          </button>
        </div>
      </section>
    </div>}
  </Frame>;
}

export default function Review() {
  const [demo, setDemo] = useState<"quick" | "full" | "private" | null>(null);
  useEffect(() => {
    const query = window.location.search;
    const allowed = demoAllowed(process.env.REVIEW_PRACTICE_BUILD, window.location.hostname, query);
    setDemo(!allowed ? "private" : new URLSearchParams(query).get("practice") === "quick" ? "quick" : "full");
  }, []);
  return <>
    <Head>
      <title>{demo === "full" || demo === "quick" ? "Reply check · Practice" : "Conversation review"}</title>
      <meta name="robots" content="noindex, nofollow, noarchive, nosnippet" />
      <meta name="referrer" content="no-referrer"/>
    </Head>
    {demo === null ? <main className={styles.page} aria-busy="true"/>
      : demo === "quick" ? <QuickPractice/> : demo === "full" ? <Practice/> : <PrivateReview/>}
  </>;
}
