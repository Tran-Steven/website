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
  URL,
});
const frontend = fs.readFileSync(path.join(__dirname, "../pages/review.tsx"), "utf8");
const compiled = ts.transpileModule(frontend, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
vm.runInContext(compiled + "\nexports.testUseReview = useReview;", context);
hook = moduleObject.exports.testUseReview;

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
