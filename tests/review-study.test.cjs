const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const vm = require("node:vm");

const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const script = ts.transpileModule(read("lib/review/study.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const review = {};
vm.runInNewContext(script, { exports: review, URLSearchParams });
const values = x => Array.from(x);

test("practice stays on this project's preview hosts, including old shared links", () => {
  const preview = "deploy-preview-11--cozy-licorice-364ca4.netlify.app";
  for (const mode of ["1", "quick", "study"]) {
    const query = "?practice=" + mode + "&ntl-drawer-state=hidden";
    assert.equal(review.isStudyPreview(true, preview, query), true);
    for (const host of ["transteven.com", "cozy-licorice-364ca4.netlify.app", preview + ".example"]) {
      assert.equal(review.isStudyPreview(true, host, query), false);
    }
    assert.equal(review.isStudyPreview(false, preview, query), false);
  }
  assert.equal(review.isStudyPreview(true, preview, ""), false);
  assert.equal(review.isStudyPreview(true, preview, "?practice=unknown"), false);
  for (const file of ["lib/review/study.ts", "components/review/Study.tsx"]) {
    assert.doesNotMatch(read(file), /\b(fetch|localStorage|sessionStorage|useReview|sendBeacon|XMLHttpRequest|WebSocket|indexedDB)\b|\/api\/review/);
  }
});

test("one reading per reply, all six identities survive regrouping", () => {
  const forms = review.blank();
  for (const scene of review.scenes) {
    const positions = review.order.map(([side, n]) => side + n);
    assert.deepEqual(values(positions).sort(), ["A0", "A1", "A2", "B0", "B1", "B2"]);
    review.lines(scene).forEach((text, i) => {
      const [side, n] = review.order[i];
      assert.equal(text, scene.replies[side][n]);
    });
  }
  assert.ok(forms.every(r => !review.hasWork(r) && !r.choice && !r.confidence));
  forms[0].replies[0].examples.push(1);
  assert.equal(forms[0].replies[1].examples.length, 0);
  assert.equal(forms[1].replies[0].examples.length, 0);
  assert.equal(review.blank()[0].replies[0].examples.length, 0);
});

test("notes, uncertain judgments, omissions and disagreement remain distinct", () => {
  const r = review.blank()[0];
  r.replies[0].note = "Fictional observation";
  r.replies[1] = review.grade(r.replies[1], "Can’t tell");
  r.replies[2] = { ...review.grade(r.replies[2], "Spot on"), sense: "Doesn’t follow", claims: ["Contradicted"], confidence: "Very sure" };
  const c = review.coverage(r);
  assert.equal(c.observations, 3);
  assert.equal(c.open, 3);
  assert.equal(c.voiceMissing, 4);
  assert.equal(c.voiceUnsure, 1);
  assert.equal(c.senseMissing, 5);
  assert.equal(c.claimMissing, 5);
  assert.equal(r.choice, null);
  const change = review.grade(r.replies[2], "Plausible");
  assert.equal(change.confidence, null);
  assert.equal(change.sense, "Doesn’t follow");
  assert.equal(change.claims[0], "Contradicted");
  assert.equal(review.grade(change, "Plausible").voice, null);
  const overall = review.compare(r, "Lean A");
  overall.confidence = "Very sure";
  overall.note = "A close call";
  assert.equal(overall.choice, "Lean A");
  assert.equal(review.compare(overall, "Mixed").confidence, null);
  assert.equal(review.compare(overall, "Mixed").note, "A close call");
  for (const choice of review.comparisons) {
    const updated = review.compare(r, choice);
    assert.equal(updated.replies, r.replies);
    assert.equal(review.compare(updated, choice).choice, null);
  }
});

test("reasons for abstaining do not transfer to a later rating", () => {
  const row = review.grade(review.blank()[0].replies[0], "Can’t tell");
  row.gaps = review.toggle(row.gaps, "Could be anyone");
  row.gaps = review.toggle(row.gaps, "Missing context");
  assert.equal(row.gaps.length, 2);
  assert.equal(review.grade(row, "Plausible").gaps.length, 0);
  assert.equal(review.grade(row, "Can’t tell").gaps.length, 0);
});

test("a proposal and a question need not be factual errors", () => {
  const r = review.blank()[0].replies[0];
  r.moves = review.toggle(r.moves, "Suggests a plan");
  r.moves = review.toggle(r.moves, "Asks for clarification");
  assert.equal(r.claims.length, 0);
  const sel = review.selectClaim;
  const mixed = sel(sel([], "Supported"), "Not given");
  assert.deepEqual(values(mixed), ["Supported", "Not given"]);
  assert.deepEqual(values(sel(mixed, "No factual claim")), ["No factual claim"]);
  assert.deepEqual(values(sel(mixed, "Can’t tell")), ["Can’t tell"]);
  assert.deepEqual(values(sel(["Can’t tell"], "Contradicted")), ["Contradicted"]);
  assert.deepEqual(values(sel(["No factual claim"], "No factual claim")), []);
});
