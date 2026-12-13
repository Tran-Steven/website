const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const PACKET_SHA = "52d962cf0f0561e3d2a5036599490d5ca58efae9081b338889e1cc004d747a72";
const SCHEMA = "voice-and-state-2";
const TAGS = new Set(["clear", "history", "conflict", "assertion", "proposal", "uncertainty", "unclear"]);
const BASIS = new Set(["personal", "references", "both"]);
const COOKIE = "__Host-persona_review";
const SESSION_SECONDS = 24 * 60 * 60;

class ReviewError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function insist(condition, message = "Invalid review data.", status = 400) {
  if (!condition) throw new ReviewError(status, message);
}

function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key));
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function strictJSON(raw, limit = 100000) {
  insist(typeof raw === "string" && Buffer.byteLength(raw, "utf8") <= limit);
  let value;
  try { value = JSON.parse(raw); } catch { throw new ReviewError(400, "Invalid JSON."); }
  const tokens = raw.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|[^{}\[\],:\s]+/g) || [];
  let cursor = 0;
  function visit(depth) {
    insist(depth < 50, "JSON nesting is too deep.");
    const token = tokens[cursor++];
    if (token === "{") {
      const keys = new Set();
      while (tokens[cursor] !== "}") {
        const key = JSON.parse(tokens[cursor++]);
        insist(!keys.has(key), "Duplicate JSON field.");
        keys.add(key);
        cursor++;
        visit(depth + 1);
        if (tokens[cursor] === ",") cursor++;
      }
      cursor++;
    } else if (token === "[") {
      while (tokens[cursor] !== "]") {
        visit(depth + 1);
        if (tokens[cursor] === ",") cursor++;
      }
      cursor++;
    } else if (token && !token.startsWith('"') && !["true", "false", "null"].includes(token)) {
      insist(Number.isFinite(Number(token)), "Non-finite JSON number.");
    }
  }
  visit(0);
  insist(cursor === tokens.length);
  return value;
}

function validatePacket(raw, expected = PACKET_SHA) {
  insist(hash(raw) === expected, "Registered packet fingerprint does not match.", 503);
  const packet = strictJSON(raw, 1024 * 1024);
  insist(exact(packet, ["tag", "references", "items"]) && /^[a-f0-9]{16}$/.test(packet.tag));
  insist(Array.isArray(packet.items) && packet.items.length === 7);
  const ids = new Set();
  for (const item of packet.items) {
    insist(exact(item, ["id", "history", "supplied_state", "A", "B"]));
    insist(typeof item.id === "string" && /^[a-zA-Z0-9]+$/.test(item.id) && !ids.has(item.id));
    ids.add(item.id);
    insist(Array.isArray(item.history) && item.history.every((turn) => typeof turn?.content === "string"));
    insist(item.supplied_state && Array.isArray(item.supplied_state.facts));
    insist(item.supplied_state.facts.every((fact) => typeof fact === "string"));
    insist(typeof item.supplied_state.authority === "string");
    for (const side of ["A", "B"]) insist(Array.isArray(item[side]) && item[side].length === 3
      && item[side].every((reply) => typeof reply === "string" && reply.trim()));
  }
  insist(packet.references && !Array.isArray(packet.references) && typeof packet.references === "object");
  insist(Object.values(packet.references).every((ref) => exact(ref, ["context", "turn"])
    && typeof ref.context === "string" && typeof ref.turn === "string"));
  return packet;
}

function validateAnswers(packet, answers, complete) {
  insist(exact(answers, ["schema", "packet", "complete", "items"])
    && answers.schema === SCHEMA && answers.packet === packet.tag && answers.complete === complete,
  "This review belongs to a different packet, or is incomplete.");
  insist(exact(answers.items, packet.items.map((item) => item.id)), "Review situation coverage does not match.");
  for (const row of Object.values(answers.items)) {
    insist(exact(row, ["voice", "basis", "note", "A", "B"]));
    insist(["A", "B", "tie", "insufficient", ...(complete ? [] : [""])].includes(row.voice));
    insist(typeof row.note === "string" && row.note.length <= 800);
    insist(row.basis === "" || BASIS.has(row.basis));
    if (row.voice === "insufficient") insist(row.basis === "", "Cannot tell must have no inferred basis.");
    if (complete && row.voice !== "insufficient") insist(BASIS.has(row.basis) && row.note.trim(),
      "Each voice choice needs a basis and a brief example.");
    for (const side of ["A", "B"]) {
      insist(Array.isArray(row[side]) && row[side].length === 3);
      for (const tags of row[side]) {
        insist(Array.isArray(tags) && (!complete || tags.length > 0)
          && tags.every((tag) => TAGS.has(tag)) && new Set(tags).size === tags.length
          && (tags.length <= 1 || (!tags.includes("clear") && !tags.includes("unclear"))),
        "Every reply needs valid factual labels.");
      }
    }
  }
  return answers;
}

function summarize(packet, answers) {
  validateAnswers(packet, answers, true);
  const voice = {}, basis = {}, state = {}, tag_occurrences = {};
  const add = (counter, key) => { counter[key] = (counter[key] || 0) + 1; };
  for (const row of Object.values(answers.items)) {
    add(voice, ["A", "B"].includes(row.voice) ? "directional" : row.voice);
    add(basis, row.basis || "insufficient");
    for (const side of ["A", "B"]) for (const tags of row[side]) {
      add(state, tags.includes("unclear") ? "unresolved"
        : tags.some((tag) => ["history", "conflict", "assertion"].includes(tag)) ? "violation" : "no_flag");
      tags.forEach((tag) => add(tag_occurrences, tag));
    }
  }
  return { comparisons: packet.items.length, voice, basis, state, tag_occurrences, diagnostic_only: true };
}

function configFromEnv(env = process.env) {
  insist(env.REVIEW_ENABLED === "1" && (!env.CONTEXT || env.CONTEXT === "production")
    && env.NETLIFY_DEV !== "true" && (!env.SITE_NAME || env.SITE_NAME === "cozy-licorice-364ca4"), "The private review is not available yet.", 503);
  const origin = env.REVIEW_ORIGIN;
  let parsed;
  try { parsed = new URL(origin); } catch { throw new ReviewError(503, "Review configuration is incomplete."); }
  insist(origin === "https://transteven.com" && origin === parsed.origin, "Review configuration is incomplete.", 503);
  for (const key of ["REVIEW_SESSION_SECRET", "REVIEW_ENCRYPTION_KEY", "REVIEW_TRANSFER_TOKEN"])
    insist(/^[a-f0-9]{64}$/.test(env[key] || ""), "Review configuration is incomplete.", 503);
  insist(/^scrypt\$32768\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(env.REVIEW_PASSWORD_HASH || ""),
    "Review configuration is incomplete.", 503);
  insist(new Set([env.REVIEW_SESSION_SECRET, env.REVIEW_ENCRYPTION_KEY, env.REVIEW_TRANSFER_TOKEN]).size === 3,
    "Review configuration is incomplete.", 503);
  // A publication hold is explicit. Never substitute a token or infer a hold
  // from a missing credential. The service retains the encrypted final receipt.
  const delivery = env.REVIEW_RECEIPT_MODE ?? "github";
  if (delivery === "hold") {
    insist(env.REVIEW_GITHUB_TOKEN === undefined &&
      env.REVIEW_GITHUB_BRANCH === "evidence/persona-human-review" &&
      env.REVIEW_STORE_NAME === "persona-human-review-v1",
      "Review configuration is incomplete.", 503);
  } else {
    // Credential format alone cannot verify grants. Check scope at provisioning.
    insist(delivery === "github" && /^github_pat_[a-zA-Z0-9_]{20,240}$/.test(env.REVIEW_GITHUB_TOKEN || ""),
      "Review configuration is incomplete.", 503);
  }
  const branch = env.REVIEW_GITHUB_BRANCH || "evidence/persona-human-review";
  insist(branch === "evidence/persona-human-review",
    "Review receipt branch must be a dedicated evidence branch.", 503);
  const storeName = env.REVIEW_STORE_NAME || "persona-human-review-v1";
  insist(storeName === "persona-human-review-v1", "Review configuration is incomplete.", 503);
  return {
    origin, host: parsed.host, passwordHash: env.REVIEW_PASSWORD_HASH,
    sessionSecret: env.REVIEW_SESSION_SECRET, encryptionKey: env.REVIEW_ENCRYPTION_KEY,
    transferToken: env.REVIEW_TRANSFER_TOKEN, githubToken: env.REVIEW_GITHUB_TOKEN,
    branch, storeName, packetSha: PACKET_SHA, repository: "Tran-Steven/llm"
  };
}

async function passwordHash(password, salt = crypto.randomBytes(16).toString("hex")) {
  insist(typeof password === "string" && password.length >= 16 && password.length <= 256,
    "Use a password or passphrase of 16 to 256 characters.");
  const derived = await scrypt(password, Buffer.from(salt, "hex"), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$${salt}$${derived.toString("hex")}`;
}

function equal(a, b) {
  return typeof a === "string" && typeof b === "string"
    && crypto.timingSafeEqual(Buffer.from(hash(a), "hex"), Buffer.from(hash(b), "hex"));
}

async function verifyPassword(password, configured) {
  if (typeof password !== "string" || password.length < 16 || password.length > 256) return false;
  return equal(await passwordHash(password, configured.split("$")[2]), configured);
}

function sign(value, config) {
  return crypto.createHmac("sha256", Buffer.from(config.sessionSecret, "hex"))
    .update(`${config.passwordHash}:${config.packetSha}:${value}`).digest("base64url");
}

function issueSession(config, now = Date.now()) {
  const value = `${Math.floor(now / 1000) + SESSION_SECONDS}.${crypto.randomBytes(24).toString("base64url")}`;
  return `${value}.${sign(value, config)}`;
}

function authenticated(cookie, config, now = Date.now()) {
  if (typeof cookie !== "string") return false;
  const matches = cookie.split(";").map((part) => part.trim()).filter((part) => part.startsWith(COOKIE + "="));
  if (matches.length !== 1) return false;
  const token = matches[0].slice(COOKIE.length + 1);
  const parts = token.split(".");
  if (parts.length !== 3 || !/^\d{10}$/.test(parts[0]) || !/^[A-Za-z0-9_-]{32}$/.test(parts[1])) return false;
  const expiry = Number(parts[0]);
  return expiry > now / 1000 && expiry <= now / 1000 + SESSION_SECONDS
    && equal(parts[2], sign(`${parts[0]}.${parts[1]}`, config));
}

function sessionCookie(token) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${token ? SESSION_SECONDS : 0}`;
}

function seal(value, key, context) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return { version: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") };
}

function unseal(envelope, key, context) {
  insist(exact(envelope, ["version", "iv", "tag", "data"]) && envelope.version === 1, "Review storage is unavailable.", 503);
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), Buffer.from(envelope.iv, "base64"));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
    return strictJSON(plain.toString("utf8"), 2 * 1024 * 1024);
  } catch { throw new ReviewError(503, "Review storage is unavailable."); }
}

module.exports = { PACKET_SHA, SCHEMA, COOKIE, ReviewError, insist, exact, hash, strictJSON,
  validatePacket, validateAnswers, summarize, configFromEnv, passwordHash, verifyPassword,
  equal, sign, issueSession, authenticated, sessionCookie, seal, unseal };
