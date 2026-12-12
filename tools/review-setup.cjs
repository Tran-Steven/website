const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const readline = require("node:readline");
const core = require("../lib/review/core.cjs");
const { createService } = require("../lib/review/service.cjs");

function hiddenPassword(prompt) {
  core.insist(process.stdin.isTTY, "A terminal is required for password entry.");
  return new Promise((resolve, reject) => {
    let value = "";
    process.stdout.write(prompt);
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    function finish(error) {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.removeListener("keypress", keypress);
      process.stdout.write("\n");
      if (error) reject(error); else resolve(value);
    }
    function keypress(text, key = {}) {
      if (key.ctrl && key.name === "c") return finish(new Error("Cancelled."));
      if (key.name === "return" || key.name === "enter") return finish();
      if (key.name === "backspace") { value = value.slice(0, -1); return; }
      if (!key.ctrl && !key.meta && text && !text.includes("\u001b")) value += text;
    }
    process.stdin.on("keypress", keypress);
  });
}

async function main() {
  const [command, filename] = process.argv.slice(2);
  if (command === "credentials") {
    core.insist(filename && path.isAbsolute(filename), "Give an absolute path outside this repository for the private environment file.");
    const root = path.resolve(__dirname, "..");
    const destination = path.resolve(filename);
    core.insist(destination !== root && !destination.startsWith(root + path.sep), "Keep credentials outside the repository.");
    const password = await hiddenPassword("Choose the review password (16+ characters; hidden): ");
    const confirmed = await hiddenPassword("Repeat the password: ");
    core.insist(password === confirmed, "Passwords do not match.");
    const values = {
      REVIEW_ENABLED: "0", REVIEW_ORIGIN: "https://transteven.com",
      REVIEW_PASSWORD_HASH: await core.passwordHash(password),
      REVIEW_SESSION_SECRET: crypto.randomBytes(32).toString("hex"),
      REVIEW_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"),
      REVIEW_TRANSFER_TOKEN: crypto.randomBytes(32).toString("hex"),
      REVIEW_GITHUB_BRANCH: "evidence/persona-human-review", REVIEW_STORE_NAME: "persona-human-review-v1"
    };
    await fs.writeFile(destination, Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n") + "\n",
      { flag: "wx", mode: 0o600 });
    process.stdout.write("Private configuration created. Upload it through the authorized hosting operator; enable only after packet installation and deployment verification.\n");
    return;
  }
  if (command === "seed") {
    core.insist(filename && path.isAbsolute(filename), "Give the absolute private packet path.");
    // Seeding never needs the reviewer password, session, transfer or GitHub credential.
    const config = {
      encryptionKey: process.env.REVIEW_ENCRYPTION_KEY, packetSha: core.PACKET_SHA,
      storeName: "persona-human-review-v1"
    };
    core.insist(/^[a-f0-9]{64}$/.test(config.encryptionKey || "")
      && (!process.env.REVIEW_STORE_NAME || process.env.REVIEW_STORE_NAME === config.storeName),
      "Missing encryption key or unexpected store.");
    core.insist(process.env.NETLIFY_SITE_ID && process.env.NETLIFY_AUTH_TOKEN,
      "The authorized operator needs the Netlify site ID and token in its environment.");
    const site = await fetch("https://api.netlify.com/api/v1/sites/" + encodeURIComponent(process.env.NETLIFY_SITE_ID), {
      headers: { Authorization: "Bearer " + process.env.NETLIFY_AUTH_TOKEN },
      redirect: "error", signal: AbortSignal.timeout(10000)
    });
    const owner = site.ok && await site.json();
    core.insist(owner && owner.id === process.env.NETLIFY_SITE_ID && owner.name === "cozy-licorice-364ca4"
      && owner.custom_domain === "transteven.com", "The deployment destination could not be verified.");
    const { getStore } = require("@netlify/blobs");
    const store = getStore({ name: config.storeName, consistency: "strong", region: "us-east-2",
      siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_AUTH_TOKEN });
    const stats = await fs.lstat(filename);
    core.insist(stats.isFile() && stats.nlink === 1 && stats.size <= 1024 * 1024, "Unexpected packet file.");
    const bytes = await fs.readFile(filename);
    core.insist(core.hash(bytes) === core.PACKET_SHA, "The private file does not match the registered packet.");
    const result = await createService(config, { store }).seed(bytes.toString("utf8"));
    process.stdout.write(JSON.stringify(result) + "\n");
    return;
  }
  throw new Error("Use credentials /absolute/private/config.env or seed /absolute/private/packet.json.");
}

main().catch((error) => {
  process.stderr.write(error instanceof core.ReviewError ? error.message + "\n" : "Review setup did not complete. Check the private file path and authorized configuration.\n");
  process.exitCode = 1;
});
