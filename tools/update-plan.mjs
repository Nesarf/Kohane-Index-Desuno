// update-plan.mjs - one round's worth of changes to design/PLAN.json, applied as data.
//
// The plan is read by library_project op=plan, so it has to stay a valid goal network: a new goal
// needs an id, a status, a parent that exists, and a touches list of paths that are really there.
// Doing that by hand in a 62 KB file is how a goal ends up pointing at a file that was renamed.
import fs from "node:fs";

const PLAN = "design/PLAN.json";
const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));

const ids = new Set(plan.goals.map((g) => g.id));
if (!ids.has("flp-notes")) {
  plan.goals.push({
    id: "flp-notes",
    title: "FL Studio projects read as music, not only as containers: event 224 decoded into notes",
    scope: "capability",
    status: "done",
    parent: "standalone",
    after: [],
    source: "research/fl-studio/notes/flp-event-map.md 4.1; tools/selfcheck.mjs flp section",
    notes:
      "The note block was already recorded as 24-byte records, but the recorded table put pan and velocity in the wrong order and its offsets did not add up to 24, so the entry was a name without a layout. Reading it out took a measurement across 11,897 notes from three real projects: every byte position was asked how many distinct values it takes, because a field that carries velocity differs per note and a field that carries pan sits still. Pan is 64 in every note of all three projects - what a project that never adds pan automation looks like - and velocity is the only tail byte that moves. Two of sensei's own songs then forced a correction no sample would have found: 512 and 641 notes sit at exactly 128 velocity, so the range is 0..128 rather than the MIDI wire's 0..127, and the sample project stops at 119 so a judge of 0..127 passed on it. The judge is now a constructed record. Pattern names are the reader's one guess and it reports it: every 193 comes after the last 224, so names and note blocks are paired by position and namesAligned says whether they matched. Two bytes stay unnamed on purpose because naming a byte nobody measured is how a guess becomes a field.",
    touches: [
      "kohane-index-desuno/lib/flp.mjs",
      "kohane-index-desuno/lib/tools/library_flp.mjs",
      "kohane-index-desuno/lib/tool-schemas.mjs",
      "tools/selfcheck.mjs",
      "tools/flp-probe.mjs",
      "tools/flp-histogram.mjs",
      "tools/flp-note-fields.mjs",
      "research/fl-studio/notes/flp-event-map.md",
    ],
    verifiedBy: ["tools/selfcheck.mjs"],
  });
}

const missingTouches = [];
for (const g of plan.goals) {
  for (const t of g.touches || []) {
    if (!fs.existsSync(t)) missingTouches.push(`${g.id}: ${t}`);
  }
}

const done = plan.goals.filter((g) => g.status === "done").length;
const open = plan.goals.filter((g) => g.status !== "done").length;
plan.status.goals = { total: plan.goals.length, done, open };
plan.status.openIds = plan.goals.filter((g) => g.status !== "done").map((g) => g.id);
plan.status.asOf = "2026-11-30 (event 224 decoded: FLP projects read as notes)";
plan.status.judges.selfcheck = "649 assertions, 0 failing";

plan.status.languages.lines = { js: 24726, rust: 11462, csharp: 1594 };
plan.status.languages.codeShare = { js: "65.4%", rust: "30.3%", csharp: "4.2%" };
plan.status.languages.bytes = { js: 1341555, rust: 446280, csharp: 68758 };
plan.status.languages.totalCodeLines = 37782;
plan.status.languages.movement =
  "The split moved the wrong way this round and it is recorded rather than smoothed: js 65.4% / rust 30.3% / csharp 4.2% of 37,782 lines, against 64.9 / 30.8 / 4.3 last round. All of this round's ~700 lines are JavaScript, because reading a file format is JS work until the format's answer is being compared against a Rust one. The Rust port of this reader is a separate decision and nothing in this round pretends otherwise. One script was deleted rather than kept: tools/flp-notes.mjs scanned a single pattern's fields and tools/flp-note-fields.mjs does the same across every pattern, so the smaller one was superseded rather than useful - 120 JS lines went with it.";

plan.status.lastRound =
  plan.status.lastRound +
  " Then the FLP reader learned to read music rather than only bytes. Event 224 was already recorded as 24-byte note records and nobody had ever decoded one; doing it took a measurement instead of a guess. Across 11,897 notes from three real projects - NewStuff.flp and two of sensei's own songs - every byte position was asked how many distinct values it takes across every pattern at once, because a field that carries velocity differs between notes and a field that carries pan sits still. The answer puts pan at +20, constant 64 in every note of all three projects (that is what a project which never adds pan automation looks like), and velocity at +21 - the opposite of where the older note put them, and that note's field list did not add up to 24 bytes either. Grouping by channel adds the second kind of evidence: whole MIDI-imported channels sit on one value (more than half of Alice's 33 channels are flat 100) next to played channels with forty distinct values, which is velocity's shape and not pan's. Then the two real songs forced a correction no sample would have found. 512 and 641 notes sit at exactly 128 velocity, so the measured range is 0..128, not the 0..127 of the MIDI wire: NewStuff.flp stops at 119, so the judge that said 0..127 passed on it and would have failed on both of sensei's songs. That judge is now a constructed 24-byte record with velocity 128 rather than a sample, so it holds whatever a sample happens to contain. Pattern names are the one guess the reader makes and it reports it instead of hiding it: every 193 comes after the last 224, so the names and the note blocks are collected separately and paired by position, namesAligned says whether the lengths matched, and the raw list is returned so a caller that sees false still has correct notes and knows not to trust the labels. Two bytes stay unnamed on purpose - +18 takes only 64 and 128, +19 only 0 and 128, too coarse for a value and too narrow for a pitch - because naming a byte nobody measured is how a guess becomes a field, and the older note's midich was exactly that (128 is not a MIDI channel). A cross-check fell out of the same measurement: 218 is five records per channel and 228 is two, so a 44-channel project should hold 220 and 88, and NewStuff.flp holds exactly 220 and 88 - the two ids that dominate the unexplained count are per-channel parameter groups, not notes. library_flp gained op=notes, which returns each pattern's notes with tick, channel, length, pitch and velocity, takes pattern to see one and limit to cap what is printed, refuses a pattern index that is not there by number, and answers with the channel histogram, the project's value ranges and the name-alignment flag; summary learned to count note blocks and notes so the two code paths check each other. selfcheck went 637 to 649.";

plan.status.nextStep =
  "op=notes reads the notes; what a piece still needs before it can become a .kbs is where those notes sit in time. Two things are missing and both are recorded in flp-event-map.md: the tempo has a reliable source only in FL 11 and later (event 156 - a FL 10 project answers null, and the width or the place is wrong there), and event 233, the playlist body of 32-byte records, is unread, so the arrangement of patterns across the timeline cannot be recovered. With notes and arrangement, reading one of sensei's own songs as a score stops being a hypothesis and becomes a check against what the song sounds like. Beyond the FLP reader the queue is unchanged: the byte-taking forms for sf2, fxp and lm4, which are the last decoders a page cannot reach; the kpb key arriving as bytes for wasm; and then the deployment decision about trusting the bridge, which remains the only path by which JS lines actually fall.";

fs.writeFileSync(PLAN, JSON.stringify(plan, null, 2) + "\n");

console.log("goals", plan.status.goals);
console.log("openIds", plan.status.openIds.join(", "));
console.log("missing touches:", missingTouches.length ? missingTouches : "none");
