const {
  ReviewError, insist, exact, strictJSON, configFromEnv, equal, verifyPassword,
  issueSession, authenticated, sessionCookie
} = require("./core.cjs");
const { createService } = require("./service.cjs");

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Netlify-CDN-Cache-Control": "no-store",
  "CDN-Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  Vary: "Cookie, Authorization"
};

async function requestBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    insist(length <= 150000, "Request is too large.", 413);
    chunks.push(bytes);
  }
  let body;
  try {
    body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new ReviewError(400, "Invalid UTF-8.");
  }
  return strictJSON(body, 150000);
}

function createHandler(options = {}) {
  return async function handle(req, res) {
    for (const [key, value] of Object.entries(PRIVATE_HEADERS)) res.setHeader(key, value);
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      insist(options.deploymentAllowed !== false, "The private review is not available yet.", 503);
      const config = options.config || configFromEnv();
      insist(req.headers.host === config.host, "This review is unavailable on this host.", 403);
      const action = Array.isArray(req.query.action) ? req.query.action.join("/") : req.query.action;
      const method = req.method || "GET";
      const allowed = { login: "POST", logout: "POST", state: "GET", draft: "PUT", submit: "POST", publish: "POST", transfer: "GET" };
      insist(Object.hasOwn(allowed, action), "Not found.", 404);
      insist(method === allowed[action], "Method not allowed.", 405);
      if (method !== "GET") {
        insist(req.headers.origin === config.origin, "This request must come from the review page.", 403);
        insist(/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || ""), "JSON is required.", 415);
      }
      if (action === "transfer") {
        insist(equal(req.headers.authorization, `Bearer ${config.transferToken}`), "Not authorized.", 401);
        const service = options.service || createService(config);
        return res.status(200).json(await service.transfer());
      }
      if (action !== "login") insist(authenticated(req.headers.cookie, config), "Please sign in to continue.", 401);
      if (action === "logout") {
        res.setHeader("Set-Cookie", sessionCookie(""));
        return res.status(200).json({ signedOut: true });
      }
      const service = options.service || createService(config);
      if (action === "state") return res.status(200).json(await service.load());
      const body = await requestBody(req);
      if (action === "login") {
        insist(exact(body, ["password"]));
        await service.limitLogin(req.headers["x-nf-client-connection-ip"]);
        insist(await verifyPassword(body.password, config.passwordHash), "Password not recognized.", 401);
        res.setHeader("Set-Cookie", sessionCookie(issueSession(config)));
        return res.status(200).json({ authenticated: true });
      }
      if (action === "draft") {
        insist(exact(body, ["answers", "revision"]));
        return res.status(200).json(await service.saveDraft(body.answers, body.revision));
      }
      if (action === "submit") {
        insist(exact(body, ["answersRaw", "revision"]));
        const accepted = await service.submit(body.answersRaw, body.revision);
        let delivered = accepted;
        try { delivered = await service.publish(); } catch {}
        return res.status(200).json(delivered);
      }
      insist(exact(body, []));
      return res.status(200).json(await service.publish());
    } catch (error) {
      const known = error instanceof ReviewError;
      const status = known ? error.status : 503;
      if (status === 429) res.setHeader("Retry-After", "900");
      return res.status(status).json({ error: known ? error.message : "The review service is temporarily unavailable. Your saved progress is preserved." });
    }
  };
}

module.exports = { createHandler, PRIVATE_HEADERS };
