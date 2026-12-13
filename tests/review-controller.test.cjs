const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const ts = require("typescript");
const { createHash } = require("node:crypto");

const clone = (value) => JSON.parse(JSON.stringify(value));
const realDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stateSlots = [];
let position = 0;
let scheduled = false;
let hook;
let current;
const listeners = new Map();
const effects = [];
const syntheticPacket = {
  tag: "synthetic-controller-check",
  references: {},
  items: Array.from({ length: 7 }, (_, i) => ({ id: `synthetic-${i}`, history: [], supplied_state: { facts: [], authority: "" }, A: ["", "", ""], B: ["", "", ""] })),
};
const remote = { packet: syntheticPacket, draft: null, revision: 0, savedAt: null, receipt: null, delivery: null, githubUrl: null };
const calls = [];
let authenticated = false;
let nextSave = "normal";
let persistentFailure = false;
let activeSaves = 0;
let maxActiveSaves = 0;
let releaseSave;
let rawFinal;
let confirmResult = false;
let loginCount = 0;
let invalidReceipt = false;

const react = {
  useState(initial) {
    const index = position++;
    if (!(index in stateSlots)) stateSlots[index] = typeof initial === "function" ? initial() : initial;
    return [stateSlots[index], (value) => { stateSlots[index] = typeof value === "function" ? value(stateSlots[index]) : value; schedule(); }];
  },
  useRef(initial) {
    const index = position++;
    if (!(index in stateSlots)) stateSlots[index] = { current: initial };
    return stateSlots[index];
  },
  useEffect(effect, dependencies) {
    const index = position++;
    const previous = stateSlots[index];
    if (!previous || dependencies.some((value, i) => previous.dependencies[i] !== value)) {
      stateSlots[index] = { dependencies };
      effects.push(effect);
    }
  },
};

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(render);
}

function render() {
  scheduled = false;
  position = 0;
  current = hook();
  while (effects.length) effects.shift()();
}

async function waitFor(predicate, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${current.page} / ${current.saveStatus} / ${current.submission} / ${current.error} / ${current.saveMessage}`);
    await realDelay(5);
  }
}

const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => clone(body) });

async function fakeFetch(url, options) {
  const action = url.split("/").pop();
  const body = options.body ? JSON.parse(options.body) : undefined;
  calls.push({ action, body: body && clone(body) });
  if (action === "login") { authenticated = true; loginCount += 1; return response(200, {}); }
  if (!authenticated) return response(401, { error: "Unauthorized" });
  if (action === "state") return response(200, remote);
  if (action === "logout") { authenticated = false; return response(200, {}); }
  if (action === "draft") {
    activeSaves += 1;
    maxActiveSaves = Math.max(maxActiveSaves, activeSaves);
    const mode = nextSave;
    nextSave = "normal";
    try {
      if (mode === "hold") await new Promise((resolve) => { releaseSave = resolve; });
      if (mode === "401") { authenticated = false; return response(401, {}); }
      if (persistentFailure) throw new Error("Network unavailable");
      if (body.revision !== remote.revision || remote.receipt) return response(409, {});
      remote.draft = clone(body.answers);
      remote.revision += 1;
      remote.savedAt = new Date().toISOString();
      if (mode === "lost") throw new Error("Lost response");
      return response(200, { revision: remote.revision, savedAt: remote.savedAt });
    } finally { activeSaves -= 1; }
  }
  if (action === "submit") {
    if (invalidReceipt) return response(200, {});
    if (rawFinal) {
      assert.equal(body.answersRaw, rawFinal);
      return response(200, remote);
    }
    assert.equal(body.revision, remote.revision);
    rawFinal = body.answersRaw;
    remote.receipt = { submission_sha256: createHash("sha256").update(rawFinal).digest("hex"), packet_sha256: "a".repeat(64), submitted_at: new Date().toISOString() };
    remote.delivery = "pending";
    remote.draft = null;
    remote.revision += 1;
    throw new Error("Lost submission response");
  }
  if (action === "publish") { remote.delivery = "published"; return response(200, remote); }
  throw new Error(`Unexpected action ${action}`);
}

const moduleObject = { exports: {} };
const context = vm.createContext({
  module: moduleObject,
  exports: moduleObject.exports,
  require(name) { if (name === "react") return react; return {}; },
  window: {
    setTimeout: (fn, ms) => setTimeout(fn, ms * 0.02),
    clearTimeout,
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: (name) => listeners.delete(name),
    confirm: () => confirmResult,
  },
  setTimeout: (fn, ms) => setTimeout(fn, ms * 0.02),
  clearTimeout,
  AbortController,
  fetch: fakeFetch,
  console,
  Request,
  URL, URLSearchParams,
});
const frontend = fs.readFileSync(path.join(__dirname, "../pages/review.tsx"), "utf8");
const compiled = ts.transpileModule(frontend, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
vm.runInContext(compiled + "\nexports.testUseReview = useReview; exports.flow = { firstOpen, remaining, withVoice, withFlag, cite, demoAllowed, complete, emptyAnswers, blankPractice, splitNote, changeNote };", context);
hook = moduleObject.exports.testUseReview;

function checkReviewFlow() {
  const { firstOpen, remaining, withVoice, withFlag, cite, demoAllowed, complete, emptyAnswers, blankPractice, splitNote, changeNote } = moduleObject.exports.flow;
  const original = emptyAnswers(syntheticPacket);
  assert.equal(firstOpen(syntheticPacket, original).stage, "voice");
  let a = withVoice(original.items["synthetic-0"], "A");
  assert.equal(a.note, "");
  assert.equal(a.basis, "");
  assert.equal(remaining(a, 0).stage, "reason");
  const marker = cite("", "B3");
  assert.equal(marker, "[Set B · Reply 3]");
  assert.equal(cite(marker, "B3"), "");
  assert.equal(splitNote(marker).typed, "");
  assert.equal(changeNote(marker, "my words"), marker + "\nmy words");
  assert.equal(changeNote(marker + "\nmy words", ""), marker);
  assert.equal(changeNote("no example", "edited"), "edited");
  assert.equal(changeNote(marker, "a".repeat(splitNote(marker).limit)).length, 800);
  assert.equal(changeNote(marker, "a".repeat(800)), marker);
  assert.equal(cite(changeNote(marker, "my words"), "B3"), "my words");
  assert.equal(cite(cite("My own words", "B3"), "A1"), "[Set A · Reply 1]\nMy own words");
  assert.equal(cite("a".repeat(800), "A1"), "a".repeat(800));
  assert.equal(cite("my text", "C3"), "my text");
  a = { ...a, basis: "personal", note: marker };
  assert.equal(remaining(a, 0).stage, "facts");
  a = withFlag(a, 0, "proposal");
  a = withFlag(a, 0, "uncertainty");
  assert.deepEqual(clone(a.A[0]), ["proposal", "uncertainty"]);
  a = withFlag(a, 0, "unclear");
  assert.deepEqual(clone(a.A[0]), ["unclear"]);
  assert.equal(remaining(a, 0).reply, 1);
  assert.equal(a.A[1].length, 0);
  a = withFlag(a, 0, "assertion");
  assert.deepEqual(clone(a.A[0]), ["assertion"]);
  for (let index = 1; index < 6; index++) a = withFlag(a, index, index === 5 ? "unclear" : "clear");
  assert.equal(complete(a), true);
  assert.equal(a.B[2][0], "unclear");
  assert.equal(complete(original.items["synthetic-0"]), false);
  const uncertain = withVoice(a, "insufficient");
  assert.equal(uncertain.basis, "");
  const done = { ...original, items: Object.fromEntries(syntheticPacket.items.map(({ id }) => [id, a])) };
  assert.equal(firstOpen(syntheticPacket, done).stage, "summary");
  done.items["synthetic-4"] = withFlag(a, 0, "assertion");
  assert.deepEqual(clone(firstOpen(syntheticPacket, done, 6)), { stage: "facts", position: 4, reply: 0 });
  const preview = "deploy-preview-11--cozy-licorice-364ca4.netlify.app";
  const quick = blankPractice();
  assert.equal(quick.length, 2);
  assert.ok(quick.every((item) => !item.pick && !item.cue));
  quick[0].pick = "B";
  assert.equal(quick[1].pick, "");
  assert.equal(blankPractice()[0].pick, "");
  assert.equal(demoAllowed("1", preview, "?practice=1"), true);
  assert.equal(demoAllowed("1", preview, "?practice=quick&ntl-drawer-state=hidden"), true);
  for (const [build, host, query] of [
    ["1", preview, "?practice=other"], ["0", preview, "?practice=quick"], ["1", "transteven.com", "?practice=quick"],
    ["0", preview, "?practice=1"], ["1", preview, ""], ["1", "transteven.com", "?practice=1"],
    ["1", "cozy-licorice-364ca4.netlify.app", "?practice=1"], ["1", preview + ".example", "?practice=1"]
  ]) assert.equal(demoAllowed(build, host, query), false);
  process.stdout.write("PASS separate replies, neutral starts, examples, resume, exclusivity and practice boundary\n");
}

checkReviewFlow();


async function run() {
  render();
  await waitFor(() => current.page === "login");
  await current.login("synthetic password");
  await waitFor(() => current.page === "editor");
  assert.equal(Object.values(current.answers.items).every((row) => row.voice === "" && row.basis === "" && row.note === "" && [...row.A, ...row.B].every((marks) => marks.length === 0)), true);
  nextSave = "hold";
  current.updateRow("synthetic-0", (row) => ({ ...row, voice: "A", basis: "personal", note: "First synthetic note" }));
  await waitFor(() => releaseSave);
  current.updateRow("synthetic-0", (row) => ({ ...row, note: "Latest synthetic note" }));
  await realDelay(35);
  releaseSave();
  await waitFor(() => current.saveStatus === "saved");
  assert.equal(remote.draft.items["synthetic-0"].note, "Latest synthetic note");
  assert.equal(maxActiveSaves, 1);
  assert.deepEqual(calls.filter((call) => call.action === "draft").map((call) => call.body.revision), [0, 1]);
  process.stdout.write("PASS blank choices and serialized, coalesced autosave with latest edit preserved\n");

  nextSave = "401";
  current.updateRow("synthetic-0", (row) => ({ ...row, note: "Synthetic expired-session edit" }));
  await waitFor(() => current.page === "login");
  assert.equal(current.answers.items["synthetic-0"].note, "Synthetic expired-session edit");
  await current.login("synthetic password");
  await waitFor(() => current.page === "editor" && current.saveStatus === "saved");
  assert.equal(remote.draft.items["synthetic-0"].note, "Synthetic expired-session edit");
  assert.equal(loginCount, 2);
  process.stdout.write("PASS in-memory preservation and automatic save after expired-session reconnect\n");

  nextSave = "lost";
  const beforeLost = remote.revision;
  current.updateRow("synthetic-0", (row) => ({ ...row, note: "Synthetic lost response" }));
  await waitFor(() => remote.revision > beforeLost);
  await waitFor(() => current.saveStatus === "saved");
  assert.equal(remote.revision, beforeLost + 1);
  process.stdout.write("PASS lost save response reconciled without overwriting remote data\n");

  persistentFailure = true;
  const beforeRetries = calls.filter((call) => call.action === "draft").length;
  current.updateRow("synthetic-0", (row) => ({ ...row, note: "Synthetic retry example" }));
  await waitFor(() => current.saveMessage.includes("when your connection is available"));
  assert.equal(calls.filter((call) => call.action === "draft").length - beforeRetries, 4);
  persistentFailure = false;
  current.retrySave();
  await waitFor(() => current.saveStatus === "saved");
  assert.equal(remote.draft.items["synthetic-0"].note, "Synthetic retry example");
  process.stdout.write("PASS bounded automatic retry and explicit manual save retry\n");

  remote.draft.items["synthetic-0"].note = "Synthetic remote change";
  remote.revision += 1;
  current.updateRow("synthetic-0", (row) => ({ ...row, note: "Synthetic unsaved conflict" }));
  await waitFor(() => current.saveStatus === "conflict");
  assert.equal(current.answers.items["synthetic-0"].note, "Synthetic unsaved conflict");
  await current.refresh(true);
  assert.equal(current.answers.items["synthetic-0"].note, "Synthetic unsaved conflict");
  confirmResult = true;
  await current.refresh(true);
  await waitFor(() => current.saveStatus === "saved");
  assert.equal(current.answers.items["synthetic-0"].note, "Synthetic remote change");
  process.stdout.write("PASS conflict retention and explicit discard confirmation\n");

  for (const item of syntheticPacket.items) current.updateRow(item.id, (row) => ({ ...row, voice: "insufficient", basis: "", A: [["clear"], ["clear"], ["clear"]], B: [["clear"], ["clear"], ["clear"]] }));
  current.confirm();
  await waitFor(() => current.submission === "confirm");
  assert.equal(calls.filter((call) => call.action === "submit").length, 0);
  invalidReceipt = true;
  await current.submit();
  await waitFor(() => current.submission === "retry");
  assert.ok(current.answers);
  const beforeLockedEdit = current.answers.items["synthetic-0"].note;
  current.updateRow("synthetic-0", (row) => ({ ...row, note: "Should not change while locked" }));
  assert.equal(current.answers.items["synthetic-0"].note, beforeLockedEdit);
  invalidReceipt = false;
  current.retrySubmission();
  await realDelay(5);
  await waitFor(() => remote.receipt && current.submission === "retry");
  assert.ok(current.answers);
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  listeners.get("beforeunload")(event);
  assert.equal(event.prevented, true);
  current.retrySubmission();
  await waitFor(() => current.page === "receipt");
  const finals = calls.filter((call) => call.action === "submit");
  assert.equal(finals.length, 3);
  assert.deepEqual(finals[0].body, finals[1].body);
  assert.deepEqual(finals[1].body, finals[2].body);
  assert.equal(JSON.parse(finals[0].body.answersRaw).complete, true);
  assert.equal(current.answers, null);
  assert.equal(current.packet, null);
  await current.publish();
  await waitFor(() => current.delivery === "published");
  process.stdout.write("PASS flush, confirmation, malformed/lost-response retention, exact immutable retry, receipt and delivery\n");
}

run().catch((error) => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
