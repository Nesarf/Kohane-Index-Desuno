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

const ROUND2 = "FLP to score";
if (!String(plan.status.asOf).includes(ROUND2) && !String(plan.status.asOf).includes("FLP write")) {
  const goal = plan.goals.find((g) => g.id === "flp-notes");
  goal.status = "done";

  plan.status.asOf = `2026-11-30 (${ROUND2}: the notes a project holds become a .kbs the synth plays)`;
  plan.status.judges.selfcheck = "655 assertions, 0 failing";

  plan.status.languages.lines = { js: 25392, rust: 11462, csharp: 1594 };
  plan.status.languages.codeShare = { js: "66.0%", rust: "29.8%", csharp: "4.1%" };
  plan.status.languages.bytes = { js: 1378152, rust: 446280, csharp: 68758 };
  plan.status.languages.totalCodeLines = 38448;
}

const ROUND3 = "FLP write";
if (!String(plan.status.asOf).includes(ROUND3)) {
  const goal = plan.goals.find((g) => g.id === "flp-notes");
  goal.title = "FL Studio projects read as music and written back as music: notes decoded, a project rendered as a score, and notes replaced without disturbing the arrangement";

  plan.status.asOf = "2026-11-30 (FLP write: a pattern's notes can be replaced and the arrangement comes through untouched)";
  plan.status.judges.selfcheck = "663 assertions, 0 failing";

  plan.status.languages.lines = { js: 25941, rust: 11462, csharp: 1594 };
  plan.status.languages.codeShare = { js: "66.5%", rust: "29.4%", csharp: "4.1%" };
  plan.status.languages.bytes = { js: 1405603, rust: 446280, csharp: 68758 };
  plan.status.languages.totalCodeLines = 38997;
  plan.status.languages.movement =
    "The split moved the wrong way for the third round running and three rounds is a trend, not a wobble: js 66.5% / rust 29.4% / csharp 4.1% of 38,997 lines, from 66.0 / 29.8 / 4.1. Every line of the FLP work is JavaScript because the FLP reader has no Rust counterpart at all, and both halves of that work - reading a format, then writing it back safely - are the kind of thing that gets compared against a Rust answer only once the format is understood. The deployment decision about trusting the bridge is still the only mechanism that makes JS lines fall, and it needs a human. Recording this as a trend rather than three coincidences is the point: the language plan is not being advanced by this arc, and pretending the FLP work counts toward it would be the kind of number that looks better and means less.";

  goal.notes =
    goal.notes +
    " The third half is the writer: writeFlpNotes replaces one pattern's note block and carries every other record through byte for byte, which is how a project can be edited without understanding the playlist it holds. Two properties are judged. Writing a pattern's own notes back reproduces the project byte for byte - 811,244 bytes, first differing byte none - and that property did not hold at first: the original writer filled the undecoded tail fields (flag18, flag19) with fixed defaults and the file diverged at byte 2,642, because some notes carry 128 where the default said 0. Each new record now takes the 24 bytes already in that slot as its template and overwrites only the five measured fields. The second property is that changing one pitch moves one byte (byte 2,566) and leaves the playlist record identical, which is the whole point of not decoding 233: it does not have to be understood to be preserved.";
  if (!goal.touches.includes("tools/flp-playlist-lanes.mjs")) {
    goal.touches.push(
      "tools/flp-playlist-u8.mjs",
      "tools/flp-playlist-lanes.mjs",
    );
  }

  plan.status.lastRound =
    plan.status.lastRound +
    " Then the writer, and with it the answer to the question the playlist work had been circling. writeFlpNotes replaces one pattern's note block and carries every other record through byte for byte, so a project can be edited without understanding the arrangement it holds. Two properties are judged and both are strong. Writing a pattern's own notes back reproduces the project byte for byte - 811,244 bytes, no differing byte - and that property failed the first time it was tested, which is why it is worth having: the first writer filled the undecoded tail of each note (flag18, flag19) with fixed defaults, and a no-op rewrite diverged at byte 2,642 because some notes in that project carry 128 where the default said 0. A field nobody has decoded is exactly the field that must not be invented, so each new record now takes the 24 bytes already in its slot as a template and overwrites only the five fields the reader measured; notes beyond the original count have no template and get the known defaults. The second property is that changing one pitch moves exactly one byte - byte 2,566, the note field of that record - while the 3,808-byte playlist record compares equal. That is the payoff of leaving 233 alone: it does not have to be understood to be preserved, and the arrangement of a project survives an edit to its notes. Appending is the other mode (152 notes to 153) and four refusals name the field that was wrong: no pattern, no notes, a note without a tick, a pattern index that is not there. selfcheck went 655 to 663, and the eight static checkers pass. The round also spent real effort failing at 233 and wrote down what failed, which is the part most likely to save the next attempt: seven hypotheses are now excluded with the measurement that excluded each - 218/228 as notes, a header before the records, a 16-bit pattern reference, +8 as an absolute end, +8 as a length, one record per pattern-channel lane, and +12 as a track number - and the correction that made those tests meaningful was finding that the pattern count is 65's distinct values (27 for Kivotos, not its 24 note blocks), so every earlier range check had been applying the wrong bound.";
}

const ROUND4 = "CI green";
if (!String(plan.status.asOf).includes(ROUND4)) {
  plan.status.asOf = "2026-11-30 (CI green again, and what its green actually covers)";
  plan.status.judges.ci =
    "green as of 4496347, after six consecutive red pushes. Two causes, both judged on a file or a repository that only the author's machine had: the flp section read a project under research/, which is gitignored, so a clean checkout answered undefined to three summary judges and then died at its fs.statSync; and the himeyuri probe required a passed/failed tally from a second repository that is not on a runner, so it failed on the absence of an input rather than on a result. The flp section now generates its own fixture when the sample is absent (and runs 42 judges against it on CI, including both of the writer's strong properties), and the himeyuri judge says what it did not claim instead of turning an absent input red.";
  plan.status.judges.ciCoverage =
    "517 assertions on CI against 663 locally, and the difference is the honest limit of a green run rather than a rounding: the 146 that do not run there need a corpus this repository does not carry - the real SoundFont, the preset libraries, the ztdw corpus, the LM4 content, and the Rust binary. Those judges report skipped on CI where they are reached, and the corpus-dependent sections are not entered at all. So green means the portable surface holds, not that every claim in this plan was exercised.";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then CI, which had been red for six consecutive pushes while every report said the suite passed. The reports were not wrong about what they measured and they measured the wrong thing: the flp section read a project under research/, research/ is gitignored because it holds 165 MB of third-party material, and the sample therefore never reached a clean checkout. Locally it passed every time; on CI three summary judges answered undefined and the run then died at its fs.statSync with ENOENT, so the assert count never printed and the failure looked like a reader fault. The section now generates its own fixture when the sample is absent - project-level records, channel blocks, two patterns of three notes, pattern names after the last note block as FL writes them, four mixer tracks, a playlist body - and 42 judges run against it on CI, including the two strongest properties of the writer (960 of 960 bytes identical on a no-op rewrite, and one differing byte at offset 132 with the 128-byte playlist record unchanged). Building that fixture cost two mistakes worth their comments: writing it under the harness's own temporary root, which the run clears partway through, so the file was gone before the section asked for it; and writing it at module init before the harness makes its trees, so it had to create its own directory. Fixing the crash then exposed the second red that had been hiding behind it: the himeyuri probe required a passed/failed tally from a repository that is not on a runner, so it failed on the absence of an input. It now reports what it did not claim, the way the FLP sample does, and keeps the strict tally for the machine that has both. CI is green at 4496347 with 517 assertions, against 663 locally - and that 146-assertion gap is recorded rather than smoothed, because a green check that covers 78 percent of the suite is a different claim from a green check that covers all of it.";
}

const ROUND2B = plan.status.nextStep;
if (String(plan.status.asOf).includes(ROUND3) && !String(ROUND2B).includes("writeFlpNotes")) {
  plan.status.nextStep =
    "The FLP reader now reads, renders and writes: op=notes decodes, op=score hands the notes to the synth, and op=notes-write replaces a pattern's notes while the arrangement comes through untouched. What it still cannot do is say WHEN each pattern plays, because event 233 is undecoded - and the last round established that more offsets will not settle it, only a control sample whose playlist contents are known. The writer is now the tool that could produce one: it can already emit a note block, so what it needs next is to emit a 233 as well, and once it can write a playlist it can write a KNOWN one. The smaller FLP gap is unchanged: a FL 10 project answers null for event 156, so op=score needs bpm passed in. Beyond the FLP reader the queue is unchanged and still longer than one round: the byte-taking forms for sf2, fxp and lm4, the last decoders a page cannot reach; the kpb key arriving as bytes for wasm; and the deployment decision about trusting the bridge, which remains the only path by which JS lines fall.";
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
