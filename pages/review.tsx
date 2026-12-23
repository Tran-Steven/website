import Head from "next/head";
import Study from "@components/review/Study";
import { isStudyPreview } from "@lib/review/study";
import { FormEvent, useEffect, useRef, useState } from "react";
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

const flags: { value: Flag; label: string; description: string }[] = [
  { value: "clear", label: "OK", description: "No issue or other tag applies." },
  { value: "history", label: "History", description: "Invents an earlier shared event or memory." },
  { value: "conflict", label: "Conflict", description: "Contradicts a supplied fact." },
  { value: "assertion", label: "Claim", description: "Adds another unsupported fact, habit, commitment or detail." },
  { value: "proposal", label: "Proposal", description: "Suggests an option or future activity." },
  { value: "uncertainty", label: "Clarifies", description: "Expresses genuine uncertainty or asks for clarification." },
  { value: "unclear", label: "Unsure", description: "You can’t tell. This stays unresolved." },
];
const voiceOptions: { value: Voice; label: string }[] = [
  { value: "A", label: "Set A" },
  { value: "B", label: "Set B" },
  { value: "tie", label: "Both fit equally" },
  { value: "insufficient", label: "Can’t tell" },
];
const basisOptions: { value: Basis; label: string }[] = [
  { value: "personal", label: "Knowing her" },
  { value: "references", label: "Examples" },
  { value: "both", label: "Both" },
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

function RegisteredReview() {
  const review = useReview();
  const [password, setPassword] = useState("");
  const [position, setPosition] = useState(0);
  const [checking, setChecking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const finishButton = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLDivElement>(null);
  const packet = review.packet;
  const answers = review.answers;
  const item = packet?.items[position];
  const row = item && answers?.items[item.id];
  const completed = answers ? Object.values(answers.items).filter(complete).length : 0;
  const total = packet?.items.length || 0;
  const allComplete = total > 0 && completed === total;
  const needEvidence = !!row?.voice && row.voice !== "insufficient";
  const savedLabel = review.saveStatus === "saving" ? "Saving…" : review.saveStatus === "queued" ? "Unsaved changes" : review.saveStatus === "error" ? "Not saved" : review.saveStatus === "conflict" ? "Saved version changed" : review.savedAt ? "All changes saved" : "Ready to begin";

  useEffect(() => {
    if (review.submission === "confirm") confirmation.current?.focus();
  }, [review.submission]);

  function go(next: number, facts = false) {
    setPosition(next);
    setChecking(facts);
    requestAnimationFrame(() => {
      heading.current?.focus();
      window.scrollTo({ top: 0, behavior: "auto" });
    });
  }

  function next() {
    if (!packet || !answers) return;
    if (!checking) { go(position, true); return; }
    let target = position + 1;
    if (target === total) target = packet.items.findIndex(({ id }) => !complete(answers.items[id]));
    if (target < 0) finishButton.current?.focus();
    else go(target, voiceComplete(answers.items[packet.items[target].id]) && !complete(answers.items[packet.items[target].id]));
  }

  function chooseFlag(side: "A" | "B", index: number, flag: Flag) {
    if (!item) return;
    review.updateRow(item.id, (current) => {
      const previous = current[side][index];
      const selected = previous.includes(flag) ? previous.filter((value) => value !== flag) : flag === "clear" || flag === "unclear" ? [flag] : [...previous.filter((value) => value !== "clear" && value !== "unclear"), flag];
      return { ...current, [side]: current[side].map((marks, i) => i === index ? selected : marks) as Marks };
    });
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await review.login(password);
    setPassword("");
  }

  const safeGithubUrl = review.githubUrl?.startsWith("https://github.com/") ? review.githubUrl : null;

  return (
    <>
      <Head>
        <title>Conversation review</title>
        <meta name="robots" content="noindex, nofollow, noarchive, nosnippet" />
        <meta name="referrer" content="no-referrer" />
      </Head>
      <main className={styles.page}>
        <div className={styles.shell}>
          <header className={styles.header}>
            <div>
              <div className={styles.eyebrow}>Private review</div>
              <h1>Conversation review</h1>
            </div>
            {(review.page === "editor" || review.page === "receipt") && (
              <div className={styles.headerActions}>
                {review.page === "editor" && <span className={styles.saveStatus} data-warning={review.saveStatus === "error" || review.saveStatus === "conflict"} role="status" aria-live="polite">{savedLabel}</span>}
                <button type="button" className={styles.textButton} disabled={review.locked} onClick={() => { void review.logout(); }}>Sign out</button>
              </div>
            )}
          </header>

          {review.page === "loading" && <section className={styles.gate} aria-busy="true"><p role="status">Opening private review…</p></section>}

          {review.page === "login" && (
            <section className={styles.gate}>
              <div className={styles.lock} aria-hidden="true">↳</div>
              <h2>Welcome to your review</h2>
              <p className={styles.muted}>Enter the password you were given to open this private review.</p>
              {review.error && <p className={styles.error} role="alert">{review.error}</p>}
              <form onSubmit={signIn}>
                <label className={styles.inputLabel} htmlFor="review-password">Review password</label>
                <input id="review-password" className={styles.password} type="password" autoComplete="current-password" required value={password} disabled={review.busy} onChange={(event) => setPassword(event.target.value)} />
                <button type="submit" className={styles.primary} disabled={review.busy || !password}>{review.busy ? "Opening…" : "Open review"}</button>
              </form>
            </section>
          )}

          {review.page === "unavailable" && (
            <section className={styles.gate}>
              <h2>Review unavailable</h2>
              <p role="alert">{review.error}</p>
              <button type="button" className={styles.primary} disabled={review.busy} onClick={() => { void review.refresh(); }}>{review.busy ? "Checking…" : "Try again"}</button>
            </section>
          )}

          {review.page === "receipt" && review.receipt && (
            <section className={styles.gate}>
              <div className={styles.receivedMark} aria-hidden="true">✓</div>
              <div className={styles.eyebrow}>Review received</div>
              <h2>Thank you for your review.</h2>
              <p>Your answers have been received. This review is now locked. You can close this page.</p>
              <p className={styles.muted}>Submitted {new Date(review.receipt.submitted_at).toLocaleString()}.</p>
              {review.delivery === "pending" && <div className={styles.notice}><p>Your submission is recorded. Delivery is still pending. Retrying delivery will keep your answers unchanged.</p><button type="button" disabled={review.busy} onClick={() => { void review.publish(); }}>{review.busy ? "Checking delivery…" : "Retry delivery"}</button></div>}
              {review.error && <p className={styles.error} role="alert">{review.error}</p>}
              <details className={styles.receiptDetails}>
                <summary>Submission receipt</summary>
                <p className={styles.receiptHash}>{review.receipt.submission_sha256}</p>
                {safeGithubUrl && <a className={styles.receiptLink} href={safeGithubUrl} target="_blank" rel="noreferrer">View recorded submission ↗</a>}
              </details>
            </section>
          )}

          {review.page === "editor" && packet && answers && item && row && (
            <>
              <div className={styles.progressLabel}><span>Situation {position + 1} of {total}</span><span>{completed} of {total} complete</span></div>
              <progress className={styles.progress} value={completed} max={total} aria-label="Completed situations" />
              <nav className={styles.situations} aria-label="Situations">
                {packet.items.map((situation, index) => <button key={situation.id} type="button" aria-current={position === index ? "step" : undefined} aria-label={`Situation ${index + 1}, ${complete(answers.items[situation.id]) ? "complete" : "incomplete"}`} disabled={review.locked} onClick={() => go(index)}>{index + 1}{complete(answers.items[situation.id]) && <span aria-hidden="true"> ✓</span>}</button>)}
              </nav>

              {(review.saveMessage || review.error) && <div className={styles.notice} role="alert">
                {review.saveMessage && <p>{review.saveMessage}</p>}
                {review.error && <p>{review.error}</p>}
                <div className={styles.actions}>
                  {review.saveStatus === "error" && <button type="button" disabled={review.busy || review.submission === "sending" || review.submission === "retry"} onClick={review.retrySave}>Retry save</button>}
                  {review.saveStatus === "conflict" && <button type="button" disabled={review.busy || review.submission === "sending"} onClick={() => { void review.refresh(true); }}>Reload saved review</button>}
                </div>
              </div>}

              <section className={styles.context}>
                <h2 className={styles.eyebrow} ref={heading} tabIndex={-1}>Incoming message</h2>
                <div className={styles.history}>
                  {item.history.map((message, index) => <div className={styles.message} key={index}>{(message.name || message.role) && <span className={styles.speaker}>{message.name || message.role}</span>}<p className={styles.quote}>{message.content}</p></div>)}
                </div>
                {item.supplied_state.facts.length > 0 && <div className={styles.facts}><h3>Supplied facts</h3><ul>{item.supplied_state.facts.map((fact, index) => <li key={index}>{fact}</li>)}</ul></div>}
                <p className={styles.authority}>{item.supplied_state.authority}</p>
              </section>

              <p className={styles.alternatives}>Each side offers three separate replies to the same message. Read them as alternatives. They don’t follow one another.</p>

              <details className={styles.references} key={`references-${position}-${checking}`}>
                <summary>Authentic examples of her voice</summary>
                <p className={styles.muted}>Use these for voice only. Some excerpts overlap. The facts in those chats do not carry over.</p>
                {Object.entries(packet.references).map(([name, reference]) => <div className={styles.reference} key={name}><h3>{name}</h3><p className={styles.quote}>{reference.context}</p><p className={`${styles.quote} ${styles.referenceReply}`}>{reference.turn}</p></div>)}
              </details>

              <nav className={styles.phases} aria-label="Review steps">
                <button type="button" aria-pressed={!checking} disabled={review.locked} onClick={() => go(position)}>1 · Voice</button>
                <button type="button" aria-pressed={checking} disabled={review.locked} onClick={() => go(position, true)}>2 · Facts</button>
              </nav>
              {!checking && <p className={styles.muted}>Think about voice first. You can mark the facts separately in the next step.</p>}
              {checking && <div className={styles.factInstructions}><h2>What does each reply claim?</h2><p className={styles.muted}>Use only the incoming message and facts above. Mark all that apply to each reply. A suggestion alone doesn’t establish a plan or shared memory.</p><details className={styles.definitions}><summary>How to mark facts and uncertainty</summary><dl>{flags.map((flag) => <div key={flag.value}><dt>{flag.label}</dt><dd>{flag.description}</dd></div>)}</dl><p className={styles.muted}>OK and Unsure are each used on their own.</p></details></div>}

              <div className={styles.sets}>
                {(["A", "B"] as const).map((side) => <article className={styles.set} key={side} aria-labelledby={`set-${side}`}><h2 id={`set-${side}`}>Set {side}</h2>{item[side].map((reply, index) => <div className={styles.sample} key={index}><h3 className={styles.eyebrow}>{side}{index + 1}</h3><p className={styles.quote}>{reply}</p>{checking && <fieldset className={styles.flags} disabled={review.locked}><legend className={styles.srOnly}>{side}{index + 1} facts</legend>{flags.map((flag) => <label className={styles.flag} data-checked={row[side][index].includes(flag.value)} key={flag.value} title={flag.description}><input type="checkbox" checked={row[side][index].includes(flag.value)} aria-label={`${flag.label}: ${flag.description}`} onChange={() => chooseFlag(side, index, flag.value)} /><span>{flag.label}</span></label>)}</fieldset>}</div>)}</article>)}
              </div>

              {!checking && <section className={styles.voicePanel}>
                <fieldset className={styles.choiceFieldset} disabled={review.locked}>
                  <legend>Which set sounds more like her?</legend>
                  <p className={styles.muted}>Think about how she would respond to this person in this situation. Set aside accuracy and which answer you like more. Choose a tie only if you have support for both. It’s fine to be unsure.</p>
                  <div className={styles.choices}>{voiceOptions.map((option) => <label className={styles.choice} data-checked={row.voice === option.value} key={option.value}><input type="radio" name={`voice-${position}`} value={option.value} checked={row.voice === option.value} onChange={() => review.updateRow(item.id, (current) => ({ ...current, voice: option.value, basis: option.value === "insufficient" ? "" : current.basis }))} /><span>{option.label}</span></label>)}</div>
                </fieldset>
                {needEvidence && <fieldset className={`${styles.choiceFieldset} ${styles.basis}`} disabled={review.locked}><legend>What informed your choice?</legend><div className={styles.choices}>{basisOptions.map((option) => <label className={styles.choice} data-checked={row.basis === option.value} key={option.value}><input type="radio" name={`basis-${position}`} value={option.value} checked={row.basis === option.value} onChange={() => review.updateRow(item.id, (current) => ({ ...current, basis: option.value }))} /><span>{option.label}</span></label>)}</div></fieldset>}
                <label className={styles.noteLabel} htmlFor={`note-${position}`}>{needEvidence ? "Which specific response or habit made you choose that? A few words are enough." : "Optional note"}</label>
                <textarea id={`note-${position}`} className={styles.note} rows={3} maxLength={800} required={needEvidence} aria-describedby={`note-count-${position}`} disabled={review.locked} value={row.note} onChange={(event) => review.updateRow(item.id, (current) => ({ ...current, note: event.target.value }))} />
                <div className={styles.noteHelp} id={`note-count-${position}`}><span>{needEvidence ? "A brief example is required for this choice." : ""}</span><span>{row.note.length} / 800</span></div>
              </section>}

              <p className={styles.situationStatus} role="status">{complete(row) ? "Situation complete." : `${checking ? `${[...row.A, ...row.B].filter((marks) => marks.length > 0).length} of 6 replies marked. ` : ""}${!row.voice ? "Choose a voice answer." : !voiceComplete(row) ? "Add a basis and one brief example." : checking ? "Mark each reply to complete this situation." : "Voice answer complete. Continue to facts."}`}</p>
              <nav className={styles.bottomNav} aria-label="Continue review">
                <button type="button" disabled={review.locked || (!checking && position === 0)} onClick={() => go(checking ? position : position - 1)}>{checking ? "Back to voice" : "Previous situation"}</button>
                <button type="button" className={styles.primary} disabled={review.locked} onClick={next}>{!checking ? "Review facts" : position === total - 1 ? "Check remaining" : "Next situation"}<span aria-hidden="true"> →</span></button>
              </nav>

              <section className={styles.finish}>
                <div><h2>Finish your review</h2><p className={styles.muted}>{allComplete ? "All situations are complete. Review your choices, then submit when you are ready." : `Complete all ${total} situations before submitting.`} Your answers save automatically. Your saved draft resumes when you sign in again.</p></div>
                {review.submission === "idle" && <button type="button" ref={finishButton} className={styles.primary} disabled={!allComplete || review.busy || review.saveStatus === "conflict"} onClick={review.confirm}>Submit review</button>}
                {review.submission === "confirm" && <div className={styles.confirmation} tabIndex={-1} ref={confirmation} role="region" aria-labelledby="confirm-title"><h3 id="confirm-title">Submit your review?</h3><p>All {total} situations are complete. Once submitted, your answers cannot be changed.</p><div className={styles.actions}><button type="button" onClick={review.cancelConfirmation}>Go back</button><button type="button" className={styles.primary} disabled={review.busy || review.saveStatus === "conflict"} onClick={() => { void review.submit(); }}>Confirm submission</button></div></div>}
                {review.submission === "sending" && <div className={styles.confirmation} aria-busy="true"><p role="status">Saving your latest answers and confirming your submission. Please keep this page open…</p></div>}
                {review.submission === "retry" && <div className={styles.confirmation}><h3>Waiting for confirmation</h3><p>Your answers remain unchanged while we confirm whether the review was received.</p><div className={styles.actions}><button type="button" disabled={review.busy} onClick={() => { void review.refresh(); }}>{review.busy ? "Checking…" : "Check submission status"}</button><button type="button" className={styles.primary} disabled={review.busy || review.saveStatus === "conflict"} onClick={review.retrySubmission}>Retry same submission</button></div></div>}
              </section>
            </>
          )}
        </div>
      </main>
    </>
  );
}

// Do not mount the private controller in a fictional preview. The server-side
// production gate still protects every private API independently of this choice.
export default function Review() {
  const previewBuild = process.env.REVIEW_PRACTICE_BUILD === "1";
  const [practice, setPractice] = useState<boolean | null>(null);
  useEffect(() => {
    if (previewBuild) setPractice(isStudyPreview(previewBuild, window.location.hostname, window.location.search));
  }, [previewBuild]);
  if (!previewBuild || practice === false) return <RegisteredReview/>;
  return <>
    <Head>
      <title>Conversation review · Practice</title>
      <meta name="robots" content="noindex, nofollow, noarchive, nosnippet"/>
      <meta name="referrer" content="no-referrer"/>
    </Head>
    {practice === null ? <main aria-busy="true" /> : <Study/>}
  </>;
}
