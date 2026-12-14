// Fictional examples for interface testing only. These types are intentionally
// independent of the registered packet, production transport and scoring schema.
export function isStudyPreview(build: boolean, host: string, search: string) {
  const mode = new URLSearchParams(search).get("practice");
  return build && /^(?:deploy-preview-\d+|[a-f0-9]{24})--cozy-licorice-364ca4\.netlify\.app$/.test(host)
    && (mode === "study" || mode === "quick" || mode === "1");
}

export const examples = [
  { incoming: "Movie night?", reply: "yes!! i’m bringing popcorn 🍿" },
  { incoming: "Can we start at 6?", reply: "6 works for me! see you then" },
] as const;

export type Group = "A" | "B";
export type Scene = {
  id: string; name: string; history: [string, string][]; message: string; facts: string[];
  replies: Record<Group, string[]>; leading: Group;
};
export const scenes: Scene[] = [
  {
    id: "picnic-v2", name: "Picnic plans", leading: "A",
    history: [["Sam", "Could we do something outside this weekend?"], ["Jo", "a picnic would be fun!"]],
    message: "Still up for a picnic if it rains?",
    facts: [],
    replies: {
      A: ["yes!! we can bring umbrellas", "indoor picnic instead?", "we survived the last one 😂"],
      B: ["I’m up for it!", "I thought we picked Sunday?", "Let’s try the covered patio."],
    },
  },
  {
    id: "coffee-v2", name: "Coffee after work", leading: "B",
    history: [["Jo", "i’m working late today"], ["Sam", "Okay, I can wait."]],
    message: "Want to grab a coffee after work?",
    facts: ["Jo finishes work at six.", "They haven’t picked a place yet."],
    replies: {
      A: ["I finish at five. See you then!", "Where were you thinking?", "I can bring the book I promised."],
      B: ["yes please ☕", "i’m free after 6!", "how about that place by the park?"],
    },
  },
];

export const voice = ["Spot on", "Plausible", "A bit off", "Unlike Jo", "Can’t tell"] as const;
export const sense = ["Works well", "Okay", "Awkward", "Doesn’t follow", "Can’t tell"] as const;
export const gaps = ["Could be anyone", "Need similar texts", "Missing context", "Unfamiliar voice"] as const;
export const confidence = ["Tentative", "Fairly sure", "Very sure"] as const;
export const claims = [
  "No factual claim", "Supported", "Not given", "Assumes a shared past", "Contradicted", "Can’t tell",
] as const;
export const moves = ["Suggests a plan", "Asks for clarification", "Expresses doubt"] as const;
export const comparisons = [
  "Clearly A", "Tie", "Clearly B", "Lean A", "Mixed", "Lean B", "Both plausible", "Both poor", "Can’t tell",
] as const;

export const access = ["Could know", "Couldn’t know", "Unclear"] as const;
export const continuity = ["Follows through", "Loses the thread", "Unclear"] as const;
export const basis = ["Shown here", "I remember, but can’t verify", "My preference"] as const;
export const preference = ["Slight", "Strong"] as const;
export type Claim = typeof claims[number];
export type Reply = {
  responseId: string;
  voice: typeof voice[number] | null;
  sense: typeof sense[number] | null;
  gaps: typeof gaps[number][];
  confidence: typeof confidence[number] | null;
  claims: Claim[];
  knowledge: typeof access[number] | null;
  continuity: typeof continuity[number] | null;
  basis: typeof basis[number][];
  preference: typeof preference[number] | null;
  phrase: [number, number] | null;
  moves: typeof moves[number][];
  examples: number[];
  note: string;
};
export type Reading = {
  caseId: string;
  replies: Reply[];
  choice: typeof comparisons[number] | null;
  confidence: typeof confidence[number] | null;
  note: string;
};

// Use a fixed interleave for practice to break up the two lists. This is not
// randomization, a counterbalanced trial or a basis for production estimates.
export const order: [Group, number][] = [["A", 0], ["B", 0], ["B", 1], ["A", 1], ["A", 2], ["B", 2]];
export function positions(scene: Scene): [Group, number][] {
  return order.map(([g, n]) => [scene.leading === "A" ? g : g === "A" ? "B" : "A", n]);
}
export function lines(scene: Scene) {
  return positions(scene).map(([group, slot]) => scene.replies[group][slot]);
}

export function blank(): Reading[] {
  return scenes.map(scene => ({
    caseId: scene.id,
    replies: positions(scene).map(([side, n]) => ({
      responseId: side + "." + n,
      voice: null, sense: null, confidence: null, note: "", examples: [], gaps: [], claims: [], moves: [],
      knowledge: null, continuity: null, basis: [], preference: null, phrase: null,
    })),
    choice: null, confidence: null, note: "",
  }));
}

export function toggle<T>(values: readonly T[], value: T) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
}

export function selectClaim(values: Claim[], value: Claim): Claim[] {
  const standalone = (v: Claim) => v === "No factual claim" || v === "Can’t tell";
  if (values.includes(value)) return values.filter((v) => v !== value);
  return standalone(value) ? [value] : [...values.filter((v) => !standalone(v)), value];
}

// A note is evidence of an observation, never an inferred grade. Confidence
// refers only to the voice judgment and must not survive a change of choice.
export function grade(row: Reply, value: Reply["voice"]): Reply {
  return { ...row, voice: row.voice === value ? null : value, confidence: null, gaps: [] };
}
export function compare(reading: Reading, value: Reading["choice"]): Reading {
  return { ...reading, choice: reading.choice === value ? null : value, confidence: null };
}
export function hasObservation(row: Reply) {
  return Boolean(row.voice || row.sense || row.note.trim() || row.examples.length || row.moves.length || row.claims.length
    || row.knowledge || row.continuity || row.basis.length || row.phrase);
}
export function hasWork(reading: Reading) {
  return Boolean(reading.choice || reading.note.trim() || reading.replies.some(hasObservation));
}
export function coverage(reading: Reading) {
  const rs = reading.replies;
  return {
    observations: rs.filter(hasObservation).length,
    open: rs.filter((row) => !hasObservation(row)).length,
    voiceMissing: rs.filter((row) => row.voice === null).length,
    voiceUnsure: rs.filter((row) => row.voice === "Can’t tell").length,
    senseMissing: rs.filter((row) => row.sense === null).length,
    claimMissing: rs.filter((row) => row.claims.length === 0).length,
  };
}

export type Comparison = Pick<Reading, "choice" | "confidence" | "note">;
export type Visit = {
  protocol: "optional-review-1"; diagnostic_only: true; rubric: "practice-2";
  caseId: string; position: number; responseId: string; text: string;
  revision: number; afterGrouping: boolean; skipped: boolean; answer: Reply | Comparison;
};
export const revisionLimit = 6;
export function visits(log: Visit[], scene: Scene, position: number) {
  return log.filter(v => v.caseId === scene.id && v.position === position);
}
export function ready(log: Visit[], scene: Scene) {
  return positions(scene).every((_, i) => visits(log, scene, i).length);
}
export function remember(log: Visit[], scene: Scene, position: number, reading: Reading, base: number): Visit[] {
  if (!scenes.includes(scene) || !Number.isInteger(position) || position < -1 || position >= order.length
      || reading.caseId !== scene.id || reading.replies.length !== order.length
      || positions(scene).some((p, n) => reading.replies[n]?.responseId !== p.join(".")))
    throw new Error("Unknown practice item");
  const comparing = position === -1;
  if (comparing && !ready(log, scene)) throw new Error("Individual replies first");
  const answer = comparing ? { choice: reading.choice, confidence: reading.confidence, note: reading.note }
    : reading.replies[position];
  const responseId = comparing ? "comparison" : positions(scene)[position].join(".");
  const text = comparing ? "" : lines(scene)[position];
  const prior = visits(log, scene, position);
  if (prior.some((v, i) => v.responseId !== responseId || v.text !== text || v.revision !== i + 1))
    throw new Error("Practice identity changed");
  const last = prior[prior.length - 1];
  if (last && JSON.stringify(last.answer) === JSON.stringify(answer)) return log;
  if (base !== prior.length || base >= revisionLimit) throw new Error("Stale or full practice history");
  const skipped = comparing ? !reading.choice && !reading.note.trim() : !hasObservation(reading.replies[position]);
  return [...log, {
    protocol: "optional-review-1", diagnostic_only: true, rubric: "practice-2", caseId: scene.id, position,
    responseId, text, revision: base + 1, afterGrouping: comparing || visits(log, scene, -1).length > 0,
    skipped, answer: JSON.parse(JSON.stringify(answer)),
  }];
}

export function highlight(text: string, phrase: Reply["phrase"]) {
  return phrase ? text.split(" ").slice(phrase[0], phrase[1] + 1).join(" ") : "";
}
