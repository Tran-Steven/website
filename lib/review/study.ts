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
export type Scene = { name: string; message: string; facts: string[]; replies: Record<Group, string[]> };
export const scenes: Scene[] = [
  {
    name: "Picnic plans",
    message: "Still up for a picnic if it rains?",
    facts: [],
    replies: {
      A: ["yes!! we can bring umbrellas", "indoor picnic instead?", "we survived the last one 😂"],
      B: ["I’m up for it!", "I thought we picked Sunday?", "Let’s try the covered patio."],
    },
  },
  {
    name: "Coffee after work",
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
export const gaps = ["Could be anyone", "Need similar texts", "Missing context"] as const;
export const confidence = ["Tentative", "Fairly sure", "Very sure"] as const;
export const claims = [
  "No factual claim", "Supported", "Not given", "Assumes a shared past", "Contradicted", "Can’t tell",
] as const;
export const moves = ["Suggests a plan", "Asks for clarification", "Expresses doubt"] as const;
export const comparisons = [
  "Clearly A", "Lean A", "Both fit equally", "Lean B", "Clearly B",
  "Mixed", "Neither fits", "Can’t tell",
] as const;

export type Claim = typeof claims[number];
export type Reply = {
  voice: typeof voice[number] | null;
  sense: typeof sense[number] | null;
  gaps: typeof gaps[number][];
  confidence: typeof confidence[number] | null;
  claims: Claim[];
  moves: typeof moves[number][];
  examples: number[];
  note: string;
};
export type Reading = {
  replies: Reply[];
  choice: typeof comparisons[number] | null;
  confidence: typeof confidence[number] | null;
  note: string;
};

// Use a fixed interleave for practice to break up the two lists. This is not
// randomization, a counterbalanced trial or a basis for production estimates.
export const order: [Group, number][] = [["A", 0], ["B", 0], ["B", 1], ["A", 1], ["A", 2], ["B", 2]];
export function lines(scene: Scene) {
  return order.map(([group, slot]) => scene.replies[group][slot]);
}

export function blank(): Reading[] {
  return scenes.map(() => ({
    replies: order.map(() => ({
      voice: null, sense: null, confidence: null, note: "", examples: [], gaps: [], claims: [], moves: [],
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
  return Boolean(row.voice || row.sense || row.note.trim() || row.examples.length || row.moves.length || row.claims.length);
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
