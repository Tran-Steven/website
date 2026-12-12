const {
  SCHEMA, ReviewError, insist, hash, strictJSON, validatePacket, validateAnswers,
  summarize, seal, unseal, sign
} = require("./core.cjs");

function runtimeStore(config) {
  const { getStore } = require("@netlify/blobs");
  return getStore({ name: config.storeName, consistency: "strong", region: "us-east-2" });
}

function createService(config, options = {}) {
  const store = options.store || runtimeStore(config);
  const fetcher = options.fetch || globalThis.fetch;
  const now = options.now || Date.now;
  const packetKey = `v1/packets/${config.packetSha}`;
  const stateKey = `v1/reviews/${config.packetSha}`;

  async function read(key) {
    const item = await store.getWithMetadata(key, { type: "json", consistency: "strong" });
    return item ? { value: unseal(item.data, config.encryptionKey, key), etag: item.etag } : null;
  }

  async function write(key, value, etag) {
    return store.setJSON(key, seal(value, config.encryptionKey, key),
      etag ? { onlyIfMatch: etag } : { onlyIfNew: true });
  }

  async function packet() {
    const stored = await read(packetKey);
    insist(stored && typeof stored.value.raw === "string", "The review packet has not been installed yet.", 503);
    return validatePacket(stored.value.raw, config.packetSha);
  }

  async function state() {
    return await read(stateKey) || { etag: null, value: {
      revision: 0, savedAt: null, draft: null, final: null, delivery: null, githubUrl: null
    } };
  }

  function publicState(value) {
    return {
      revision: value.revision, savedAt: value.savedAt,
      draft: value.final ? null : value.draft,
      receipt: value.final?.receipt || null,
      delivery: value.delivery, githubUrl: value.githubUrl
    };
  }

  async function load() {
    const current = await state();
    const visible = publicState(current.value);
    // Receipt recovery never needs to re-send (or even re-open) the conversations.
    if (current.value.final) return visible;
    return { packet: await packet(), ...visible };
  }

  async function saveDraft(answers, revision) {
    const original = await packet();
    validateAnswers(original, answers, false);
    const current = await state();
    insist(!current.value.final, "This review has already been submitted.", 409);
    insist(Number.isSafeInteger(revision) && revision === current.value.revision,
      "A newer saved review exists. Reload it before continuing.", 409);
    const next = { ...current.value, draft: answers, revision: revision + 1, savedAt: new Date(now()).toISOString() };
    const result = await write(stateKey, next, current.etag);
    insist(result.modified, "A newer saved review exists. Reload it before continuing.", 409);
    const verified = await state();
    insist(verified.value.revision <= next.revision && !verified.value.final,
      "A newer saved review exists. Reload it before continuing.", 409);
    insist(verified.value.revision === next.revision
      && JSON.stringify(verified.value.draft) === JSON.stringify(answers),
    "Saved progress could not be confirmed. Keep this page open and retry.", 503);
    return { revision: next.revision, savedAt: next.savedAt };
  }

  async function submit(raw, revision) {
    const original = await packet();
    const answers = validateAnswers(original, strictJSON(raw), true);
    const submissionSha = hash(raw);
    const current = await state();
    if (current.value.final) {
      insist(current.value.final.receipt.submission_sha256 === submissionSha,
        "A different final review has already been accepted.", 409);
      return publicState(current.value);
    }
    insist(Number.isSafeInteger(revision) && revision === current.value.revision,
      "A newer saved review exists. Reload it before submitting.", 409);
    const submittedAt = new Date(now()).toISOString();
    const receipt = {
      schema: "persona-hosted-review-receipt-1", protocol: SCHEMA, transport: "website-review-v1",
      packet_sha256: config.packetSha, submission_sha256: submissionSha,
      submitted_at: submittedAt, status: "submitted_pending_private_import", diagnostic_only: true,
      summary: summarize(original, answers)
    };
    const next = {
      ...current.value, revision: revision + 1, savedAt: submittedAt, draft: null,
      final: { raw, receipt }, delivery: "pending", githubUrl: null
    };
    const result = await write(stateKey, next, current.etag);
    if (!result.modified) {
      const winner = await state();
      insist(winner.value.final?.receipt.submission_sha256 === submissionSha,
        "This review changed while it was being submitted. Reload its current status.", 409);
      return publicState(winner.value);
    }
    const verified = await state();
    insist(verified.value.final?.raw === raw
      && verified.value.final.receipt.submission_sha256 === submissionSha,
    "Submission confirmation is unavailable. Retry the same submission.", 503);
    return publicState(verified.value);
  }

  async function limitLogin(ip) {
    const key = "v1/login-rate";
    const window = Math.floor(now() / (15 * 60 * 1000));
    const identity = sign(String(ip || "unknown"), config);
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await read(key);
      const rate = current?.value.window === window ? current.value : { window, total: 0, clients: {} };
      insist(rate.total < 64 && (rate.clients[identity] || 0) < 8,
        "Too many sign-in attempts. Try again in 15 minutes.", 429);
      rate.total++;
      rate.clients[identity] = (rate.clients[identity] || 0) + 1;
      if ((await write(key, rate, current?.etag)).modified) return;
    }
    throw new ReviewError(429, "Sign-in is busy. Try again shortly.");
  }

  async function github(path, init = {}, signal) {
    const response = await fetcher(`https://api.github.com/repos/${config.repository}${path}`, {
      ...init, redirect: "error", signal: signal || AbortSignal.timeout(6500),
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${config.githubToken}`, "Content-Type": "application/json",
        "User-Agent": "persona-review-receipt", ...(init.headers || {}) }
    });
    return response;
  }

  async function publish() {
    const initial = await state();
    if (!initial.value.final || initial.value.delivery === "published") return publicState(initial.value);
    if (!config.githubToken) return publicState(initial.value);
    const receipt = initial.value.final.receipt;
    const raw = JSON.stringify(receipt, null, 2) + "\n";
    const path = `reviews/human-submissions/${receipt.submission_sha256}.json`;
    const apiPath = `/contents/${path}`;
    const encoded = encodeURIComponent(config.branch);
    const signal = AbortSignal.timeout(6500);
    try {
      const repository = await github("", {}, signal);
      if (!repository.ok || (await repository.json()).private !== true) return publicState(initial.value);
      let existing = await github(`${apiPath}?ref=${encoded}`, {}, signal);
      if (existing.status === 404) {
        const created = await github(apiPath, {
          method: "PUT", body: JSON.stringify({
            message: "Record submitted human calibration receipt",
            content: Buffer.from(raw, "utf8").toString("base64"), branch: config.branch
          })
        }, signal);
        if (!created.ok && ![409, 422].includes(created.status)) return publicState(initial.value);
        existing = await github(`${apiPath}?ref=${encoded}`, {}, signal);
      }
      if (!existing.ok) return publicState(initial.value);
      const file = await existing.json();
      if (file.encoding !== "base64" || Buffer.from(file.content, "base64").toString("utf8") !== raw)
        return publicState(initial.value);
      const githubUrl = `https://github.com/${config.repository}/blob/${config.branch}/${path}`;
      for (let attempt = 0; attempt < 3; attempt++) {
        const current = await state();
        if (current.value.final?.receipt.submission_sha256 !== receipt.submission_sha256)
          return publicState(current.value);
        if (current.value.delivery === "published") return publicState(current.value);
        const next = { ...current.value, delivery: "published", githubUrl };
        if ((await write(stateKey, next, current.etag)).modified) return publicState(next);
      }
    } catch {}
    return publicState((await state()).value);
  }

  async function transfer() {
    const current = await state();
    insist(current.value.final, "No completed review has been submitted.", 404);
    const { receipt, raw } = current.value.final;
    insist(hash(raw) === receipt.submission_sha256, "Submission fingerprint does not match.", 503);
    return { receipt, raw_base64: Buffer.from(raw, "utf8").toString("base64"),
      delivery: current.value.delivery, githubUrl: current.value.githubUrl };
  }

  async function seed(raw) {
    validatePacket(raw, config.packetSha);
    const current = await read(packetKey);
    if (current) {
      insist(current.value.raw === raw, "A different packet is already stored.", 409);
      return { packet_sha256: hash(raw), existing: true };
    }
    const result = await write(packetKey, { raw }, null);
    const verified = await read(packetKey);
    insist(verified?.value.raw === raw, "Packet installation could not be verified.", 503);
    return { packet_sha256: hash(raw), existing: !result.modified };
  }

  return { load, saveDraft, submit, limitLogin, publish, transfer, seed };
}

module.exports = { createService, runtimeStore };
