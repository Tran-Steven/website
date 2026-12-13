const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const {
  COOKIE, ReviewError, hash, strictJSON, validateAnswers, summarize, configFromEnv,
  passwordHash, issueSession, authenticated, seal, unseal
} = require("../lib/review/core.cjs");
const { createService } = require("../lib/review/service.cjs");
const { createHandler, PRIVATE_HEADERS } = require("../lib/review/http.cjs");

const PRIVATE_TEXT = "SYNTHETIC_PRIVATE_CONVERSATION_7d5ba0";
const PRIVATE_NOTE = "SYNTHETIC_PRIVATE_NOTE_9f421c";
const packet = {
  tag: "0123456789abcdef",
  references: { R1: { context: PRIVATE_TEXT, turn: "A synthetic reference reply." } },
  items: Array.from({ length: 7 }, (_, index) => ({
    id: "S" + (index + 1),
    history: [{ role: "user", content: PRIVATE_TEXT + " " + index }],
    supplied_state: { facts: ["A synthetic known fact."], authority: "Use only these supplied facts." },
    A: ["Synthetic A1.", "Synthetic A2.", "Synthetic A3."],
    B: ["Synthetic B1.", "Synthetic B2.", "Synthetic B3."]
  }))
};
const packetRaw = JSON.stringify(packet, null, 2) + "\n";
const clone = (value) => JSON.parse(JSON.stringify(value));

function makeConfig(overrides = {}) {
  return {
    origin: "https://transteven.com",
    host: "transteven.com",
    passwordHash: "scrypt$32768$" + "11".repeat(16) + "$" + "22".repeat(32),
    sessionSecret: "33".repeat(32),
    encryptionKey: "44".repeat(32),
    transferToken: "55".repeat(32),
    githubToken: "synthetic-server-only-token",
    branch: "evidence/persona-human-review",
    storeName: "synthetic-review-tests",
    packetSha: hash(packetRaw),
    repository: "Tran-Steven/llm",
    ...overrides
  };
}

function makeAnswers(complete = true) {
  const voices = ["A", "B", "tie", "insufficient", "A", "B", "tie"];
  const bases = ["personal", "references", "both", "", "personal", "both", "references"];
  return {
    schema: "voice-and-state-2",
    packet: packet.tag,
    complete,
    items: Object.fromEntries(packet.items.map((item, index) => [
      item.id,
      complete ? {
        voice: voices[index],
        basis: bases[index],
        note: PRIVATE_NOTE + " " + index,
        A: [["history", "proposal"], ["conflict"], ["assertion", "uncertainty"]],
        B: [["proposal", "uncertainty"], ["clear"], ["unclear"]]
      } : { voice: "", basis: "", note: "", A: [[], [], []], B: [[], [], []] }
    ]))
  };
}

class MemoryCASStore {
  constructor() {
    this.entries = new Map();
    this.sequence = 0;
    this.operations = [];
    this.phantomKey = null;
    this.timeoutAfterCommitKey = null;
  }

  async getWithMetadata(key, options) {
    this.operations.push({ operation: "get", key, options: clone(options) });
    const entry = this.entries.get(key);
    return entry ? clone(entry) : null;
  }

  async setJSON(key, data, condition) {
    this.operations.push({ operation: "set", key, condition: clone(condition) });
    const previous = this.entries.get(key);
    if ((condition.onlyIfNew && previous)
      || (condition.onlyIfMatch && previous?.etag !== condition.onlyIfMatch)) {
      return { modified: false };
    }
    if (this.phantomKey === key) {
      this.phantomKey = null;
      return { modified: true, etag: "phantom-etag" };
    }
    const etag = "etag-" + (++this.sequence);
    this.entries.set(key, { data: clone(data), etag, metadata: {} });
    if (this.timeoutAfterCommitKey === key) {
      this.timeoutAfterCommitKey = null;
      throw new Error("Synthetic response lost after durable write.");
    }
    return { modified: true, etag };
  }
}

function githubFake({ isPrivate = true, timeoutAfterCreate = false, conflictingFile = false } = {}) {
  const calls = [];
  const files = new Map();
  let putCount = 0;
  let loseResponse = timeoutAfterCreate;
  const response = (status, value) => ({ ok: status >= 200 && status < 300, status, json: async () => clone(value) });
  const fetch = async (url, init) => {
    calls.push({ url, init: clone({ ...init, signal: undefined }) });
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.Authorization, "Bearer synthetic-server-only-token");
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://api.github.com");
    if (parsed.pathname === "/repos/Tran-Steven/llm") return response(200, { private: isPrivate });
    assert.ok(parsed.pathname.startsWith("/repos/Tran-Steven/llm/contents/reviews/human-submissions/"));
    if (init.method === "PUT") {
      putCount++;
      if (files.has(parsed.pathname)) return response(422, { message: "Already exists." });
      const body = JSON.parse(init.body);
      assert.equal(body.branch, "evidence/persona-human-review");
      assert.equal(Object.hasOwn(body, "sha"), false);
      files.set(parsed.pathname, body.content);
      if (loseResponse) {
        loseResponse = false;
        throw new Error("Synthetic GitHub timeout after commit.");
      }
      return response(201, { content: { path: parsed.pathname } });
    }
    assert.equal(parsed.searchParams.get("ref"), "evidence/persona-human-review");
    if (conflictingFile) return response(200, { encoding: "base64", content: Buffer.from("Different receipt.").toString("base64") });
    return files.has(parsed.pathname)
      ? response(200, { encoding: "base64", content: files.get(parsed.pathname) })
      : response(404, { message: "Not found." });
  };
  return { fetch, calls, files, get putCount() { return putCount; } };
}

async function makeService(options = {}) {
  const config = options.config || makeConfig();
  const store = options.store || new MemoryCASStore();
  const service = createService(config, {
    store,
    fetch: options.fetch || (async () => { throw new Error("Unexpected external request."); }),
    now: options.now || (() => Date.parse("2026-12-12T12:00:00.000Z"))
  });
  await service.seed(packetRaw);
  return { config, store, service, stateKey: "v1/reviews/" + config.packetSha };
}

async function invoke(config, service, { action, method = "GET", headers = {}, body = "", chunks, deploymentAllowed } = {}) {
  const req = Readable.from(chunks || (body ? [Buffer.from(body)] : []));
  req.headers = { host: config.host, ...headers };
  req.query = { action };
  req.method = method;
  const result = { headers: {}, status: null, body: null };
  const res = {
    setHeader(name, value) { result.headers[name.toLowerCase()] = value; },
    status(status) { result.status = status; return this; },
    json(value) { result.body = value; return this; }
  };
  await createHandler({ config, service, deploymentAllowed })(req, res);
  return result;
}

const isStatus = (status) => (error) => error instanceof ReviewError && error.status === status;

test("strict JSON rejects nested and escaped duplicate keys without confusing quoted punctuation", () => {
  for (const raw of [
    '{"items":{"S1":{"voice":"A","voice":"B"}}}',
    '{"items":{"S1":{},"\\u00531":{}}}',
    '{"nested":[{"voice":"A","\\u0076oice":"B"}]}',
    '{"number":1e9999}'
  ]) {
    assert.throws(() => strictJSON(raw), isStatus(400));
  }
  const tricky = { note: 'a "quote", braces {}, brackets [], a colon: and \\ slash', nested: [{ a: 1 }, { a: 2 }] };
  assert.deepEqual(strictJSON(JSON.stringify(tricky)), tricky);
  assert.throws(() => strictJSON(JSON.stringify({ note: "é".repeat(10) }), 25), isStatus(400));
});

test("human validation preserves deferral and rejects invented completeness or incompatible state labels", () => {
  const answers = makeAnswers();
  answers.items.S4.note = "";
  assert.doesNotThrow(() => validateAnswers(packet, answers, true));
  assert.doesNotThrow(() => validateAnswers(packet, makeAnswers(false), false));
  const changes = [
    (value) => { value.complete = false; },
    (value) => { value.items.S1.A[0] = []; },
    (value) => { value.items.S1.A[0] = ["clear", "history"]; },
    (value) => { value.items.S1.B[2] = ["unclear", "proposal"]; },
    (value) => { value.items.S1.B[0] = ["proposal", "proposal"]; },
    (value) => { value.items.S4.basis = "personal"; },
    (value) => { value.items.S1.note = " "; },
    (value) => { delete value.items.S7; },
    (value) => { value.packet = "ffffffffffffffff"; }
  ];
  for (const change of changes) {
    const invalid = clone(answers);
    change(invalid);
    assert.throws(() => validateAnswers(packet, invalid, true), isStatus(400));
  }
});

test("summary matches the existing consumer's sparse aggregate contract and leaks no item choices or notes", () => {
  const result = summarize(packet, makeAnswers());
  assert.deepEqual(result, {
    comparisons: 7,
    voice: { directional: 4, tie: 2, insufficient: 1 },
    basis: { personal: 2, references: 2, both: 2, insufficient: 1 },
    state: { violation: 21, no_flag: 14, unresolved: 7 },
    tag_occurrences: { history: 7, proposal: 14, conflict: 7, assertion: 7, uncertainty: 14, clear: 7, unclear: 7 },
    diagnostic_only: true
  });
  const allClear = makeAnswers();
  for (const row of Object.values(allClear.items)) {
    row.A = [["clear"], ["clear"], ["clear"]];
    row.B = [["clear"], ["clear"], ["clear"]];
  }
  assert.deepEqual(summarize(packet, allClear).state, { no_flag: 42 });
  assert.deepEqual(summarize(packet, allClear).tag_occurrences, { clear: 42 });
  assert.ok(!JSON.stringify(result).includes(PRIVATE_NOTE));
  assert.ok(!JSON.stringify(result).includes("S1"));
});

test("sessions reject tampering, expiry, duplicate cookies, and configuration rotation", () => {
  const config = makeConfig();
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  const token = issueSession(config, now);
  const cookie = COOKIE + "=" + token;
  assert.equal(authenticated(cookie, config, now), true);
  assert.equal(authenticated(cookie + "; " + cookie, config, now), false);
  assert.equal(authenticated(COOKIE + "=" + token.slice(0, -1) + "!", config, now), false);
  assert.equal(authenticated(cookie, config, now + 86400000), false);
  assert.equal(authenticated(cookie, { ...config, sessionSecret: "66".repeat(32) }, now), false);
  assert.equal(authenticated(cookie, { ...config, passwordHash: config.passwordHash + "0" }, now), false);
  assert.equal(authenticated(cookie, { ...config, packetSha: "77".repeat(32) }, now), false);
});

test("configuration fails closed and fixes the receipt repository and evidence branch boundary", () => {
  const config = makeConfig();
  const env = {
    REVIEW_ENABLED: "1", REVIEW_ORIGIN: config.origin,
    REVIEW_PASSWORD_HASH: config.passwordHash,
    REVIEW_SESSION_SECRET: config.sessionSecret,
    REVIEW_ENCRYPTION_KEY: config.encryptionKey,
    REVIEW_TRANSFER_TOKEN: config.transferToken, REVIEW_GITHUB_TOKEN: "github_pat_" + "x".repeat(48)
  };
  assert.equal(configFromEnv({ ...env, REVIEW_REPOSITORY: "somewhere/public" }).repository, "Tran-Steven/llm");
  for (const change of [
    { REVIEW_ENABLED: "0" },
    { REVIEW_ORIGIN: "http://transteven.com" },
    { REVIEW_ORIGIN: "https://transteven.com/path" },
    { REVIEW_SESSION_SECRET: "short" },
    { REVIEW_GITHUB_BRANCH: "main" }
  ]) assert.throws(() => configFromEnv({ ...env, ...change }), isStatus(503));
});

test("encryption authenticates storage context and detects tampering without exposing private payloads", () => {
  const config = makeConfig();
  const value = { raw: packetRaw, answers: makeAnswers() };
  const first = seal(value, config.encryptionKey, "packet-context");
  const second = seal(value, config.encryptionKey, "packet-context");
  assert.notEqual(first.iv, second.iv);
  assert.ok(!JSON.stringify(first).includes(PRIVATE_TEXT));
  assert.ok(!JSON.stringify(first).includes(PRIVATE_NOTE));
  assert.deepEqual(unseal(first, config.encryptionKey, "packet-context"), value);
  const altered = clone(first);
  const bytes = Buffer.from(altered.data, "base64");
  bytes[0] ^= 1;
  altered.data = bytes.toString("base64");
  assert.throws(() => unseal(altered, config.encryptionKey, "packet-context"), isStatus(503));
  assert.throws(() => unseal(first, config.encryptionKey, "different-context"), isStatus(503));
  assert.throws(() => unseal(first, "88".repeat(32), "packet-context"), isStatus(503));
});

test("API guards every private operation and keeps reviewer and transfer credentials separate", async () => {
  const config = makeConfig();
  let calls = 0;
  const service = Object.fromEntries(["load", "saveDraft", "submit", "publish", "transfer", "limitLogin"]
    .map((name) => [name, async () => { calls++; return {}; }]));
  const sameOrigin = { origin: config.origin, "content-type": "application/json" };
  const cases = [
    { action: "state", status: 401 },
    { action: "draft", method: "PUT", headers: sameOrigin, body: "{}", status: 401 },
    { action: "submit", method: "POST", headers: sameOrigin, body: "{}", status: 401 },
    { action: "publish", method: "POST", headers: sameOrigin, body: "{}", status: 401 },
    { action: "transfer", headers: { cookie: COOKIE + "=" + issueSession(config) }, status: 401 },
    { action: "state", headers: { authorization: "Bearer " + config.transferToken }, status: 401 },
    { action: "state", headers: { host: "preview.example.net" }, status: 403 },
    { action: "login", method: "POST", headers: { ...sameOrigin, origin: "https://other.example" }, body: "{}", status: 403 },
    { action: "submit", method: "POST", headers: { "content-type": "application/json" }, body: "{}", status: 403 },
    { action: "draft", method: "GET", status: 405 },
    { action: ["transfer", "extra"], status: 404 }
  ];
  for (const entry of cases) {
    const result = await invoke(config, service, entry);
    assert.equal(result.status, entry.status, JSON.stringify(entry));
    for (const [name, value] of Object.entries(PRIVATE_HEADERS)) assert.equal(result.headers[name.toLowerCase()], value);
  }
  assert.equal(calls, 0);
  const transferred = await invoke(config, service, {
    action: "transfer", headers: { authorization: "Bearer " + config.transferToken }
  });
  assert.equal(transferred.status, 200);
  assert.equal(calls, 1);
});

test("login issues a protected session only after rate accounting and correct password verification", async () => {
  const password = "synthetic review passphrase";
  const config = makeConfig({ passwordHash: await passwordHash(password, "99".repeat(16)) });
  const attempts = [];
  const service = { limitLogin: async (ip) => { attempts.push(ip); } };
  const headers = { origin: config.origin, "content-type": "application/json", "x-nf-client-connection-ip": "192.0.2.10" };
  const invalid = await invoke(config, service, { action: "login", method: "POST", headers, body: JSON.stringify({ password: "wrong" }) });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.headers["set-cookie"], undefined);
  const valid = await invoke(config, service, { action: "login", method: "POST", headers, body: JSON.stringify({ password }) });
  assert.equal(valid.status, 200);
  assert.deepEqual(attempts, ["192.0.2.10", "192.0.2.10"]);
  const cookie = valid.headers["set-cookie"];
  for (const marker of ["Path=/", "HttpOnly", "Secure", "SameSite=Strict"]) assert.ok(cookie.includes(marker));
  assert.equal(authenticated(cookie.split(";")[0], config), true);
  assert.ok(!JSON.stringify(valid).includes(password));
});

test("API bounds streaming requests and rejects duplicate envelopes before invoking state changes", async () => {
  const config = makeConfig();
  let changes = 0;
  const service = { saveDraft: async () => { changes++; } };
  const headers = {
    origin: config.origin, "content-type": "application/json",
    cookie: COOKIE + "=" + issueSession(config)
  };
  const duplicate = await invoke(config, service, {
    action: "draft", method: "PUT", headers, body: '{"answers":{},"revision":0,"revision":1}'
  });
  assert.equal(duplicate.status, 400);
  const oversized = await invoke(config, service, {
    action: "draft", method: "PUT", headers, chunks: [Buffer.alloc(100000, " "), Buffer.alloc(50001, " ")]
  });
  assert.equal(oversized.status, 413);
  assert.equal(changes, 0);
});

test("concurrent draft saves cannot silently overwrite each other or acknowledge a stale revision", async () => {
  const { service, store } = await makeService();
  const left = makeAnswers(false);
  const right = makeAnswers(false);
  left.items.S1.note = "Left synthetic draft.";
  right.items.S1.note = "Right synthetic draft.";
  const results = await Promise.allSettled([service.saveDraft(left, 0), service.saveDraft(right, 0)]);
  assert.equal(results.filter((value) => value.status === "fulfilled").length, 1);
  const rejected = results.find((value) => value.status === "rejected");
  assert.ok(isStatus(409)(rejected.reason));
  const current = await service.load();
  assert.equal(current.revision, 1);
  assert.ok(["Left synthetic draft.", "Right synthetic draft."].includes(current.draft.items.S1.note));
  await assert.rejects(service.saveDraft(makeAnswers(false), 0), isStatus(409));
  assert.ok(store.operations.filter((operation) => operation.operation === "get")
    .every((operation) => operation.options.consistency === "strong"));
});

test("a draft write that was not durably stored must never be reported as saved", async () => {
  const { service, store, stateKey } = await makeService();
  store.phantomKey = stateKey;
  await assert.rejects(service.saveDraft(makeAnswers(false), 0), isStatus(503));
  const loaded = await service.load();
  assert.equal(loaded.revision, 0);
  assert.equal(loaded.draft, null);
});

test("same-byte concurrent submissions converge to one immutable receipt", async () => {
  const { service, store } = await makeService();
  const raw = JSON.stringify(makeAnswers(), null, 2) + "\r\n";
  const results = await Promise.all([service.submit(raw, 0), service.submit(raw, 0)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].revision, 1);
  assert.equal(results[0].receipt.submission_sha256, hash(raw));
  assert.equal(results[0].receipt.submitted_at, "2026-12-12T12:00:00.000Z");
  const transfer = await service.transfer();
  assert.deepEqual(Object.keys(transfer).sort(), ["delivery", "githubUrl", "raw_base64", "receipt"]);
  assert.equal(Buffer.from(transfer.raw_base64, "base64").toString("utf8"), raw);
  assert.deepEqual((await service.submit(raw, -123)).receipt, transfer.receipt);
  await assert.rejects(service.submit(JSON.stringify(makeAnswers()), 1), isStatus(409));
  await assert.rejects(service.saveDraft(makeAnswers(false), 1), isStatus(409));
  const stored = JSON.stringify([...store.entries.values()]);
  assert.ok(!stored.includes(PRIVATE_TEXT));
  assert.ok(!stored.includes(PRIVATE_NOTE));
  const loaded = await service.load();
  assert.equal(loaded.draft, null);
  assert.ok(!JSON.stringify(loaded).includes(PRIVATE_NOTE));
  assert.equal(Object.hasOwn(loaded, "raw"), false);
  assert.equal(Object.hasOwn(loaded, "packet"), false);
  store.entries.delete("v1/packets/" + hash(packetRaw));
  assert.deepEqual((await service.load()).receipt, transfer.receipt);
});

test("different concurrent final submissions accept exactly one without merging human responses", async () => {
  const { service } = await makeService();
  const first = makeAnswers();
  const second = makeAnswers();
  second.items.S1.voice = "B";
  const raws = [JSON.stringify(first), JSON.stringify(second)];
  const results = await Promise.allSettled(raws.map((raw) => service.submit(raw, 0)));
  assert.equal(results.filter((value) => value.status === "fulfilled").length, 1);
  assert.ok(isStatus(409)(results.find((value) => value.status === "rejected").reason));
  const accepted = await service.transfer();
  const acceptedRaw = Buffer.from(accepted.raw_base64, "base64").toString("utf8");
  assert.ok(raws.includes(acceptedRaw));
  assert.equal(accepted.receipt.submission_sha256, hash(acceptedRaw));
});

test("a concurrent draft and final submission cannot reopen or overwrite a completed review", async () => {
  const { service } = await makeService();
  const raw = JSON.stringify(makeAnswers());
  const results = await Promise.allSettled([service.saveDraft(makeAnswers(false), 0), service.submit(raw, 0)]);
  assert.equal(results.filter((value) => value.status === "fulfilled").length, 1);
  assert.ok(isStatus(409)(results.find((value) => value.status === "rejected").reason));
  let loaded = await service.load();
  if (!loaded.receipt) await service.submit(raw, loaded.revision);
  loaded = await service.load();
  await assert.rejects(service.saveDraft(makeAnswers(false), loaded.revision), isStatus(409));
  assert.equal((await service.transfer()).receipt.submission_sha256, hash(raw));
});

test("a lost storage response is retry-safe and phantom final writes fail closed", async () => {
  const { service, store, stateKey } = await makeService();
  const raw = JSON.stringify(makeAnswers());
  store.timeoutAfterCommitKey = stateKey;
  await assert.rejects(service.submit(raw, 0), /Synthetic response lost/);
  const retry = await service.submit(raw, 0);
  assert.equal(retry.revision, 1);
  assert.equal(retry.receipt.submission_sha256, hash(raw));
  const second = await makeService();
  second.store.phantomKey = second.stateKey;
  await assert.rejects(second.service.submit(raw, 0), isStatus(503));
  await assert.rejects(second.service.transfer(), isStatus(404));
});

test("GitHub publication refuses public repositories, missing credentials, and a conflicting existing receipt", async () => {
  for (const options of [
    { github: { isPrivate: false }, token: "synthetic-server-only-token", expectedCalls: 1 },
    { github: {}, token: undefined, expectedCalls: 0 },
    { github: { conflictingFile: true }, token: "synthetic-server-only-token", expectedCalls: 2 }
  ]) {
    const remote = githubFake(options.github);
    const { service } = await makeService({ config: makeConfig({ githubToken: options.token }), fetch: remote.fetch });
    await service.submit(JSON.stringify(makeAnswers()), 0);
    const result = await service.publish();
    assert.equal(result.delivery, "pending");
    assert.equal(result.githubUrl, null);
    assert.equal(remote.putCount, 0);
    assert.equal(remote.calls.length, options.expectedCalls);
  }
});

test("publication survives GitHub accepting a receipt and losing its response without duplicating or leaking answers", async () => {
  const remote = githubFake({ timeoutAfterCreate: true });
  const { service, config } = await makeService({ fetch: remote.fetch });
  const raw = JSON.stringify(makeAnswers(), null, 2) + "\n";
  const accepted = await service.submit(raw, 0);
  assert.equal((await service.publish()).delivery, "pending");
  assert.equal(remote.putCount, 1);
  const published = await service.publish();
  assert.equal(published.delivery, "published");
  assert.equal(remote.putCount, 1);
  assert.deepEqual(published.receipt, accepted.receipt);
  assert.equal(published.githubUrl,
    "https://github.com/Tran-Steven/llm/blob/" + config.branch + "/reviews/human-submissions/" + hash(raw) + ".json");
  const committed = Buffer.from([...remote.files.values()][0], "base64").toString("utf8");
  assert.deepEqual(JSON.parse(committed), accepted.receipt);
  for (const privateValue of [PRIVATE_TEXT, PRIVATE_NOTE, config.transferToken, config.encryptionKey, config.githubToken]) {
    assert.ok(!committed.includes(privateValue));
  }
  assert.equal(Object.hasOwn(JSON.parse(committed), "items"), false);
  assert.equal(Buffer.from((await service.transfer()).raw_base64, "base64").toString("utf8"), raw);
  const count = remote.calls.length;
  assert.equal((await service.publish()).delivery, "published");
  assert.equal(remote.calls.length, count);
});

test("concurrent publication workers converge on the same receipt and never overwrite an existing file", async () => {
  const remote = githubFake();
  const { service } = await makeService({ fetch: remote.fetch });
  await service.submit(JSON.stringify(makeAnswers()), 0);
  const results = await Promise.all([service.publish(), service.publish()]);
  assert.ok(results.every((result) => result.delivery === "published"));
  assert.deepEqual(results[0].receipt, results[1].receipt);
  assert.equal(remote.files.size, 1);
  for (const call of remote.calls.filter((entry) => entry.init.method === "PUT")) {
    assert.equal(Object.hasOwn(JSON.parse(call.init.body), "sha"), false);
  }
});

test("login attempt limits persist across service instances and reset only in the next window", async () => {
  let now = Date.parse("2026-12-12T12:00:00.000Z");
  const { config, store, service } = await makeService({ now: () => now });
  const other = createService(config, { store, now: () => now });
  for (let index = 0; index < 8; index++) await (index % 2 ? other : service).limitLogin("192.0.2.1");
  await assert.rejects(other.limitLogin("192.0.2.1"), isStatus(429));
  now += 15 * 60 * 1000;
  await other.limitLogin("192.0.2.1");
});


test("a verifier reading a superseding draft or final reports a conflict", async () => {
  for (const final of [false, true]) {
    const { service, store, stateKey } = await makeService();
    const set = store.setJSON.bind(store);
    let interleaved = false;
    store.setJSON = async (key, data, condition) => {
      const saved = await set(key, data, condition);
      if (key === stateKey && !interleaved) {
        interleaved = true;
        const later = makeAnswers(final);
        later.items.S1.note = "Separate synthetic edit";
        if (final) await service.submit(JSON.stringify(later), 1);
        else await service.saveDraft(later, 1);
      }
      return saved;
    };
    await assert.rejects(service.saveDraft(makeAnswers(false), 0), isStatus(409));
    const view = await service.load();
    assert.equal(view.revision, 2);
    if (final) assert.ok(view.receipt);
    else assert.equal(view.draft.items.S1.note, "Separate synthetic edit");
  }
});

test("unexpected deployment contexts, credentials and evidence branches cannot open the gate", () => {
  const config = makeConfig();
  const env = {
    REVIEW_ENABLED: "1", REVIEW_ORIGIN: config.origin, REVIEW_PASSWORD_HASH: config.passwordHash,
    REVIEW_SESSION_SECRET: config.sessionSecret, REVIEW_ENCRYPTION_KEY: config.encryptionKey,
    REVIEW_TRANSFER_TOKEN: config.transferToken, REVIEW_GITHUB_TOKEN: "github_pat_" + "x".repeat(48),
    SITE_NAME: "cozy-licorice-364ca4"
  };
  assert.equal(configFromEnv(env).host, config.host);
  for (const override of [
    { CONTEXT: "deploy-preview" }, { CONTEXT: "branch-deploy" }, { SITE_NAME: "other" },
    { REVIEW_ORIGIN: "https://preview.example" }, { REVIEW_GITHUB_BRANCH: "evidence/other" },
    { REVIEW_SESSION_SECRET: env.REVIEW_TRANSFER_TOKEN }, { REVIEW_GITHUB_TOKEN: "broad-credential" },
    { REVIEW_GITHUB_TOKEN: "" }, { NETLIFY_DEV: "true" },
  ]) assert.throws(() => configFromEnv({ ...env, ...override }), isStatus(503));
});

test("a production hold preserves authenticated final answers for one later receipt", async () => {
  const base = makeConfig();
  const env = {
    REVIEW_ENABLED: "1", REVIEW_ORIGIN: base.origin, REVIEW_PASSWORD_HASH: base.passwordHash,
    REVIEW_SESSION_SECRET: base.sessionSecret, REVIEW_ENCRYPTION_KEY: base.encryptionKey,
    REVIEW_TRANSFER_TOKEN: base.transferToken, REVIEW_GITHUB_BRANCH: base.branch,
    REVIEW_STORE_NAME: "persona-human-review-v1", REVIEW_RECEIPT_MODE: "hold",
    SITE_NAME: "cozy-licorice-364ca4", CONTEXT: "production"
  };
  const token = "github_pat_" + "x".repeat(48);
  for (const change of [
    { REVIEW_RECEIPT_MODE: undefined }, { REVIEW_RECEIPT_MODE: "github" },
    { REVIEW_RECEIPT_MODE: "other" }, { REVIEW_GITHUB_TOKEN: token },
    { REVIEW_GITHUB_TOKEN: "" }, { REVIEW_GITHUB_BRANCH: undefined },
    { REVIEW_STORE_NAME: undefined }, { REVIEW_ENABLED: "0" }, { CONTEXT: "deploy-preview" },
    { REVIEW_PASSWORD_HASH: undefined }, { REVIEW_SESSION_SECRET: undefined },
    { REVIEW_TRANSFER_TOKEN: undefined }, { REVIEW_ENCRYPTION_KEY: undefined }
  ]) assert.throws(() => configFromEnv({ ...env, ...change }), isStatus(503));

  const held = configFromEnv(env);
  assert.equal(held.githubToken, undefined);
  const resumed = configFromEnv({ ...env, REVIEW_RECEIPT_MODE: "github", REVIEW_GITHUB_TOKEN: token });
  assert.equal(resumed.githubToken, token);
  const remote = githubFake();
  const config = { ...held, packetSha: base.packetSha, storeName: base.storeName };
  const { service, store } = await makeService({ config, fetch: remote.fetch });
  assert.equal((await invoke(config, service, { action: "state" })).status, 401);
  const headers = { origin: config.origin, "content-type": "application/json",
    cookie: COOKIE + "=" + issueSession(config) };
  const raw = JSON.stringify(makeAnswers());
  const accepted = await invoke(config, service, { method: "POST", action: "submit", headers,
    body: JSON.stringify({ answersRaw: raw, revision: 0 }) });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.receipt.submission_sha256, hash(raw));
  assert.equal(accepted.body.delivery, "pending");
  assert.equal((await service.publish()).delivery, "pending");
  assert.equal(remote.calls.length, 0);
  assert.equal((await service.load()).packet, undefined);
  await assert.rejects(service.saveDraft(makeAnswers(false), 1), isStatus(409));

  // Reopen the same synthetic store with the existing fake GitHub adapter.
  const release = createService({ ...resumed, packetSha: base.packetSha,
    storeName: base.storeName, githubToken: base.githubToken }, { store, fetch: remote.fetch });
  const delivered = await release.publish();
  assert.equal(delivered.delivery, "published");
  assert.deepEqual(delivered.receipt, accepted.body.receipt);
  assert.equal((await release.publish()).delivery, "published");
  assert.equal(remote.putCount, 1);
  assert.equal(Buffer.from((await release.transfer()).raw_base64, "base64").toString("utf8"), raw);
});

test("invalid encoding cannot be converted into a different review", async () => {
  const { service, config } = await makeService();
  const headers = { origin: config.origin, "content-type": "application/json",
    cookie: COOKIE + "=" + issueSession(config) };
  const answers = makeAnswers(false);
  answers.items.S1.note = "SPLIT";
  const [a, b] = JSON.stringify({ answers, revision: 0 }).split("SPLIT");
  const result = await invoke(config, service, { method: "PUT", action: "draft", headers,
    chunks: [Buffer.from(a), Buffer.from([0xff]), Buffer.from(b)] });
  assert.equal(result.status, 400);
  assert.equal((await service.load()).revision, 0);
});


test("the preview build gate rejects even a valid synthetic session or transfer header", async () => {
  const config = makeConfig();
  const headers = { cookie: COOKIE + "=" + issueSession(config), authorization: "Bearer " + config.transferToken };
  let touched = false;
  const blocked = () => { touched = true; };
  for (const action of ["state", "transfer"]) {
    const result = await invoke(config, { load: blocked, transfer: blocked }, { action, headers, deploymentAllowed: false });
    assert.equal(result.status, 503);
  }
  assert.equal(touched, false);
});

test("an authenticated edit survives a new service instance and a lost receipt response", async () => {
  const gh = githubFake({ timeoutAfterCreate: true });
  const password = require("node:crypto").randomBytes(20).toString("hex");
  const config = makeConfig({ passwordHash: await passwordHash(password) });
  const { store } = await makeService({ config, fetch: gh.fetch });
  const request = (action, method, headers, body) => invoke(config, createService(config, {
    store, fetch: gh.fetch
  }), { action, method, headers, body: body === undefined ? "" : JSON.stringify(body) });
  const mutation = { origin: config.origin, "content-type": "application/json" };
  async function signIn() {
    const session = await request("login", "POST", mutation, { password });
    assert.equal(session.status, 200);
    return { ...mutation, cookie: session.headers["set-cookie"].split(";")[0] };
  }
  const left = await signIn(), right = await signIn();
  const draft = makeAnswers(false);
  draft.items.S1.note = "synthetic draft";
  const saved = await request("draft", "PUT", left, { revision: 0, answers: draft });
  assert.equal(saved.status, 200);
  assert.equal((await request("state", "GET", right)).body.draft.items.S1.note, draft.items.S1.note);
  assert.equal((await request("draft", "PUT", right, { revision: 0, answers: draft })).status, 409);
  const answersRaw = JSON.stringify(makeAnswers()) + "\r\n ";
  const submission = { revision: saved.body.revision, answersRaw };
  const first = await request("submit", "POST", right, submission);
  assert.equal(first.status, 200);
  assert.equal(first.body.delivery, "pending");
  assert.equal((await request("transfer", "GET", right)).status, 401);
  const retry = await request("submit", "POST", right, submission);
  assert.equal(retry.body.delivery, "published");
  assert.equal(gh.putCount, 1);
  assert.equal((await request("submit", "POST", left, { ...submission, answersRaw: answersRaw + " " })).status, 409);
  const transfer = await request("transfer", "GET", { authorization: "Bearer " + config.transferToken });
  assert.equal(hash(Buffer.from(transfer.body.raw_base64, "base64")), hash(answersRaw));
  assert.equal(transfer.body.receipt.submission_sha256, first.body.receipt.submission_sha256);
  assert.equal((await request("state", "GET", left)).body.draft, null);
});
