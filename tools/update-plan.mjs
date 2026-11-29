// update-plan.mjs - one round's worth of changes to design/PLAN.json, applied as data.
//
// The plan is read by library_project op=plan, so it has to stay a valid goal network: a new goal
// needs an id, a status, a parent that exists, and a touches list of paths that are really there.
// Doing that by hand in a 62 KB file is how a goal ends up pointing at a file that was renamed.
//
// Re-running this file must not apply its round twice. Each round is keyed by a marker that lands in
// status.asOf; a round whose marker is already there is skipped, which is what makes the script safe
// to run after a partial edit or a second time by mistake.
import fs from "node:fs";

const PLAN = "design/PLAN.json";
const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));

const ids = new Set(plan.goals.map((g) => g.id));
if (!ids.has("flp-notes")) {
  plan.goals.push({
    id: "flp-notes",
    title: "FL Studio projects read as music, not only as containers: notes decoded, and a project written as a score",
    scope: "capability",
    status: "done",
    parent: "standalone",
    after: [],
    source: "research/fl-studio/notes/flp-event-map.md 4.1 and 4.2; tools/selfcheck.mjs flp section",
    notes:
      "The note block was already recorded as 24-byte records, but the recorded table put pan and velocity in the wrong order and its offsets did not add up to 24, so the entry was a name without a layout. Reading it out took a measurement across 11,897 notes from three real projects: every byte position was asked how many distinct values it takes, because a field that carries velocity differs per note and a field that carries pan sits still. Pan is 64 in every note of all three projects and velocity is the only tail byte that moves. Two of sensei's own songs then forced a correction no sample would have found: 512 and 641 notes sit at exactly 128 velocity, so the range is 0..128 rather than the MIDI wire's 0..127, and the sample project stops at 119 so a judge of 0..127 passed on it. The judge is now a constructed record. Pattern names are the reader's one guess and it reports it: every 193 comes after the last 224, so names and note blocks are paired by position and namesAligned says whether they matched. Two bytes stay unnamed on purpose because naming a byte nobody measured is how a guess becomes a field. The second half is the conversion: op=score turns the decoded notes into a kohane-score document the synth plays, with one part per channel, tick converted through the project's own ppq and tempo, and velocity scaled from the file's 0..128. What it cannot do is stated in the document it returns - the arrangement - because event 233, the playlist body, is still unread; the record boundary (32 bytes at offset 0) and its position field are measured and recorded, four candidate explanations are excluded, and the blocker is that no project exists whose playlist contents are known to check against.",
    touches: [
      "kohane-index-desuno/lib/flp.mjs",
      "kohane-index-desuno/lib/tools/library_flp.mjs",
      "kohane-index-desuno/lib/tool-schemas.mjs",
      "tools/selfcheck.mjs",
      "tools/flp-probe.mjs",
      "tools/flp-histogram.mjs",
      "tools/flp-note-fields.mjs",
      "tools/flp-playlist.mjs",
      "tools/flp-playlist-offsets.mjs",
      "tools/flp-playlist-fields.mjs",
      "research/fl-studio/notes/flp-event-map.md",
    ],
    verifiedBy: ["tools/selfcheck.mjs"],
  });
}

const ROUND = "FLP to score";
if (!String(plan.status.asOf).includes(ROUND)) {
  const goal = plan.goals.find((g) => g.id === "flp-notes");
  goal.status = "done";
  goal.title = "FL Studio projects read as music, not only as containers: notes decoded, and a project written as a score";

  plan.status.asOf = `2026-11-30 (${ROUND}: the notes a project holds become a .kbs the synth plays)`;
  plan.status.judges.selfcheck = "655 assertions, 0 failing";

  plan.status.languages.lines = { js: 25392, rust: 11462, csharp: 1594 };
  plan.status.languages.codeShare = { js: "66.0%", rust: "29.8%", csharp: "4.1%" };
  plan.status.languages.bytes = { js: 1378152, rust: 446280, csharp: 68758 };
  plan.status.languages.totalCodeLines = 38448;
  plan.status.languages.movement =
    "The split moved the wrong way for the second round running, and it is recorded rather than smoothed: js 66.0% / rust 29.8% / csharp 4.1% of 38,448 lines, from 65.4 / 30.3 / 4.2. All of both rounds' work is JavaScript. Two rounds is a pattern rather than a wobble: reading a file format, and then converting what it holds into a document, are JS-shaped jobs until the format's answer is compared against a Rust answer. The FLP reader has no Rust counterpart at all, so nothing here moves the ratio toward the plan. The deployment decision about trusting the bridge is still the only mechanism that makes JS lines fall, and it needs a human.";

  plan.status.lastRound =
    plan.status.lastRound +
    " Then the notes a project holds became something the synth can play. op=notes had turned event 224 into notes; op=score turns those notes into a kohane-score document, one part per channel, tick converted through the project's own ppq and tempo (a note at tick T is T*60/(bpm*ppq) seconds) and velocity scaled from the file's 0..128 to the score's 0..1. The judge that matters does not compare the score against itself: the score is written to a .kbs and handed to library_audio op=kbs, which parses it, picks a part and replays it - 152 notes found, 532,056 frames, 11.084 seconds - so the document is one the rest of KID accepts as music rather than one that merely has the right shape. Two smaller judges are arithmetic: the tick conversion has to land back on an integer tick, and velocity 100 has to come out as 0.78125 rather than 100/127. Three of the four failing judges written this round were the judge's own fault and are worth recording as such: the tick tolerance was 1e-9 against a value the reader rounds to six decimals, and the frames were looked for at the top level twice where they live inside `replayed` and inside `mix`. What the round could NOT do is read the arrangement. Event 233, the playlist body, is one record per project and a multiple of 32 bytes in all three (119, 1,544 and 2,884), and the boundary was settled by trying all 32 offsets: only offset 0 divides the payload evenly, and +0 is the only field that never goes backwards, so it is the time position. But no 16-bit slot stays under the pattern count across projects with 22, 24 and 33 patterns, so whichever field names a pattern is not a plain 16-bit word at a fixed offset, and two near-misses are recorded rather than claimed: u16 +6 minus the constant 20,480 gives 22, 27 and 36 - the first exactly the pattern count of the sample project and the other two three too many - and u32 +12 tops out at 499, 499 and 498, which echoes the 500 records event 238 always carries. The blocker is not effort but evidence: there is no project whose playlist contents are known to check a reading against, and the existing writer (kohane-compose-flp.mjs) writes channels and notes but not a playlist. So op=score takes `pattern` and exports that one exactly, or lays the patterns end to end and says in the document it returns that this is stored order and not what the song does. selfcheck went 649 to 655, and the static checkers all pass.";

  plan.status.nextStep =
    "The FLP reader turns a project into a score, and the one thing it cannot say is when each pattern plays. Reading event 233 needs a control sample rather than more offsets: a project holding one pattern, one playlist item, at position 0 with a known length, which the writer has to learn to emit first (kohane-compose-flp.mjs writes channels and notes, not a playlist). With that sample the near-misses recorded in flp-event-map.md 4.2 - u16 +6 minus 20,480 against the pattern count, and u32 +12 against 238's fixed 500 - become checkable in one reading. The smaller FLP gap is the FL 10 tempo, where event 156 answers null and op=score therefore needs bpm passed in. Beyond the FLP reader the queue is unchanged and still longer than one round: the byte-taking forms for sf2, fxp and lm4, the last decoders a page cannot reach; the kpb key arriving as bytes for wasm; and the deployment decision about trusting the bridge, which remains the only path by which JS lines fall.";

  plan.status.goals.done = plan.goals.filter((g) => g.status === "done").length;
  plan.status.goals.total = plan.goals.length;
}

const missingTouches = [];
for (const g of plan.goals) {
  for (const t of g.touches || []) {
    if (!fs.existsSync(t)) missingTouches.push(`${g.id}: ${t}`);
  }
}

fs.writeFileSync(PLAN, JSON.stringify(plan, null, 2) + "\n");

console.log("asOf", plan.status.asOf);
console.log("goals", plan.status.goals, "| open:", plan.status.openIds.join(", "));
console.log("selfcheck", plan.status.judges.selfcheck);
console.log("missing touches:", missingTouches.length ? missingTouches : "none");
