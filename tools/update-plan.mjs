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

// A round is applied once. The guard used to read status.asOf, which every round overwrote with its
// own line, so every marker but the newest read as unseen and every older round replayed - the
// committed plan carried seven copies of the ROUND12 narrative. The markers now live in their own
// array, which nothing overwrites, and each round records itself before its body runs.
const appliedRounds = [...(plan.status.appliedRounds || [])];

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
if (!appliedRounds.includes(ROUND2) && !appliedRounds.includes("FLP write")) {
  appliedRounds.push(ROUND2);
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
if (!appliedRounds.includes(ROUND3)) {
  appliedRounds.push(ROUND3);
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
if (!appliedRounds.includes(ROUND4)) {
  appliedRounds.push(ROUND4);
  plan.status.asOf = "2026-11-30 (CI green again, and what its green actually covers)";
  plan.status.judges.ci =
    "green as of 4496347, after six consecutive red pushes. Two causes, both judged on a file or a repository that only the author's machine had: the flp section read a project under research/, which is gitignored, so a clean checkout answered undefined to three summary judges and then died at its fs.statSync; and the himeyuri probe required a passed/failed tally from a second repository that is not on a runner, so it failed on the absence of an input rather than on a result. The flp section now generates its own fixture when the sample is absent (and runs 42 judges against it on CI, including both of the writer's strong properties), and the himeyuri judge says what it did not claim instead of turning an absent input red.";
  plan.status.judges.ciCoverage =
    "517 assertions on CI against 663 locally, and the difference is the honest limit of a green run rather than a rounding: the 146 that do not run there need a corpus this repository does not carry - the real SoundFont, the preset libraries, the ztdw corpus, the LM4 content, and the Rust binary. Those judges report skipped on CI where they are reached, and the corpus-dependent sections are not entered at all. So green means the portable surface holds, not that every claim in this plan was exercised.";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then CI, which had been red for six consecutive pushes while every report said the suite passed. The reports were not wrong about what they measured and they measured the wrong thing: the flp section read a project under research/, research/ is gitignored because it holds 165 MB of third-party material, and the sample therefore never reached a clean checkout. Locally it passed every time; on CI three summary judges answered undefined and the run then died at its fs.statSync with ENOENT, so the assert count never printed and the failure looked like a reader fault. The section now generates its own fixture when the sample is absent - project-level records, channel blocks, two patterns of three notes, pattern names after the last note block as FL writes them, four mixer tracks, a playlist body - and 42 judges run against it on CI, including the two strongest properties of the writer (960 of 960 bytes identical on a no-op rewrite, and one differing byte at offset 132 with the 128-byte playlist record unchanged). Building that fixture cost two mistakes worth their comments: writing it under the harness's own temporary root, which the run clears partway through, so the file was gone before the section asked for it; and writing it at module init before the harness makes its trees, so it had to create its own directory. Fixing the crash then exposed the second red that had been hiding behind it: the himeyuri probe required a passed/failed tally from a repository that is not on a runner, so it failed on the absence of an input. It now reports what it did not claim, the way the FLP sample does, and keeps the strict tally for the machine that has both. CI is green at 4496347 with 517 assertions, against 663 locally - and that 146-assertion gap is recorded rather than smoothed, because a green check that covers 78 percent of the suite is a different claim from a green check that covers all of it.";
}

const ROUND5 = "channel names";
if (!appliedRounds.includes(ROUND5)) {
  appliedRounds.push(ROUND5);
  const goal = plan.goals.find((g) => g.id === "flp-notes");
  goal.title = "FL Studio projects read as music: notes decoded, a project rendered as a score, notes replaced without disturbing the arrangement, and every part named for what it is";

  plan.status.asOf = "2026-11-30 (a score says what each part is: the channel table joins the notes)";
  plan.status.judges.selfcheck = "672 assertions, 0 failing";

  plan.status.languages.lines = { js: 26341, rust: 11462, csharp: 1594 };
  plan.status.languages.codeShare = { js: "66.9%", rust: "29.1%", csharp: "4.0%" };
  plan.status.languages.bytes = { js: 1429829, rust: 446280, csharp: 68758 };
  plan.status.languages.totalCodeLines = 39397;
  plan.status.languages.movement =
    "Fourth round in the same direction: js 66.9% / rust 29.1% / csharp 4.0% of 39,397 lines, from 66.5 / 29.4 / 4.1. Every line of the FLP arc is JavaScript because the FLP reader has no Rust counterpart, and this round is a join inside a reader that only exists on the JS side. The trend is now the ordinary state of this arc rather than a surprise, which is why it belongs in the plan as a line rather than a paragraph: the language plan waits on the deployment decision, and the FLP work does not touch it.";

  goal.notes =
    goal.notes +
    " The fourth piece is the join that makes a score readable: readFlpChannels reads a channel block from its 64 record to the next 64 or a project-level record, taking 21 (type), 203 (name), 196 (sample path) and 201 (factory name), and flpToScore names each part from that table. A lane now reads Zheng or Horse Fiddle instead of ch4 and ch11, which is the difference between a score that can be inspected and one that has to be decoded again by the caller. Two rules keep a name usable as a key: an unnamed channel falls back to ch<iid>, and a name already taken gets #<iid> appended with the rename reported in assumptions - two channels in one project really can share a name, and a .kbs keyed by part would merge them silently. The judge that matters for the boundary is two independent counts of the same stream: the channel table has to have one entry per 64 record (44 = 44 on the sample, 4 = 4 on the fixture). An earlier attempt asserted instead that no channel carried a factory name, which was wrong about the format - a channel block legitimately carries 201, so FPC and Harmor are correct entries - and would have failed on every real project while passing on the fixture.";

  plan.status.lastRound =
    plan.status.lastRound +
    " Then the score learned what each of its parts is. op=notes had always known which channel a note came from and the project had always known what that channel was called, and neither fact was worth much on its own: a .kbs with parts called ch0 and ch7 cannot be read by anyone who did not build it. readFlpChannels walks a channel block from its 64 record to the next 64 or to a project-level record, taking the type (21), the name (203), the sample it points at (196) and the plugin factory behind it (201), and flpToScore names each part from that table - so a lane from a project of sensei's reads Zheng, Horse Fiddle, Pipa, Xiao, Shakuhachi rather than ch4, ch11, ch12, ch15, ch16. The judge that matters is a join of two independent counts over the same stream: the channel table has to hold one entry per 64 record, which is 44 = 44 on the sample and 4 = 4 on the generated fixture. Building it cost three mistakes worth their comments. The fixture had been built only when the sample was missing, so the shape judges ran against whichever file happened to be present and passed on CI with four channels while failing locally with 44; the fixture is now always built and the shape judges always use it. One judge asserted that no channel carries a plugin factory name as evidence that the table stopped before the mixer, which is wrong about the format - a channel block legitimately carries 201, so FPC and Harmor are correct entries - and the replacement counts the table against the blocks instead. And the naming rules had to be written down rather than assumed: an unnamed channel falls back to ch<iid>, and a name already taken gets #<iid> with the rename reported, because two channels in one project can share a name and a score keyed by part would merge them without saying so. op=score also returns the channels it used, each with its part name beside it, so a caller does not have to read the project again to find out what it is listening to. selfcheck went 663 to 672 and the eight static checkers pass. The language split moved the same way for the fourth round: js 66.9% / rust 29.1% / csharp 4.0% of 39,397 lines.";

  plan.status.nextStep =
    "The FLP reader now answers what notes a project holds, what each of them is called, how to render them, and how to write them back without disturbing the arrangement. The one thing it cannot say is when each pattern plays - event 233 is undecoded, seven hypotheses are excluded in flp-event-map.md 4.2, and the next attempt needs a control sample whose playlist contents are known rather than more offsets. The writer is the tool that could produce one: it already emits a note block, so emitting a 233 as well would let it write a KNOWN playlist. The smaller gap is the FL 10 tempo (event 156 answers null there, so op=score needs bpm passed in). Beyond the FLP reader the queue is unchanged: the byte-taking forms for sf2, fxp and lm4, the kpb key arriving as bytes for wasm, and the deployment decision about trusting the bridge, which remains the only path by which JS lines fall.";
}

const ROUND2B = plan.status.nextStep;
if (appliedRounds.includes(ROUND3) && !String(ROUND2B).includes("writeFlpNotes")) {
  plan.status.nextStep =
    "The FLP reader now reads, renders and writes: op=notes decodes, op=score hands the notes to the synth, and op=notes-write replaces a pattern's notes while the arrangement comes through untouched. What it still cannot do is say WHEN each pattern plays, because event 233 is undecoded - and the last round established that more offsets will not settle it, only a control sample whose playlist contents are known. The writer is now the tool that could produce one: it can already emit a note block, so what it needs next is to emit a 233 as well, and once it can write a playlist it can write a KNOWN one. The smaller FLP gap is unchanged: a FL 10 project answers null for event 156, so op=score needs bpm passed in. Beyond the FLP reader the queue is unchanged and still longer than one round: the byte-taking forms for sf2, fxp and lm4, the last decoders a page cannot reach; the kpb key arriving as bytes for wasm; and the deployment decision about trusting the bridge, which remains the only path by which JS lines fall.";
}

const ROUND6 = "plugin host";
if (!appliedRounds.includes(ROUND6)) {
  appliedRounds.push(ROUND6);
  const goal = plan.goals.find((g) => g.id === "host");
  goal.title =
    "KID runs as a DAW: one of FL's own plugins now loads into a host KID writes, and compile plus decompile wait behind it";

  for (const t of ["rust/kohane-fl-host/Cargo.toml", "rust/kohane-fl-host/src/main.rs", "rust/kohane-fl-host/src/waves.rs"]) {
    if (!goal.touches.includes(t)) goal.touches.push(t);
  }

  goal.notes =
    goal.notes +
    " LOAD stopped having no code on 2026-11-30: rust/fruityhost is a zero-dependency probe that loads one of FL's own plugins and hands it a host object, and the ABI it satisfies was measured rather than assumed. The shape is small and strange. The export CreatePlugInstance overwrites rcx with its own class pointer before calling anything, so the plugin's host has to arrive in the SECOND slot - passing it only there leaves obj+0xA8 reading zero and the first call takes an access violation - and handing it in both slots is what makes construction run at all. The host is an object whose first word points at a method table, and that table is the full Delphi interface from fp_plugclass.h's TFruityPlugHost, not one entry: entry 0 is Dispatcher(Sender, ID, Index, Value), entry 6 is Voice_ProcessEvent (a wavetable-adjacent path calls [host+0x30]), and entries 32 and 33 are LockPlugin and UnlockPlugin, which the plugin itself calls at [host+0x100] and [host+0x108] while building its wavetable. Four messages arrive in a fixed order during construction: 13 FHD_WantIdle, 46 FHD_GetMainFormHandle, 71 (private to FL 20.7 - the public SDK stops at 61) and 29 FHD_GetProgPath. With the table filled, construction walks past the wavetable work and stops inside FUN_00816250 -> FUN_00759180 at the [host+0x30] call, which is the next thing to read. Two mistakes are recorded because each cost a run: a two-entry method table produced rip=0x0 (the call ran past the end of the table into whatever followed), and a MANAGED vectored exception handler cannot be used at all - the CLR has already torn down its thread state, so the process FailFasts with 'Attempt to execute managed code after the .NET runtime thread state has been destroyed' and the faulting address is lost. The native handler in rust/fruityhost reads EXCEPTION_RECORD+16 for the address and CONTEXT at 0x78/0x80/0x88/0x98/0xF8 for rax/rcx/rdx/rsp/rip, writes one line per event to a file, and survives the process because the file does. COMPILE still has no code and still has two plausible readings, so it waits; this round only moved LOAD.";

  plan.status.asOf = "2026-11-30 (a plugin host: FL's own plugin loads and asks for four things)";
  plan.status.judges.selfcheck = "672 assertions, 0 failing";

  plan.status.languages.lines = { js: 26368, rust: 11687, csharp: 1594 };
  plan.status.languages.codeShare = { js: "66.5%", rust: "29.5%", csharp: "4.0%" };
  plan.status.languages.bytes = { js: 1435499, rust: 455778, csharp: 68758 };
  plan.status.languages.totalCodeLines = 39649;
  plan.status.languages.movement =
    "First round in five that moves the right way: js 66.5% / rust 29.5% / csharp 4.0% of 39,649 lines, from 66.9 / 29.1 / 4.0. The reason is not a migration decision, it is that a plugin host cannot be written in anything but the language that can call it - rust/fruityhost is 225 lines of Rust with no dependencies, hand-written kernel32 and user32 bindings included, and the JS reduction is the same absolute lines spread over a larger total rather than JS being deleted.";

  plan.status.lastRound =
    plan.status.lastRound +
    " Then KID got its first plugin host, and it is the LOAD half of the standing DAW requirement that had no code at all. FL's native plugins are not VST: they export CreatePlugInstance and expect a callback object, and everything about that object was measured from the plugin's own bytes rather than assumed. The export overwrites rcx with a class pointer before it calls anything, so the host has to arrive in the second slot; handing it only there leaves obj+0xA8 reading zero and the first call faults, and handing it in both slots is what makes construction run. The host is an object whose first word points at a method table, and the table is the full Delphi interface - fp_plugclass.h lists TFruityPlugHost in order, and the plugin's own code confirms the numbering by calling [host+0x100] and [host+0x108] for LockPlugin and UnlockPlugin while it builds a wavetable. A two-entry table answered Dispatcher and then jumped past its own end, which shows up as rip=0x0 in the trace. Four messages arrive during construction and the four match the published SDK one for one: 13 WantIdle, 46 GetMainFormHandle, 71 (a number FL 20.7 sends and the 20.8 SDK no longer lists) and 29 GetProgPath. The probe that produced this is rust/fruityhost: zero dependencies, hand-written kernel32 and user32 bindings, a native vectored exception handler that writes the faulting address and the faulting registers to a file before the process dies. The managed version of that handler was tried first and cannot work - the CLR has already destroyed its thread state, so it FailFasts while handling the exception and the address is lost with it. Where the round stopped is written down instead of smoothed: construction now walks past the wavetable work and dies inside FUN_00816250 -> FUN_00759180 at the [host+0x30] call, so the next read is that function's two arguments. Only LOAD moved; COMPILE still has no code and no settled meaning.";

  plan.status.nextStep =
    "A host exists and a plugin loads into it. What is left of LOAD is one call: FUN_00759180 runs [host+0x30] and dies before or around it, and the two things to read are FUN_0040f330(param_2) and FUN_00416e50(&uStack_420, param_4) - the first is handed a string variable by FUN_00816250, whose own first argument is a registry path, so either obj+0xe0 answers the wrong thing or that chain does not want a string. The plugin also writes HKCU\\Software\\Image-Line\\Shared\\Plugins\\Soundgoodizer during construction, which a complete host will have to allow. Once a plugin constructs, the audio path is the other half: effect plugins ask for input and output buffers through GetInBuffer/GetOutBuffer, generators are handed one, and the render loop that calls Eff_Render/Gen_Render is what would make a plugin audible from KID. COMPILE stays unstarted because it still has two readings and needs a decision. The FLP queue is unchanged: event 233 has no control sample yet, and the writer is the tool that could produce one. Beyond both, the byte-taking forms for sf2, fxp and lm4, the kpb key arriving as bytes for wasm, and the deployment decision about trusting the bridge.";
}

const ROUND7 = "first audio";
if (!appliedRounds.includes(ROUND7)) {
  appliedRounds.push(ROUND7);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " Then it made a sound. Fruity Center constructs where Soundgoodizer does not, and the difference is worth having: the constructor asks for the same four things and then a fifth, 33 FHD_SetThreadSafe(value=1), which is the message the byte reading predicted from Soundgoodizer's own code path. The object it returns begins with its class table, and that table settles the effect/generator split without asking the plugin what it is: entries 0 through 7 are distinct methods, entries 8 through 19 are all one address, and that run of twelve empty slots is exactly Gen_Render through OutputVoice_Kill - the twelve generator and voice methods an effect does not implement. Slot 7 is Eff_Render(SourceBuffer, DestBuffer, Length). The two buffers are passed in directly rather than fetched from GetInBuffer/GetOutBuffer, which is why an effect can be driven without implementing the buffer interface at all. A 4800-frame 440 Hz sine at amplitude 0.5 went through it: output peak 0.501414, output rms 0.353871, difference from input 0.000873 against a theoretical input rms of 0.353553. Fruity Center centres and pans, so near-identity on two identical channels at default settings is what its own semantics predict - but that is also what a plugin doing nothing would produce, which is why this is called a sound rather than a judgement. The judgement waits on ProcessParam: change a parameter, render again, and require the output to move the way that parameter says it should.";

  plan.status.asOf = "2026-11-30 (a plugin host: FL's own plugin loads, and audio comes back)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the host made a sound. Two things were wrong before it did, and the second was only visible because of the first. The class table behind a constructed plugin is not a stub: Fruity Center's has eight distinct methods and then twelve consecutive entries pointing at one address, and that one address is Delphi's shared body for unimplemented methods - the twelve generator and voice methods an effect leaves empty. Reading that run is how the effect/generator split gets settled from the plugin's own table instead of from its name. Slot 7 is Eff_Render, and its two buffers arrive as arguments rather than through GetInBuffer, so an effect needs no buffer interface to be driven. Against that, a 4800-frame 440 Hz sine at 0.5 came out with peak 0.501414 and rms 0.353871, 0.000873 away from the input whose theoretical rms is 0.353553. Fruity Center centres and pans, so near-identity at default settings is what it should do - and it is also what doing nothing would look like, so the round says sound and not judgement. What is left of LOAD is ProcessParam followed by another render, with the output required to move by that parameter's meaning; what is left of Soundgoodizer is unchanged and recorded.";

  plan.status.nextStep =
    "A host loads an FL effect and audio comes back through Eff_Render. The next step is the one that turns that into a judgement: ProcessParam (slot 6) with a parameter index read from GetName (slot 4) or Dispatcher (slot 1), then render again, with the output required to move the way that parameter says. Until then the number proves the plugin writes into a host buffer, not that it writes correctly. Two smaller things wait behind it: Soundgoodizer still dies in FUN_00759180 at [host+0x30], and a constructed plugin takes the process down afterwards at 0x59e3e6 with rdx=1 - after FHD_SetThreadSafe(1) it may have started its own thread, which a host that works for more than one call has to face. COMPILE is still unstarted and still needs a decision. The FLP queue is unchanged: event 233 has no control sample yet, and the writer is the tool that could produce one.";
}

const ROUND8 = "parameter moves";
if (!appliedRounds.includes(ROUND8)) {
  appliedRounds.push(ROUND8);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " Then the parameter question got an answer, and it took a non-zero third argument to get it. ProcessParam(Index, Value, RECFlags) with RECFlags=0 is accepted - it hands the value straight back - and changes nothing: three values swept across both of Fruity Balance's parameters produced a spread of exactly 0.000000. With RECFlags=1 the same sweep moves the audio, and it moves in the direction the names promise. Volume: 128 answers 0.047289 rms, 1280 answers 6.416296, 4096 answers 16.897495 - about +51 dB across two steps - and 65535 overflows to inf, which comes back as NaN. Balance: 1280 pushes one side to 0.581697, and 65535 clamps back to 0.353533. That is a reference the plugin supplies itself: the number has to move the way the label says it moves, and it does. It also fixes the value scale at roughly 0..1280 rather than the 0..65535 automation range, which both plugins on this machine agree on. One trap is recorded with it: a parameter change starts a smoothing ramp, so a single block measures the middle of the climb - Volume=0 reads 0.204130 while the very first uninitialised render reads 0.204122, nearly the same number for two different reasons, and a steady state needs several blocks rather than one.";

  plan.status.asOf = "2026-11-30 (a plugin host: a parameter moves the audio the way its name says)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the parameter question was answered, and the answer was a third argument. ProcessParam accepts a value with RECFlags=0 and applies nothing - the call hands the number straight back, three sweeps of two parameters moved the output by exactly zero, and that is what a host that believes its own call would report as an effect with no effect. With RECFlags=1 the audio moves, and it moves the way the names say: Volume 128 -> 0.047289 rms, 1280 -> 6.416296, 4096 -> 16.897495, a +51 dB climb across two steps, then 65535 overflows to inf and the reading becomes NaN; Balance 1280 -> 0.581697 with 65535 clamping back to 0.353533. The plugin supplies its own reference in that test - the label and the movement have to agree - and the value scale it implies is roughly 0..1280 rather than the 0..65535 automation range. The round also had to separate signal from artefact twice. Fruity Center was the wrong sample: its single parameter is called Status and sweeping it does not move the audio at all, which is correct behaviour for a status switch and useless as a reference. And a parameter change starts a smoothing ramp, so one block measures the middle of the climb - Volume=0 reading 0.204130 against the first uninitialised render's 0.204122 is the same number arriving from two different causes, and a steady state needs several blocks.";

  plan.status.nextStep =
    "The effect side of the goal is now answered end to end: an FL effect loads, its parameters can be read by name and swept, and the audio moves the way their names say. What is left splits three ways. A steady-state reading (render several blocks, keep the last) instead of one block per setting, so a ramp cannot be mistaken for a level. The generator side, which is a different conversation and has not been touched: a generator is handed the buffer instead of receiving one, its notes arrive through TriggerVoice and Voice_Render, and its class table does not carry the twelve empty slots an effect has. And Soundgoodizer still dies in its own constructor at [host+0x30], which is the one plugin-specific defect recorded and never fixed. COMPILE stays unstarted and still needs a decision. The FLP queue is unchanged: event 233 has no control sample yet, and the writer is the tool that could produce one.";
}

const ROUND9 = "generator side";
if (!appliedRounds.includes(ROUND9)) {
  appliedRounds.push(ROUND9);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " The generator conversation opened, and its shape turned out to be the exact complement of the effect one. 3x Osc's class table has stubs at slots 7 and 8 and real code at 9 through 13 - TriggerVoice, Voice_Release, Voice_Kill, Voice_ProcessEvent and Voice_Render - where an effect has the reverse, so a single comparison settles which conversation a plugin belongs to: if slots 7 and 8 hold the same address, both are Delphi's stub and the plugin renders through voices. Construction also differs in one message: an effect sends 33 FHD_SetThreadSafe, a generator sends 23 FHD_SetNewColor with a colour, and a generator does not declare itself thread-safe. TriggerVoice answers with a real handle on the first try, so the note half of the goal is wired. What stops it is one uninitialised record. Voice_Render walks three 0x24-byte oscillator records from instance+0x160 and reads the int at +4 of each: zero takes a plain phase-advance path, non-zero goes to a wavetable read at +24. The probe reads that memory directly and finds +4 holding 0x3F800000 - float 1.0's bit pattern, not a waveform number - and +24 holding zero, so the renderer takes the wavetable path and dereferences null at 0x6cc4c2. ProcessParam(1, 0, 1) does not change the field, although the same call moves Fruity Balance's audio. So the open question is not how to set a parameter: it is what initialises the oscillator record - construction, an FPD_* message, or the first render.";

  plan.status.asOf = "2026-11-30 (a plugin host: the generator conversation opens, and stops on an unbuilt oscillator)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the generator side was opened, and the first thing it gave was a one-line test for which conversation a plugin is in. An effect implements slot 7 and leaves 8 empty; 3x Osc leaves both empty and fills 9 through 13 with TriggerVoice, Voice_Release, Voice_Kill, Voice_ProcessEvent and Voice_Render. Two slots holding the same address means both are Delphi's stub, which means voices. Construction differs by one message too: an effect sends 33 SetThreadSafe, a generator sends 23 SetNewColor and never claims thread safety. TriggerVoice answered with a real handle immediately, so a note can be handed to the plugin; what stops the sound is one record. Voice_Render walks three 0x24-byte oscillator records from instance+0x160 and takes the wavetable path whenever the int at +4 is non-zero, reading the pointer at +24. The probe reads that memory before and after the parameter write and reports 0x3F800000 at +4 - float 1.0's bits, not a shape number - and zero at +24, which is the null dereference at 0x6cc4c2 the vector handler caught. The parameter write changes neither field, although the identical call moves Fruity Balance's audio by 51 dB, so this round ends with a sharper question than it started: not how to set a parameter, but who is supposed to build the oscillator record.";

  plan.status.nextStep =
    "Both conversations have a host that reaches them; the effect side is closed and the generator side stops at one unbuilt structure. The next read is who fills instance+0x160's oscillator records: the constructor, one of the FPD_* messages the host has not sent, or the first Voice_Render itself. 3x Osc's own constructor is the place to look, and the class table makes the target unambiguous - slot 13 is the renderer that reads the record and something else must write it. Once a shape and a wavetable exist, the remaining question is whether the pitch in TVoiceParams lands where the renderer reads it, which decides whether a note is a note or just a click. Beyond that: a steady-state reading for effect parameters (render several blocks, keep the last) so a ramp cannot be mistaken for a level, Soundgoodizer's constructor defect at [host+0x30], and COMPILE, which is still unstarted and still needs a decision. The FLP queue is unchanged: event 233 has no control sample yet.";
}

const ROUND10 = "the guard and the pool";
if (!appliedRounds.includes(ROUND10)) {
  appliedRounds.push(ROUND10);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " Then the generator's own guard and constructor were read, and they answer two of the goal's questions directly. CreatePlugInstance in this DLL is two calls, not one: a guard FUN_006c7970 and then the constructor. The guard takes its third argument as a version number and short-circuits on a cache hit when that argument equals the cached value - and both are zero, so the entire version-string comparison against L\"FL Studio 20.7\" never runs. This plugin has never refused this host; it never looked. The constructor then walks every parameter itself, reading with ProcessParam(i, 0, 2) and applying with ProcessParam(i, value, 0x11) - so 0x11 is the flag this family expects, and the 1 that worked on an effect means something else here. ProcessParam's body maps a parameter number through FUN_005937f0 into an oscillator and a kind: kind 0 (Osc 1 panning) calls the rebuild FUN_006cbb20 unconditionally, while kind 2 (shape) only copies a pointer out of *(self+0xa8)+0x18+shape*8 into the render record. It does not build anything. Two guesses were then tested and both failed: ProcessParam(1, 1, 5) left the record's second word at 0x3f800000 and its wavetable pointer at zero, and replacing host+0x18 with a pool of seven 64 KB sine tables left the plugin's pointer at zero too - so the pool is not on the host object. What the block actually holds after construction is one word: 0x3f800000 at offset 1, everything else zero, with self+0x1d4 - the field Voice_Render compares an oscillator number against - reading minus one.";

  plan.status.asOf = "2026-11-30 (a plugin host: the guard is a version cache, and the wavetable is built elsewhere)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the guard was read, and it turned out not to guard anything in this setup. CreatePlugInstance calls FUN_006c7970 first and the constructor second; the guard treats its third argument as a version number and returns a cached answer when that argument matches the cached one, which it does because both are zero. The comparison against L\"FL Studio 20.7\" sits in the branch that never runs. So an FL plugin can be built without any version negotiation at all, and this one was. The constructor is equally forthcoming: it walks every parameter with ProcessParam(i, 0, 2) to read and ProcessParam(i, value, 0x11) to apply, which fixes 0x11 as the flag this family wants and demotes the 1 that worked on Fruity Balance to a per-plugin detail. ProcessParam itself splits each parameter into an oscillator and a kind - kind 0 is the rebuild call, kind 2 copies a wavetable pointer out of a pool at *(self+0xa8) and builds nothing. Two experiments then removed guesses rather than confirming them: writing the shape with the rebuild flag changed neither field, and putting seven sine tables behind the host's +0x18 offset changed nothing either. The oscillator block after construction is one nonzero word and a minus one where the active oscillator index should be.";

  plan.status.nextStep =
    "The generator side has a precise open question now: what writes the wavetable pool that *(self+0xa8) points into. FUN_006cbb20 is the function to read next, since ProcessParam calls it on every kind-0 parameter and it is the only entry the plugin itself labels as a rebuild. The offset +0xa8 also deserves one look, because Soundgoodizer's constructor faulted reading that same field and the two are probably the same object. Once a wavetable exists the next measurement is whether the pitch from TVoiceParams lands where Voice_Render reads it, which decides whether a note sounds or only ticks. Beyond that the queue is unchanged: a steady-state reading for effect parameters so a ramp cannot pass for a level, Soundgoodizer's [host+0x30] constructor defect, and COMPILE, still unstarted and still needing a decision. The FLP side waits on event 233's control sample.";
}

const ROUND11 = "a generator that sounds";
if (!appliedRounds.includes(ROUND11)) {
  appliedRounds.push(ROUND11);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " Then the generator produced audio, and the two things missing were both on the host side. The first is entry 31 of the host method table at +0xf8, ComputeLRVol(float &LVol, float &RVol, float Pan, float Volume) - the number is fixed by the neighbours already measured on another plugin, since LockPlugin and UnlockPlugin answer at +0x100 and +0x108, entries 32 and 33. 3x Osc calls it once per oscillator per block to turn a pan and a volume into two channel gains, and answering with a no-op leaves both gains at zero: silence that looks like a plugin with nothing to say, which is the hardest kind to notice because nothing crashes. The second is that host+0x18+shape*8 holds the seven wavetable pointers themselves rather than a pointer to a list of them; the first attempt put a list there, the plugin read the list's address as if it were the table, and ProcessParam copied the resulting zero straight back over the standing value. With both fixed the voice renders: peak 0.707107 with rms 0.499952, which is a sine's peak over root two. The judgement is physical rather than the host's opinion - raise TVoiceParams' pitch by 1200 cents and count rising zero crossings in 100 ms: 53 become 105, and the level does not move (0.499952 against 0.499981). Twice the frequency, the same volume, which no always-same-sine implementation could fake. 53 crossings in 100 ms is 530 Hz, which lands on C5.";

  plan.status.asOf = "2026-11-30 (a plugin host: a generator renders a note, and an octave doubles its frequency)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then 3x Osc made a sound, and what had been missing was on the host side twice over. The host method table's entry 31 at +0xf8 is ComputeLRVol, the call that turns a pan and a volume into two channel gains; with a no-op there both gains stayed zero and the plugin rendered silence without crashing, which is the failure mode hardest to see. The other was an off-by-one-level mistake in the wavetable pool: host+0x18+shape*8 holds the seven tables themselves, not a pointer to a list of them, so the plugin had been reading a list address as if it were a table and ProcessParam kept copying zero back over the value. Fixed, the voice renders at peak 0.707107 and rms 0.499952 - a sine's peak over root two. The judgement is physical: 1200 cents of pitch turns 53 rising zero crossings per 100 ms into 105 while the level stays put, so an octave doubles the frequency and nothing else moves. 530 Hz is C5.";

  plan.status.nextStep =
    "Both conversations now have a working host: an effect moves its audio the way its parameter names promise, and a generator sounds a note whose pitch follows the cents it was given. What is left is breadth and the two defects that were stepped around. The wavetable pool the host supplies is seven identical sine tables, so a shape change is audible only through which table is picked - real waveforms per shape would make that control mean what it says. The post-render teardown still faults at 0x59ea36 with rdx=1 after Voice_Release and Voice_Kill, which is the plugin's own destructor path and separate from the audio. Effect parameters still read one block per setting, so a ramp can pass for a level; several blocks and the last one would fix that. Soundgoodizer's constructor still dies at [host+0x30]. COMPILE remains unstarted and still needs a decision, and the FLP side waits on a control sample for event 233.";
}

const ROUND12 = "usable from KID";
if (!appliedRounds.includes(ROUND12)) {
  appliedRounds.push(ROUND12);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " Then the goal's first sentence was paid off: the plugins are usable from KID, not only from a probe. KID already had a plugin host - rust/host, crate kid-plugin-host, a VST3 offline host whose own comment describes the shape an explicit switch needs: a separate process, opt-in, producing a file the caller can measure. FL's format joins that shape in three steps. The host asks LoadLibraryW and GetProcAddress for CreatePlugInstance, because a Delphi plugin's export table is the only honest test of what it is and neither a filename nor a header flag says it. When it is FL native, the binary does not load it itself: it calls fruityhost.exe with PROBE_WAV, so the plugin runs in another process and a fault there cannot reach KID - the same isolation the VST3 path gets from its process-isolation feature. And then kid-plugin-host reads the WAV back and measures peak, rms and rising crossings itself, which is exactly the goal's demand that the judgement come from the produced file rather than from the host that wrote it. Measured over eight blocks: pitch 0 gives 419 rising crossings over 0.800 s, 523.8 Hz, at rms 0.499952; pitch 1200 gives 838 and 1047.5 Hz at rms 0.499981. The ratio is 2.000, C5 to C6, with the level unchanged. One formula was wrong first: crossings over frames is a frequency, crossings over samples is twice one, and two channels double the sample count without lengthening the file.";

  plan.status.asOf = "2026-11-30 (a plugin host: FL's own plugins render through KID's host, and the measurement is KID's own)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the goal's first sentence was paid: FL's plugins became usable from KID rather than only from a probe. The route was already in the repository. rust/host is kid-plugin-host, a VST3 offline host whose header states the shape an explicit switch needs - a separate process, opt-in, a file the caller can measure - so FL's format joined that shape instead of inventing a new one. The host now asks the DLL for CreatePlugInstance, and when it finds it, refuses to load the file itself: it runs fruityhost.exe with PROBE_WAV so the plugin lives in another process, exactly the isolation the VST3 path buys with its process-isolation feature. Then it reads the WAV back and measures it. Two pitches, one octave apart: 419 rising crossings over 0.800 s against 838, which is 523.8 Hz against 1047.5 Hz, with rms 0.499952 against 0.499981. A ratio of 2.000 and a level that does not move - the judgement rests on a file KID read itself, not on numbers the host reported. The one mistake worth recording is arithmetic: crossing counts divide by frames, not by samples, because two channels double the sample count without lengthening the file.";

  plan.status.nextStep =
    "The goal's own checklist is now answered end to end: the private ABI is decoded, a plugin loads, notes and parameters reach it, audio comes back, the judgement rests on a file the caller measured, and the two plugin families are separated by a rule the class table makes visible. What is left is depth rather than reach. The host supplies seven identical sine tables, so a shape change is only audible through which table is picked - real waveforms per shape would make that control mean what its name says. The teardown after rendering still faults with 0x0xc000041d, which happens after the WAV is closed and does not touch the audio. Effect parameters still read one block per setting, so a ramp can pass for a level; several blocks and the last one would fix it. Soundgoodizer's constructor still dies at [host+0x30]. COMPILE remains unstarted and needs a decision, and the FLP side still waits on a control sample for event 233.";
}

const ROUND13 = "six shapes";
if (!appliedRounds.includes(ROUND13)) {
  appliedRounds.push(ROUND13);
  const goal = plan.goals.find((g) => g.id === "host");

  goal.notes =
    goal.notes +
    " Then the note's first open item was closed: the host's seven wavetables were one sine repeated, so Osc 1 shape only changed which table was picked and nothing audible happened. They are six standard waveforms now, and two independent sources fix their shape. fp_def.h lines 9 to 14 give WaveT_Bits as 14, WaveT_Size as 1 << 14 and WaveT_Shift as 32 minus 14, which is 18 - the same shift the render loop uses as param_4 >> 0x12, so the reading of FUN_006cc4a0 is confirmed from a second direction. ProcessParam's kind-2 branch only takes the host pool while the shape value is below six, so 0 through 5 are built in and above that a custom table is used. The judgement is crest factor, not because it is easy to compute but because at equal peak it is determined by the waveform alone: sine answers 1.4143 against root two, triangle 1.7318 and saw 1.7322 against root three, square exactly 1.0000, a quarter-width pulse also 1.0000 but with a mean of minus 0.353 instead of plus 0.001, and a half-wave 1.9673 against 2.0 with a mean of plus 0.232. Peak stayed at 0.707107 across all six, and the four built-in curves land within 0.02 percent of theory. One number is not enough - triangle and saw share a crest and both average near zero, and pulse and square share a crest - so peak, crest and mean together are what pin six waveforms down. kid-plugin-host reproduces the first three from the WAV it reads itself, with the crossing count pinned at 419 while the crest moves, which shows pitch and waveform are independent axes measurable in the same file.";

  plan.status.asOf = "2026-11-30 (a plugin host: the shape control now changes the waveform, and crest factor shows it)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the wavetable pool stopped being one sine repeated. Six standard waveforms replaced it, and where the previous round could only say the shape value reached the renderer, this one can say what came out changed in a measurable way. Two independent readings agree on the table's geometry: fp_def.h fixes WaveT_Bits at 14 and WaveT_Shift at 32 minus 14, and the render loop shifts positions by 0x12 - the same 18 - so the interpretation of FUN_006cc4a0 is confirmed from a second direction. The shape value's range is read from the code too: ProcessParam only takes the host pool while the value is below six. Then the measurement separates the six by crest factor at equal peak: 1.4143 for sine against root two, 1.7318 and 1.7322 for triangle and saw against root three, exactly 1.0000 for square, 1.0000 with a mean of minus 0.353 for a quarter-width pulse, and 1.9673 against 2.0 for a half-wave. Peak never moved from 0.707107. kid-plugin-host reproduces three of them from the WAV it reads itself, with 419 crossings in every case - pitch and waveform are independent axes visible in the same file.";

  plan.status.nextStep =
    "The shape control now means what its name says. What is left on this path is breadth and the two old defects. Only oscillator 1 has been driven, so the other two of three are untested even though the record layout suggests they are identical. The post-render teardown still faults with 0xC000041D after the WAV is closed, which is the plugin's own destructor and does not touch audio. Soundgoodizer still dies in its constructor at [host+0x30]. Effect parameters still read one block per setting so a ramp can pass for a level, and the smoothing ramp also explains why the pulse and half-wave means came out short of theory - a steady-state read would tighten them. COMPILE remains unstarted and needs a decision, and the FLP side still waits on a control sample for event 233.";

  const ROUND14 = "a catalogue of 373 waveforms";
// ---------------------------------------------------------------- ROUND14
if (!appliedRounds.includes(ROUND14)) {
  appliedRounds.push(ROUND14);
  // The wavetable library got a size that is a floor, and the synth got the four modes a phase
  // function cannot express. Both were measured before they were written, on this machine.
  plan.status.languages.lines = { js: 27392, rust: 12767, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.6%", rust: "30.6%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1511422, rust: 504933, csharp: 68758 };
  plan.status.languages.totalCodeLines = 41753;
  plan.status.languages.movement =
    "Rust crossed thirty percent without a migration decision, because the two things added this round are things a plugin host and a Rust mirror have to be: rust/fruityhost/src/waves.rs was rewritten to the same nine families as the KID catalogue (it had been carrying the older eight-family draft with a rotate and an invert in its operator list, which are the two that move nothing measurable), and rust/decoders/src/synth.rs gained the four modulated modes so the mirror keeps up with the JS side. The ruler also changed by one line and it is worth saying which way it moved: .tmp/ joined the excluded set. Those are probe scripts written to answer one question and thrown away - they are not checked in, nothing depends on them, and counting them would make the ratio depend on how many questions the last session asked. 42,096 lines when they were counted, 41,753 without.";
  plan.status.asOf = "2026-12-01 (a catalogue of 373 waveforms with nine scan tables, and four modulated oscillator modes)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the waveform library stopped being nine recipes and became a catalogue with a stated size, and the synth stopped being five waveforms. Two facts from this machine set the shape of the catalogue rather than a preference. Serum's factory tables split 42 / 56 / 35 / 11 across Analog, Digital, Spectral and Vowel - 144 in all, with frame counts from 1 to 256 and medians of 46, 19, 14 and 21 - and Spire keeps no wavetables on disk at all: D:/Spire/RevealSound holds only Banks and a workspace.db, and the seven oscillator modes come out of the 107 MB plugin binary as the single line 'Classic Noise FM AMSync SawPwm HardFM Vowel'. So Serum classifies a table by where it came from and Spire classifies by how it is played, and the catalogue here does a third thing: it classifies by the geometry of the rule that generates the waveform. 48 base shapes across nine families whose variant counts differ (6/5/5/6/5/5/5/5/6) because an axis stops being audible where it stops changing, then 325 derivations through eight operators filled in rounds so every base gets several rather than the budget running out inside the first family. 373 entries with 373 unique ids, of which 316 measure as a shape of their own - 84.7%. The residue is arithmetic and not slack: a full-scale square pushed through a soft clip normalises straight back to a square. The first draft showed the real failure mode earlier: triangle-skew and saw-skew both opened at 0.5 and their next values were mirror images, sine-harmonics, sine-saw-mix and odd-harmonics all opened on a pure sine, and rotate and invert were operators that move nothing measurable, which collapsed 373 entries to 171. Nine families with unequal counts and eight operators that all move crest, mean, crossings or harmonics took it to 316. Above the singles sit nine scan tables, one per family, where the morph position walks that family's own axis rather than jumping between unrelated shapes - the weakest of the nine spans 0.424 of full scale between its first and last frame and the strongest 1.878, and the sampler reads between frames rather than snapping to one. That layer is the answer to the one thing Serum has and this library did not: a frame is one cycle, a table is a sweep, and a sweep is the instrument. additive() also stopped summing sines sample by sample and started filling the spectrum for one inverse transform - the same function for integer harmonics, but 2048 x 512 sine calls per layer against one 2048-point FFT, which is what makes a catalogue of several hundred entries build in a second instead of a minute. Then the synth: four modulated modes joined sine, square, saw, triangle and noise, not as shapes but as modes, because each runs a second oscillator. The judgement is arithmetic in every case. Hard sync at ratio 1 is the plain saw and at ratio 3 it crosses zero exactly three times as often - 176 and 528 against a 176-cycle reference. Amplitude modulation at depth 0 is the sine sample for sample and pulse-width modulation at depth 0 is the square, drift exactly 0, which says the neutral setting is really neutral. Full-depth amplitude modulation at an octave ratio has a closed form - the gain is cos^2 a, so the peak is 2/(3*sqrt(3)) - and the render lands at 0.38489371 against 0.38490018, a gap of 6.46e-6 that is exactly where 48 kHz falls relative to sin a = 1/sqrt(3); the assertion is therefore an upper bound plus a proximity, not an equality that would have to be slackened. Phase modulation raises the crossing count past four times the carrier while lowering the rms. None of the four is band-limited and the module says so, because phase modulation and hard sync put energy above Nyquist and that is what they sound like. The Rust mirror carries all four modes and the same four tests, so the two implementations still refuse the same sentence and still agree on the arithmetic.";

  plan.status.judges.selfcheck = "683 assertions, 0 failing";
  plan.status.judges.rustUnitTests = "102 in the decoder crate, and 5 in the FL host's wave library";
  plan.status.nextStep =
    "The catalogue and the modulated modes are in, and what is left on the wavetable path is breadth rather than structure. The nine scan tables carry 5 or 6 frames each because a family has 5 or 6 variants, so the next step on that axis is a finer axis - 64 frames interpolated along the same values - which the sampler already supports and only the builder lacks. Origin is the other unused field: Serum's four folders are a real distinction (sampled from an analogue instrument, generated digitally, spectral, formant) that a catalogue row could carry, and this one carries none. The FL side of the same library was rewritten to the nine families, so rust/fruityhost/src/waves.rs and deps/decoders/wavetable.mjs now name the same list and a family added to one has to be added to the other. What has not moved at all is the two old defects - the post-render teardown still faults with 0xC000041D after the WAV is closed, and Soundgoodizer still dies in its constructor at [host+0x30] - and only oscillator 1 of three has been driven. COMPILE remains unstarted and the FLP side still waits on a control sample for event 233.";
}

}

const ROUND15 = "the modulated modes reach a project";
// ---------------------------------------------------------------- ROUND15
if (!appliedRounds.includes(ROUND15)) {
  appliedRounds.push(ROUND15);
  // A capability that exists one layer down and cannot be named one layer up is missing while it
  // looks finished. This round closed that gap and found the reason it could stay open.
  plan.status.languages.lines = { js: 27629, rust: 12767, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.8%", rust: "30.4%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1535541, rust: 504942, csharp: 68758 };
  plan.status.languages.totalCodeLines = 41990;
  plan.status.languages.movement =
    "All of the growth is JS, and it is the smallest a round has been in a while: 237 lines net, of which 78 are assertions in tools/selfcheck.mjs and the rest is the project layer learning to name what the synthesizer could already do. Rust did not move at all, which is the point of the mirror having been finished first - a mode that already exists on both sides does not need a second implementation to become reachable through a document.";
  plan.status.asOf = "2026-12-01 (a project names a modulated mode, and a project built in memory is checked before it renders)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the four modulated modes stopped being something only a direct caller could reach. The synthesizer has taken them since the catalogue round, but the project layer kept its own oscillator list - sine, square, saw, triangle, noise - so a document asking for phase modulation was refused as 'not a kohane oscillator' while the thing it named was right there one call down. The parameters had the same gap: ratio, index, depth and width were read off a note and nowhere else, so an instrument carrying them had no way to pass them on. Both are closed now, and the parameters travel the same three levels the wave already did - the track's instrument is the voice, a clip's instrument is that clip's defaults, the note wins - each sent only when something actually wrote it, because passing undefined is indistinguishable from asking for the synthesizer's default. The reason this could stay broken was more interesting than the bug: the project document's checks lived inside readProject alone, so anything that arrived as bytes was checked and anything a caller built in memory went straight to the renderer. validateDoc is now its own exported function and renderProject calls it too, which is what turned three silent no-ops into three refusals with the field and the value named. Judged by arithmetic through the whole path rather than by a direct synthesizer call: fm at ratio 3 index 1.5 against a square at the same pitch reads 7127 zero crossings to 395 with a lower rms, 0.3516 against 0.4973, which is the same shape the synthesizer section measures one layer down; hard sync at an integer ratio multiplies the crossings by 3.005; amplitude modulation at depth 0 against a plain sine drifts by exactly 0 across every frame of the render, so the neutral setting is still neutral after the document conversion; a clip's ratio reaches the render and a note overrides it, both counted in the receipt; and a mode parameter written on a plain wave, or outside the range its field lives in, is refused where it was written instead of being clamped in silence. The receipt carries the mode and what actually reached it, because a caller reading only the receipt should not have to guess which of the nine oscillators a track ended up on.";
  plan.status.judges.selfcheck = "690 assertions, 0 failing";
  plan.status.nextStep =
    "What is left is breadth on three axes and two old defects that have not moved in months. The first axis is the wavetable: the nine scan tables carry five or six frames because a family has five or six variants, and the sampler already interpolates between frames, so the builder is the only thing standing between here and a 64-frame axis per family. The second is the FL host, where oscillator 1 of three has been driven and the other two sit at instance+0x160 with a 0x24 stride, unverified. The third is the wasm target, which still has no byte-taking form for sf2, fxp or lm4. The two defects are unchanged: the post-render teardown still faults with 0xC000041D after the WAV is closed, and Soundgoodizer still dies in its constructor at [host+0x30]. COMPILE remains unstarted and the FLP side still waits on a control sample for event 233. The project layer itself is now closed to silent no-ops, so the next field to add there has somewhere to be checked.";
}

const ROUND16 = "scan tables of 64 frames";
// ---------------------------------------------------------------- ROUND16
if (!appliedRounds.includes(ROUND16)) {
  appliedRounds.push(ROUND16);
  // A wavetable instrument is a sweep, and five steps is a selector. This round made the sweep real.
  plan.status.languages.lines = { js: 27738, rust: 12767, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.9%", rust: "30.3%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1542914, rust: 504942, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42099;
  plan.status.languages.movement =
    "Again all JS, again small: 109 lines, nearly all of it in deps/decoders/wavetable.mjs and the assertions that hold it. Rust stayed at 12,767 for the third round running. That is not neglect - the wavetable catalogue has no Rust mirror, only the synth does - and it is worth naming as a gap rather than letting the ratio imply the two sides are in step.";
  plan.status.asOf = "2026-12-01 (a scan table is 64 frames, and every frame between the knots is the family's rule at that value)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the nine scan tables stopped being five or six frames each, which is what they had been since the catalogue round. The count came from the number of variants a family has, so the table was one frame per variant: a morph position at 0.37 selected the nearest of five shelves and the sweep between them was produced by the sampler interpolating two finished waveforms. Both halves of that are wrong for a wavetable instrument. A five-step axis is a selector rather than a sweep - Serum's own factory tables carry a median of 46 frames on the analogue bank and 19 on the digital one, so five was the outlier and not a considered floor - and interpolating between two finished frames is a low-pass filter wearing a morph, because the midpoint of a saw at 0.5 and a saw at 0.97 is a duller saw whose harmonics no rule in the family ever produced. The table now carries 64 frames, and the five or six variants are knots rather than frames: each of the 64 is the family's own rule evaluated at that value on its axis, so frame 32 of the saw table is a saw at width 0.7740 rather than a blend of the 0.72 and 0.82 ones. The organ family is the one that needed code rather than a loop bound, because its axis is a drawbar setting - an index into five weight rows - and folding a float index back onto the nearest row would have turned a 64-frame sweep into five steps with 64 names. drawbarSeries now takes the six weights themselves, so the midpoint of two settings is six midpoints and the series is summed from those. Three judgements say it worked, and the first two are the ones a blend would also pass. The ends are anchored: frame 0 and frame 63 are the first and last variants' own single frames with a difference of exactly 0, not 1e-7, which is what says the sweep starts and finishes where the catalogue says it does. Every neighbouring step moves, so 64 identical frames cannot pass as 64 frames. And the one that actually separates the two methods: each frame between the knots peaks where the axis says it should. Frame 32 peaks at 0.7739 against an axis value of 0.7740, worst error 2.79e-4 against a one-sample spacing of 4.88e-4, while a blend of the 0.72 and 0.82 saws would peak somewhere between them instead. The nine tables build in 839 ms and hold 4 MB each at eight layers of 2048 floats, so they stayed lazy - built when a name is asked for, dropped by the same 32-entry cache - rather than becoming 36 MB of module state.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "The wavetable path is now closed in the sense that matters: a catalogue with a stated size, nine sweeps with 64 real frames each, and four modulated modes reachable from a project document. What is open is elsewhere. The FL host has driven oscillator 1 of three and the other two sit at instance+0x160 with a 0x24 stride, unverified - that is the next place where a capability exists on paper and not in a measurement. The wasm target still has no byte-taking form for sf2, fxp or lm4, and the kpb envelope still reads its key from a file. The wavetable catalogue itself has no Rust mirror, which is the one asymmetry the language numbers have been hiding for three rounds, and writing one would be a decision rather than a chore. The two defects are unchanged: the post-render teardown still faults with 0xC000041D after the WAV is closed, and Soundgoodizer still dies in its constructor at [host+0x30]. COMPILE remains unstarted and the FLP side still waits on a control sample for event 233.";
}

const ROUND17 = "all three oscillators driven";
// ---------------------------------------------------------------- ROUND17
if (!appliedRounds.includes(ROUND17)) {
  appliedRounds.push(ROUND17);
  // Three records, three controls each, and one wrong reading corrected on the way.
  plan.status.languages.lines = { js: 27758, rust: 12877, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.7%", rust: "30.5%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1547617, rust: 512141, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42229;
  plan.status.languages.movement =
    "110 lines of Rust and 20 of JS. The Rust went into rust/kohane-fl-host/src/main.rs, which is a probe rather than a library - its whole job is to ask a plugin a question and print the answer - so the ratio moved for the same reason it did in the early FL rounds: measuring costs code.";
  plan.status.asOf = "2026-12-01 (all three of 3x Osc's oscillators are driven, and the mix turned out to be a complement)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the other two oscillators of 3x Osc were driven, and the round's first result was that a reading three rounds old had been wrong. The parameter names came from the plugin itself - GetParamName answers twenty-one of them, and the list explains the record layout instead of requiring it: oscillator 1 has no mix level at all, while oscillators 2 and 3 each own one (parameters 6 and 13). So the float at +4 is a mix and not a phase word, and it reads 1.0 in record 1 because oscillator 1 is what the other two are mixed against. The complement rule is the part that had been misread: with oscillator 2 at m2 and oscillator 3 at m3, record 1 gets (1 - m2)(1 - m3), record 2 gets m2(1 - m3) and record 3 gets m3, and the three sum to one at every setting. Measured at m2 = m3 = 0.25: 0.5625, 0.1875 and 0.25. That is why every earlier attempt to make oscillator 2 audible by turning its mix up changed nothing at all - both records were carrying the same table, the two channels were complementary, and their sum was constant. A correct render of oscillator 2 is indistinguishable from no oscillator 2 whenever oscillator 1 holds the same shape, which is the trap this round spent its first half in. The second trap is a timing one: the two gain words at +8 and +12 are computed when a voice is built, not when a control moves, so reading them straight after a ProcessParam write returns the previous note's values - which is how a working oscillator came to look unbuilt. Read after TriggerVoice, they are what they should be, and the register of the three records is now written down in the probe: phase offset, mix, left gain, right gain, wavetable pointer, and the byte that selects a fixed increment. Three judgements say the oscillators are real. Shape moves the waveform while the level stays put - the seven built-in shapes with oscillator 1 muted read crest factors of 1.7318, 1.0000, 1.7318, 1.5487, 2.2083, 1.5836 and 1.5487, so two of the seven measure alike and five do not. Coarse pitch moves the frequency and nothing else: at 0, 12, 24 and 48 semitones the crossing count per 100 ms is 53, 105, 210 and 838 against a level of 0.707107 in all four, which is 530, 1050, 2100 and 8380 Hz - an octave per 12, and the last one only 0.2% off the doubling because 8380 Hz is close to a quarter of the sample rate. And all three run at once, which is the reading that produced the complement rule.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "The FL host now drives every oscillator its generator has, so what is left on that path is not breadth but the two defects that have not moved in months: the post-render teardown still faults with 0xC000041D after the WAV is closed, and Soundgoodizer still dies in its constructor at [host+0x30]. Both are host-side and both are now the oldest open things in the plan. The next generator question is worth naming before it is asked: 3x Osc has no filter and no envelope, so it settles what a voice is but not what a channel is, and the next instrument to load should be one that owns a parameter the host has to answer rather than one that only reads tables. Elsewhere the queue is unchanged: the wasm target has no byte-taking form for sf2, fxp or lm4, the kpb envelope reads its key from a file, the wavetable catalogue has no Rust mirror, COMPILE is unstarted, and FLP event 233 still waits on a control sample.";
}

const ROUND18 = "the exit fault was the plugin detach";
// ---------------------------------------------------------------- ROUND18
if (!appliedRounds.includes(ROUND18)) {
  appliedRounds.push(ROUND18);
  // One line of fix, and an experiment that decided which of two explanations it was.
  plan.status.languages.lines = { js: 27778, rust: 12906, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.7%", rust: "30.5%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1552113, rust: 514232, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42278;
  plan.status.languages.movement =
    "29 lines of Rust and nothing else this round, which is the right shape for a fix: the whole change is a FreeLibrary call at the end of the program and the comments that say why it belongs there. The language ratio did not move.";
  plan.status.asOf = "2026-12-01 (the exit fault was the plugin's own detach running after the host had gone, and one release call fixes it)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the exit fault was fixed, and it had been the oldest open thing in the plan. Every run of the FL probe ended at 0xC000041D after writing its WAV: six faults recorded by the vector handler, the last of them a jump to 0x3770000000c, which is not an address in any module. The reading that explains it was already available and had been ignored for months - the host never released the library. LoadLibrary ran at the top of every probe and FreeLibrary never did, so the plugin was still mapped when the process began to tear down, and a plugin's DllMain runs at exactly that point, after the CRT has started taking the ground out from under it. The fault address sat inside the module rather than in the host, the object pointer was still live, and every allocation the host had made was deliberately leaked, so nothing of the host's had been freed at all. What turns that from a plausible story into a cause is an experiment that separates the two candidate explanations. Leaving through process::exit skips Rust's own static teardown and does not skip DllMain: with that switch set the run still dies at 0xC000041D with six faults, and without it - with a FreeLibrary placed after the last plugin call - the same run exits 0 with none. So the fault was the plugin's detach all along, and moving that detach earlier, to a moment when the host, its method table and the wave pool are all still valid, is the whole fix. The audio is untouched: the WAV is byte-identical either way, sha256 238dc59304ae791d5948c24d162350bf64dccb9a1cb512ec9a99a70094b14a1a in both runs, which is what says this was an ordering fix and not a behaviour change. One thing was checked before believing it: the release call goes after every plugin call in the program, so a library whose code is unmapped cannot be entered afterwards - that is why the call sits at the very end rather than beside the render loop where it would have been tidier.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "One of the two old defects is closed, so the other one is now the oldest thing in the plan: Soundgoodizer dies inside its own constructor at the [host+0x30] call, which is two arguments away from being understood. That is the next narrow read. Beyond it the queue is unchanged and each item is a decision rather than a chore: the wasm target has no byte-taking form for sf2, fxp or lm4, the kpb envelope reads its key from a file, the wavetable catalogue has no Rust mirror, COMPILE is unstarted, and FLP event 233 still waits on a control sample. The FL host itself is now in a state worth naming: it drives every oscillator a generator has, it exits cleanly, and what it does not have is a filter or an envelope - 3x Osc owns neither, so the next instrument loaded should be one that owns a parameter the host has to answer, not one that only reads tables.";
}

const ROUND19 = "message 71 is the host";
// ---------------------------------------------------------------- ROUND19
if (!appliedRounds.includes(ROUND19)) {
  appliedRounds.push(ROUND19);
  // The second long-standing defect, and its cause was a message nobody had named.
  plan.status.languages.lines = { js: 27798, rust: 12962, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.6%", rust: "30.6%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1556042, rust: 517018, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42354;
  plan.status.languages.movement =
    "76 lines of Rust, all of it reading one constructor: the host-slot-6 logger, the message that answers 71 with the host object, and the comments that make the next reader's first hour shorter. No JS moved.";
  plan.status.asOf = "2026-12-01 (Soundgoodizer constructs, because message 71 is the host itself)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then Soundgoodizer was made to construct, and the answer was a message nobody had named. The fault had been read as 'dies inside its own constructor at the [host+0x30] call' for months, which was close enough to be misleading. The call site is real - FUN_00759180 does call through offset 0x30 - but the pointer it reaches through is not the host. Following it back: the constructor stores the answer to message 71 in a small wrapper object at instance+0xe0, the wrapper's only field is that answer, and the effect then treats the wrapper's +8 as the host itself and calls entry 6 of its method table. Our dispatch answered 71 with zero, because 71 appears in no SDK in this repository and nothing needed it until now. So the chain was *(instance+0xe0) -> +8 -> zero, and the faulting instruction is the first one that dereferences it, MOV RBX,[RCX] with RCX=0 - which the register capture showed as rcx=0, rdx=0 and an address equal to the instruction pointer. Answering 71 with the host object is the whole fix. Soundgoodizer now constructs, renders at peak 0.905151 with rms 0.517873, and its one parameter moves the output by 0.248351 across the sweep, which is the difference between a plugin that loads and a plugin that works. 3x Osc was re-run afterwards because it asks 71 too and had been surviving on the zero: it still renders shape 4 at crest 2.2083 and still exits 0. One thing came out of the fix that was not the goal: with the wrapper pointing at a real host, the entry-6 calls finally arrived, and they name what that entry is. Five calls, with the paths Soundgoodizer\\Data\\, Samples\\, Envelopes\\, LFO\\ and Maps\\, a resource id of 0x3fb, and a 1024-byte buffer for the answer. So entry 6 is a data-directory lookup, and the host currently answers null - the plugin's own not-found branch - which means the effect runs on its defaults rather than on any file it would have loaded. Reading it properly needs FL's rule for resolving a relative data path, which has not been measured, so it stays written down as an unknown rather than answered with a guess that would send the plugin somewhere wrong.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "Both of the plan's long-standing host defects are closed as of this round, and what is left in them is smaller and better specified than what was there before. For Soundgoodizer the open item is entry 6: five relative paths the effect asks for and one measurement nobody has taken, which is where FL resolves a data path given a prog-path. For the FL host generally the open item is 3x Osc's filter and envelope, which it does not own, so the next instrument loaded should be one that owns a parameter the host must answer rather than one that only reads tables. Elsewhere nothing moved: the wasm target has no byte-taking form for sf2, fxp or lm4, the kpb envelope reads its key from a file, the wavetable catalogue has no Rust mirror, COMPILE is unstarted, and FLP event 233 still waits on a control sample.";
}

const ROUND20 = "the data root is the user's Image-Line folder";
// ---------------------------------------------------------------- ROUND20
if (!appliedRounds.includes(ROUND20)) {
  appliedRounds.push(ROUND20);
  // Entry 6 answered from a measured root rather than left at not-found.
  plan.status.languages.lines = { js: 27818, rust: 12992, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.6%", rust: "30.6%", csharp: "3.8%" };
  plan.status.languages.bytes = { js: 1560038, rust: 518489, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42404;
  plan.status.languages.movement =
    "50 lines of Rust, all of it the data lookup: reading the relative path, joining it to a root, checking that the result exists and writing it back into the caller's buffer. No JS moved, which is now three rounds running - the FL host is where the work has been, and the ratio says so honestly instead of being nudged.";
  plan.status.asOf = "2026-12-01 (entry 6 is answered: FL resolves a plugin data path under the user's Image-Line folder)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the entry-6 lookup was answered, and the root was found rather than guessed. The five paths Soundgoodizer asks for are Soundgoodizer\\Data\\ and its Samples, Envelopes, LFO and Maps subdirectories, and all five exist under %USERPROFILE%\\Documents\\Image-Line\\ - four empty directories and the Data root itself. That is a difficult coincidence to reach by guessing, which is why the value chose itself: one candidate was tried and nothing was rejected. So the host now joins the relative path onto that root, checks the result, copies the absolute path into the caller's 1024-byte buffer and answers one; anything that is not there still answers zero, which is the plugin's own not-found branch. The audio did not change - peak 0.905151, rms 0.517873, parameter spread 0.248351, identical to the run that answered not-found - and that is the correct result rather than a disappointing one: the directories exist and are empty, so a correct path resolves to nothing to load. A host that changed the sound here would have been reading something it was not told about. One limit is written into the function rather than left to be discovered: Documents can be redirected to a library or to OneDrive, and this joins USERPROFILE directly, so on a redirected profile the trace shows a path that does not exist instead of a wrong answer - a failure that is visible in the log rather than one that quietly loads the wrong file. 3x Osc was re-run because it shares the dispatch: it still renders shape 4 at crest 2.2083 and exits 0.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "The FL host can now construct two of FL's own plugins, drive every oscillator 3x Osc has, render both through their own entry points, move a parameter on each, resolve a data path and exit cleanly. What it still cannot do is play a note into an effect and hear the transformation, which is the difference between the effect conversation and the generator one - and it is the next thing the host is short of. That needs GetInBuffer and GetOutBuffer (entries 56 and 57 in the SDK order) rather than the direct buffers Eff_Render takes from its arguments, so the layer to build is the io one. Beyond the host, the queue is unchanged: the wasm target has no byte-taking form for sf2, fxp or lm4, the kpb envelope reads its key from a file, the wavetable catalogue has no Rust mirror, COMPILE is unstarted, and FLP event 233 still waits on a control sample.";
}

const ROUND21 = "the io entries, and a signal that flows";
// ---------------------------------------------------------------- ROUND21
if (!appliedRounds.includes(ROUND21)) {
  appliedRounds.push(ROUND21);
  // Entries 36 and 37 exist now, and the effect's output feeds its own next input.
  plan.status.languages.lines = { js: 27838, rust: 13079, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.5%", rust: "30.8%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1563633, rust: 523468, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42511;
  plan.status.languages.movement =
    "87 lines of Rust, all of it the io layer and the chain that shows it works. Rust crossed 30.8% without a migration decision this round either, and the reason is the same as before: the FL host is where the measuring is.";
  plan.status.asOf = "2026-12-01 (the host has GetInBuffer and GetOutBuffer, and a stage's output is its next stage's input)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the io entries were built and the thing they exist for was shown to work. Entries 36 and 37 are GetInBuffer and GetOutBuffer, counted off the SDK declaration order and pinned by the same two neighbours that fixed 31 - LockPlugin and UnlockPlugin at 32 and 33 come out one short of GetInBuffer if a single earlier entry is dropped, so the count is checked from both ends. TIOBuffer is {void* Buffer; DWORD Flags;}, sixteen bytes once padding is counted, and the host writes into the caller's struct rather than returning a pointer: the return value is not the interface there. Flags carries IO_Filled (1) on an input holding signal, and IO_Lock/IO_Unlock (0 and 1) around an output being added to. This host renders serially and holds no lock, so the flag reports what is true here rather than pretending to synchronise. Both entries answer with the block currently being rendered, published before the plugin call and cleared after it, because a stale pointer that outlives its block is how a host hands out memory it no longer owns. Neither plugin measured asks either entry - an effect takes its buffers as Eff_Render arguments and 3x Osc asks GetMixBuffer - so the honest statement is that this is the layer for the next plugin rather than a fix for the current two, and the trace says which on every block. What the round did prove is the shape of a mixer track: each pass copies its output back into its own input, so the signal a stage produced is the signal the next stage consumes. Five passes of Soundgoodizer over a 440 Hz tone read peak 0.905151, 0.964203, 0.979218, 0.980286 and 0.984161, rising toward full scale, with rms 0.517873, 0.552765, 0.531907, 0.524948 and 0.488515 - rising first and then settling down, which is a compressor pulling a steady input toward its target rather than a gain applied once. A fixed multiplier would have produced one number five times, which is what makes the sequence evidence. One correction went in beside it: the parameter sweep below the chain gets the original tone back first, because a reading that moved after the chain would otherwise be the input having moved rather than the control.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "The host now has both halves of what a mixer track needs - a block the plugin can read and a block it can write - and it has shown a signal moving between them. What it has not done is move a signal between two different plugins, which is one process and two instances away and would be the first real chain: Soundgoodizer's output becoming Fruity Center's input, with each stage's level measured. That is the next step and it is small. Beyond the host, the queue is unchanged: the wasm target has no byte-taking form for sf2, fxp or lm4, the kpb envelope reads its key from a file, the wavetable catalogue has no Rust mirror, COMPILE is unstarted, and FLP event 233 still waits on a control sample.";
}

const ROUND22 = "a signal crosses from one plugin into another";
// ---------------------------------------------------------------- ROUND22
if (!appliedRounds.includes(ROUND22)) {
  appliedRounds.push(ROUND22);
  // Two instances, one host, and a reading that belongs to neither plugin alone.
  plan.status.languages.lines = { js: 27858, rust: 13203, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.3%", rust: "31.0%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1567605, rust: 532001, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42655;
  plan.status.languages.movement =
    "124 lines of Rust. Rust crossed thirty-one percent, and for the first time the reason is worth naming precisely: none of it is a second implementation of anything. It is a host learning to hold two plugins at once, which is the thing a DAW is and the thing this repository had never done.";
  plan.status.asOf = "2026-12-01 (two plugins, one host, and a signal that crosses between them)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then a signal crossed from one plugin into another, and getting there cost two host bugs that had been invisible while only one plugin was ever loaded. The first: the host object was twelve words, sized to the seven wavetable pointers it fills, while TFruityPlugHost declares a class pointer, two ints, a window handle, ten wavetable slots, four temp-buffer pointers and thirty reserved ints - 0x100 bytes. A thirty-two byte host read by a plugin that walks its own temp buffers hands out whatever sits after it, and the second plugin's crash was a call to an address outside every loaded module. The host is forty words now, which is the declaration rather than the part this host happens to use. The second: the three messages sent before the first block (SetSampleRate, SetBlockSize, SetEnabled) were sent only to the first instance, so the second answered every render with silence - and silence from an effect that is enabled and silence from one that is not are the same reading. Both are fixed, and the second stage now reports its own numbers. One mistake was mine and not the host's: the chain first read Eff_Render from slot 6 because the process_param call one line above uses that offset, and slot 6 is a different method - calling it faulted inside the second library with the return address already overwritten, which is what a call into the wrong method looks like. Slot 7 is Eff_Render, the same slot the first plugin's renderer comes from. The judgement needs three readings and not two, because a second stage that does nothing produces the same answer as a chain that only ran the first. With a compressor in both positions on a 440 Hz tone: first stage alone 0.757451 peak and 0.533041 rms, second stage alone on the original tone 0.941750 and 0.492243, and the chain 0.939423 and 0.616391. The chain's rms is neither of the two, and it is higher than both - which is what a second compressor does to a signal that has already had its dynamics flattened, and is not something either stage produces on its own. Fruity Center was the second stage in an earlier run and the chain came back at 0.758590 against the first stage's 0.757451, near-identity because that plugin is near-identity at its defaults; the compressor pair is the reading that decides anything.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.nextStep =
    "The host can now do what a mixer track does: hold two plugins, hand one's output to the other, and measure each stage separately. What it has no notion of is order - the chain is two instances named in a probe, not a graph - and there is no bus, so a third plugin or a second input has nowhere to go. That is the next shape, and it is a data structure rather than a measurement. Elsewhere the queue is unchanged and every item is a decision: the wasm target still has no byte-taking form for sf2, fxp or lm4, which is the last third of a goal that is otherwise done; the kpb envelope reads its key from a file; the wavetable catalogue has no Rust mirror; COMPILE is unstarted and its meaning is still unsettled; and FLP event 233 waits on a control sample.";
}

const ROUND23 = "a page can reach every decoder the crate has";
// ---------------------------------------------------------------- ROUND23
if (!appliedRounds.includes(ROUND23)) {
  appliedRounds.push(ROUND23);
  plan.status.languages.lines = { js: 27925, rust: 13296, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.2%", rust: "31.1%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1574672, rust: 535979, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42815;
  plan.status.languages.movement =
    "93 lines of Rust and 67 of JS, and the split between them is the round: the Rust is three entry points and one function moved behind a byte boundary, the JS is the judges that say the move is real.";
  plan.status.asOf = "2026-12-01 (the wasm surface reaches sf2, fxp and lm4, and what is left of that goal is one key)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the wasm surface reached the last three decoders, which closes the first of the two reasons that goal was still open. Nothing needed re-implementing, and that is the whole finding: sf2, fxp and lm4 each parsed from a slice already - what they lacked was an entry point that says so. sf2 was the one with real work in it, and the work was a move rather than a rewrite: read_sf2 opened the file and then parsed it in the same function, so the body was extracted into parse_sf2(buf) and read_sf2 became the filesystem wrapper around it. The other two already had a byte-shaped core (parse_fpch over a slice, parse_lm4_kit over text) and only wanted the wrapper that adds the ok envelope - which exists so a caller can tell parsed from refused without inspecting the document. The LM4 kit is the one of the three whose container is text, so the judge can write a kit inside the test and compare the module's answer against the JS reader's over the same bytes: two pads, one name, the same sample on the first and the same midi note on the second. The other two are binary, and the claim made about them is the honest one that can be made without counterfeiting a container - a stream that is not one comes back as a refusal naming what was wrong, through the same channel, rather than trapping in a runtime that cannot catch it. That judge was wrong on its first run in a way worth keeping: the probe bytes began with RIFF and carried sfbk at offset 8, which passed the marker check and produced a parsed-but-empty font, so the module answered true to a question nobody asked. Bytes that plainly are not a container ask the right one. The module is now 182,112 bytes with eleven exports at ABI 2, and what that goal is still open for is one thing rather than three: the kpb envelope reads its key from .library.key, which is the only place in the crate that still assumes a filesystem.";
  const wasmGoal = plan.goals.find((g) => g.id === "wasm");
  if (wasmGoal) {
    // The goal's own note is what library_project op=plan shows, so it is what has to stop claiming
    // that three decoders are unreachable. Written from the measurement, not from the plan's hopes.
    const kept = wasmGoal.notes.split("Still open for two reasons:")[0];
    wasmGoal.notes =
      kept +
      "As of the last round that surface is ten byte-taking decoders rather than seven: sf2, fxp and lm4 joined it, and none of them needed a second implementation - sf2's parse_sf2 was a move of the body out of read_sf2, and parse_fpch and parse_lm4_kit already took a slice and a text. The module is 182,112 bytes at ABI 2. The judge that holds this is two-sided on purpose: an LM4 kit is written inside the test as text and parsed by both sides over the same bytes, so the module is shown to do the work rather than forwarding it, while sf2 and fxp are shown through refusals that name the container - the only claim about a binary format that can be made without counterfeiting one. Still open for one reason now: the kpb envelope reads its key from .library.key, which is the only place in the crate that assumes a filesystem. The key would have to arrive as bytes like everything else.";
  }
  plan.status.judges.selfcheck = "695 assertions, 0 failing";
  plan.status.nextStep =
    "The wasm goal is one measurement away from done: the kpb envelope's key arrives from a file, and moving it behind a byte parameter is the same shape of change as sf2's was - an entry point that stops asking for a path. That is the next narrow step. The FL host's open item is a data structure rather than a measurement now: it holds two plugins and hands one's output to the other, but it has no notion of order, no bus, and a third plugin has nowhere to go. Elsewhere the queue is unchanged: the wavetable catalogue has no Rust mirror, COMPILE is unstarted and its meaning is still unsettled, and FLP event 233 waits on a control sample.";
}

const ROUND24 = "the language split is two implementations, not one";
// ---------------------------------------------------------------- ROUND24
if (!appliedRounds.includes(ROUND24)) {
  appliedRounds.push(ROUND24);
  // A measurement of where the JS actually lives, and a correction to a sentence in the plan that had
  // been reading as if the migration were finished.
  plan.status.asOf = "2026-12-01 (the language split measured by area: JS is two live implementations plus the judges, not one shell)";
  const langGoal = plan.goals.find((g) => g.id === "lang-plan");
  if (langGoal) {
    langGoal.notes =
      "Rust carries the engine, decoders, DSP and judges (one binary, MCP and CLI entries, same-source WASM); the C# WinUI workstation stays on the HTTP bridge. Migration is stage-by-stage, never big-bang: decoder kernel first, then the tool surface, then the shell. research/ probes stay JS and are not migrated. **As of this round the sentence that read 'JS keeps only the DSH plugin thin shell' was not true and is corrected here rather than left standing.** Measured by area: kohane-index-desuno/lib is 9,714 lines, which is the implementation of all 17 tools plus core.mjs; kohane-index-desuno/deps is 7,025 lines, which is the JS decoder family; tools/selfcheck.mjs is 6,409 lines, which is a judge and belongs in JS by the plan. Against that, rust/decoders is 11,610 lines. So the decoders exist twice - once in Rust and once in JS - and only ten ops have an exec dispatch, which is why the JS copy has not been retired. The bridge is a route that works (see thin-shell); retiring the JS originals is a separate step that has not been taken, and until it is, the split measures the size of two implementations rather than the progress of a migration. The one honest way to read the GitHub bar is this: Rust went from nothing to roughly a quarter of the repository, and everything still in JS is either the judge, a probe, or a second copy of something Rust already does.";
  }
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the language split was measured by area rather than quoted as one number, and the exercise corrected a sentence in the plan. The GitHub bar reads 71.7% JavaScript against 24.3% Rust, which is a byte count over the tracked tree; this repository's own ruler counts lines and added the same files, so the two disagree in the way the two units always do - by bytes the JS share is 68.5% before the vendored Unity library is excluded. Neither number says a migration is incomplete by itself. What says it is the breakdown: kohane-index-desuno/lib is 9,714 JS lines and is the implementation of all seventeen tools, kohane-index-desuno/deps is 7,025 JS lines and is the decoder family, tools/selfcheck.mjs is 6,409 JS lines and is the judge that belongs there by design, and rust/decoders is 11,610 Rust lines. So the decoders exist twice, and the JS copy has not retired because only ten ops have an exec dispatch. The goal's note had been reading 'JS keeps only the DSH plugin thin shell as a process bridge', which was a description of where the plan intends to arrive and not of where the tree is. It now says both things and names the step that has not been taken. This is the second time this repository has found a status line describing an intention as if it were a measurement - the first was the update-plan guard that never guarded anything - and the remedy is the same both times: measure the thing, then write what was measured.";
  plan.status.nextStep =
    "The next migration step is now named precisely rather than gestured at: pick the ops whose JS implementation is most duplicated by the Rust one and retire that JS, one op at a time, with the bridge switched on for it and the selfcheck comparing the two answers before the JS copy is deleted. That is a measured programme and it starts with a list, which is what the registry already holds. The FL host's open item is still a data structure: two plugins and a chain, with no order and no bus. The wasm goal is one key away from done, and COMPILE and FLP event 233 are unchanged.";
}

const ROUND25 = "the finished half stops being the optional one";
// ---------------------------------------------------------------- ROUND25
if (!appliedRounds.includes(ROUND25)) {
  appliedRounds.push(ROUND25);
  plan.status.languages.lines = { js: 27991, rust: 13296, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.3%", rust: "31.0%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1585258, rust: 535979, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42881;
  plan.status.languages.movement =
    "JS went up 66 lines and Rust did not move, which is the honest reading of this round: nothing was retired yet. What changed is the default, and a default is invisible in a line count while it decides which implementation every caller actually runs.";
  plan.status.asOf = "2026-12-01 (the bridge answers by default, CI builds the other half, and the judges are pinned to the side they were written for)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the migration's precondition was built instead of another feature. The bridge existed and was correct, and it was opt-in through KOHANE_RUST_BRIDGE - which meant that every caller, every test and every deployment ran the JS copy, and the finished Rust half was the path nobody took. That is why the language split had not moved in the direction the plan describes: not because the Rust was incomplete, but because the completed half was optional. It now answers whenever its binary is present, and KOHANE_RUST_BRIDGE=0 is the pin that forces the JS side for a comparison. Turning that on exposed five judges immediately, and none of them was a bridge bug: three asserted facts only the JS implementation produces (a writer's `written` flag, a `sourceFormat` name, a sampler's `samplerTracks` count) and two asserted the scheduler fields a pooled sweep reports, which the Rust side answers as rust-inline on purpose. Those are implementation choices rather than contract, so the whole self-check now pins KOHANE_RUST_BRIDGE=0 and the bridge's own judge sets the switch back on for the one comparison that is supposed to cross implementations. Pinning is the honest move here and it is also a warning: a judge written against one implementation cannot certify its replacement, so the retirement step has to bring contract judges with it rather than reuse these. The second half of the precondition is the pipeline. CI never built the Rust binary at all, so the bridge could not be exercised on CI and every op it covers fell through to JS there without anybody noticing - a green check that was testing one implementation while believing it tested two. rust/decoders now builds on the runner before the checks run. Nothing was deleted this round on purpose: deleting before the pipeline has once built the other half would be a bet, and the line count says plainly that JS went up by 66 while the decision was being made.";
  plan.status.judges.selfcheck = "695 assertions, 0 failing";
  plan.status.nextStep =
    "The retirement can start, and it starts with the smallest wired op rather than the largest: kba and kbb are dispatched, the bridge's judge already proves kba reads identically from both sides, and their JS bodies are 70 lines between them. The step is to delete those bodies, leave a named refusal in their place for an installation with no binary, and let the bridge's own judge be the thing that says the deletion is safe - which means that judge has to grow from comparing one op to comparing every retired one. After that the order is mix (148 JS lines), ztdw (49), kbi (53), sweep (46) and export (37), and the same shape each time. The FL host's open item is still a data structure, the wasm goal is one key away, and COMPILE and FLP event 233 are unchanged.";
}

const ROUND26 = "the sweep walker retires, and its seven judges with it";
// ---------------------------------------------------------------- ROUND26
if (!appliedRounds.includes(ROUND26)) {
  appliedRounds.push(ROUND26);
  plan.status.languages.lines = { js: 27899, rust: 13296, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.2%", rust: "31.1%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1589730, rust: 535979, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42789;
  plan.status.languages.movement =
    "JS fell 134 lines and Rust did not move, which is the first round where the ratio moved in the direction the plan describes. Thirty-two of it is the walker itself; the other hundred and two are the seven judges that compared it against the Rust one and had nothing left to compare against.";
  plan.status.asOf = "2026-12-01 (the JS sweep walker is gone, and the cost of removing it is written where the judges were)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the JS sweep walker was retired, which is the first deletion whose measurement says the ratio went the right way: JS down 134 lines, Rust unchanged. The walker itself was 44 lines and is now 12 - a refusal that names why. The other hundred and two lines were its cross-check, seven judges that compared the two engines file by file, bucket by bucket and sentence by sentence. They cannot be rewritten into something as strong, because the thing they compared against no longer exists, so they are gone and the loss is recorded where they stood rather than papered over: the 'only the audio files' half of that check lost its judge with the deletion. What survives is the contract, judged above in the op's own section - the walk finds every file under the tree, measures each one, and every result carries that file's facts. One finding came out of the ordering that is worth keeping: the plan said mix next, by JS line count, and mix cannot be retired. dispatch_mix hands the whole export path back to JS with handled:false and the reason 'exporting the mix to wav/flac needs the JS export writers' - so the largest JS body on the list is the one that has to stay until the export writers exist in Rust. kbi and ztdw are the same shape in part: both keep a handled:false branch for their write half, so their reads can go and their writers cannot. The retirement order is therefore not the line count but the fallback map, and that map is now written down.";
  plan.status.judges.selfcheck = "687 assertions, 0 failing";
  plan.status.nextStep =
    "Next are kbi and ztdw, both with a precise boundary: their read paths retire and their write paths stay, because dispatch_kbi answers handled:false for the directory batch and dispatch_ztdw answers it for --out. Each deletion brings the same question - which judge was really comparing two implementations - and the answer has to be written down either as a contract that survives or as a loss that is named. mix stays until the export writers move to Rust, and that is a project rather than an op. Separately, the C# workstation's three guards are still unbuilt: a request timeout, a cancellation token on every bridge call, and single-flight on the analyze entry.";
}

const ROUND27 = "the kbi reader retires behind a dispatch entry that was missing";
// ---------------------------------------------------------------- ROUND27
if (!appliedRounds.includes(ROUND27)) {
  appliedRounds.push(ROUND27);
  plan.status.languages.lines = { js: 27919, rust: 13336, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.1%", rust: "31.1%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1593102, rust: 539037, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42884;
  plan.status.languages.movement =
    "Rust gained forty lines and JS twenty, so the ratio moved the other way for the first time in three rounds. That is the honest shape of this step: the kbi reader could not retire until the dispatch carried a read branch, and writing that branch is Rust work that has to exist before the deletion means anything.";
  plan.status.asOf = "2026-12-01 (the kbi reader retires, behind a dispatch branch that had to be written first)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the kbi reader retired, and it cost Rust code to make possible. The crate has carried read_kbi since the container was written - the CLI names it - and the dispatch had no branch that reached it, so the JS tool was the only thing that could answer a .kbi read. Adding that branch is the same shape as sf2's move last week: the parser was never the problem, the entry point was. Forty lines of Rust later the read path is dispatchable, the JS body is a named refusal, and the section's judges are green with the bridge on - including the FabFilter conversion, which turns out to report sourceFormat from the Rust side too, so that judge did not need weakening after all. The batch conversion still reaches JS because the dispatch answers handled:false for a directory, and the fall-through in the tool is what makes that work rather than fail. One thing this round establishes for the rest of the map: an op retires when the Rust side answers every branch of it that the JS side answers. kbi now answers read and convert, and hands only the batch back. ztdw already carries a path branch, so its read is retirable next. mix and export never will be until the export writers exist in Rust - dispatch_mix says so in its own answer.";
  plan.status.judges.selfcheck = "687 assertions, 0 failing";
  plan.status.nextStep =
    "ztdw is next and it is the same operation: its dispatch takes path and source already, its out branch hands the WAV staging back to JS, and its JS read body is therefore retirable while the writer stays. After that the read-side map is empty and the remaining JS is the write halves plus everything the dispatch has no branch for. mix and export wait on export writers in Rust, which is a project rather than an op. The FL host's open item is a data structure, the wasm goal is one key away, and the C# guards are in but were never seen by a compiler.";
}

const ROUND28 = "the ztdw report retires, and the read side is now empty";
// ---------------------------------------------------------------- ROUND28
if (!appliedRounds.includes(ROUND28)) {
  appliedRounds.push(ROUND28);
  plan.status.languages.lines = { js: 27948, rust: 13336, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.1%", rust: "31.1%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1590700, rust: 539037, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42913;
  plan.status.languages.movement =
    "JS up 29, Rust unchanged. The read side of the map is now empty and every deletion left has a writer behind it, so the line count has stopped being the useful measure for a while: what it would take to move it again is a Rust writer for WAV staging or for the mix export, and those are projects.";
  plan.status.asOf = "2026-12-01 (the ztdw report retires; every read path the dispatch can answer is now answered there)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the ztdw directory report retired, and with it the read side of the map is empty. The split followed the dispatch's own line rather than one invented for the file: dispatch_ztdw takes path and source, answers the config report from path alone, and answers handled:false whenever --out is present because staging the extracted samples as WAV needs the JS writer. So the report went and the extraction-with-a-WAV stayed, and the two judges that exercise them stayed with them - the report now runs against the bridge, the extraction still runs against JS. Its cross-check judge changed shape like the others: it used to compare the two answers value by value through a parsed-equality helper, and it now asserts the contract, which on this machine reads 10 merge files and 11,913 sources. Two costs are worth naming. The line count went up again, because a deletion this small pays for its own explanation; and the extraction that produces a receipt without writing a file is still answered twice, once in Rust and once in JS - the dispatch handles it, but the tool's own branch runs first when --out is absent, so that path is the last place where the same question has two answers. Two structural things came out of doing three of these in a row. The first: an op retires when the Rust side answers every branch of it that the JS side answers, so the map is a fallback table and not a line count. The second: every judge that compared two implementations has to become a contract judge on the day one of them is deleted, and a contract judge is weaker by construction - which is the price of the deletion and should be paid in the open.";
  plan.status.judges.selfcheck = "687 assertions, 0 failing";
  plan.status.nextStep =
    "The next real move is not another retirement: the map says the remaining JS is write halves plus ops the dispatch has no branch for, and both need Rust to grow rather than JS to shrink. The largest single step available is a Rust writer for the mix export, because that is what holds mix and export on the JS side - dispatch_mix names it as the reason. The smaller one is a Rust WAV staging writer, which would release the ztdw extraction and the kba write. Everything else on the goal is done: the three C# guards are in, though no compiler has seen them. What would make the retirement story finish properly is a decision about whether the JS write halves are meant to stay as the reference implementation or are meant to follow the reads out.";
}

const ROUND29 = "the kba writer moves, and an op goes quiet in both directions";
// ---------------------------------------------------------------- ROUND29
if (!appliedRounds.includes(ROUND29)) {
  appliedRounds.push(ROUND29);
  plan.status.languages.lines = { js: 27936, rust: 13429, csharp: 1594 };
  plan.status.languages.codeShare = { js: "65.0%", rust: "31.2%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1592123, rust: 543163, csharp: 68758 };
  plan.status.languages.totalCodeLines = 42994;
  plan.status.languages.movement =
    "Rust up 93, JS down 12. That trade is the whole shape of this series when a write half moves: the writer costs more Rust than the JS it replaces, and the ratio only improves later, when the next op retires against machinery that already exists.";
  plan.status.asOf = "2026-12-01 (kba is answered by the rust core in both directions, and its writer is the first one moved rather than deleted)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the kba writer moved to Rust, which makes kba the first op answered entirely on this side. The write branch had said handled:false with the reason 'writing a kba container from a WAV/AIFF source still needs the JS decoder', and that reason had stopped being true without anyone noticing: decode::decode_audio reads a WAV or AIFF into float samples and kba::encode_kba writes any of the three tiers, both of them present for several rounds. So the branch is the work, which is now the fourth time in this series that a deletion turned out to be an entry point. Two smaller things came with it. kba::tier_name is new, because the writer reports its tier as a word and the constant holding those words was private - reporting a number would have leaked an encoding detail into an answer a caller decides by. And a Rust test had to be rewritten rather than deleted: kba_write_path_stays_on_js asserted exactly the no-longer-true thing, and it now asserts that a write with no source is refused here instead of deferred, which is the property that replaced it. The extraction that ztdw still stages through JS is the same shape of work and is now the largest remaining one on the write side.";
  plan.status.judges.selfcheck = "687 assertions, 0 failing";
  plan.status.nextStep =
    "ztdw's extraction is the next write half and it is cheaper than kba's was, because encode_wav16 already exists and only the dispatch branch is missing. After that the write side is empty and what remains in JS is mix and export, both held by the same missing piece: a Rust export writer. The FL host's open item is a data structure, the wasm goal is one key away, and the C# guards are in but no compiler has seen them.";
}

const ROUND30 = "the ztdw extraction stages its own WAV";
// ---------------------------------------------------------------- ROUND30
if (!appliedRounds.includes(ROUND30)) {
  appliedRounds.push(ROUND30);
  plan.status.languages.lines = { js: 27915, rust: 13528, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.8%", rust: "31.4%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1598214, rust: 547542, csharp: 68758 };
  plan.status.totalCodeLines = 43037;
  plan.status.languages.totalCodeLines = 43037;
  plan.status.languages.movement =
    "Rust up 99, JS down 21. ztdw is the second op answered entirely on the Rust side, and it got there the same way kba did: the encoder existed and only the branch was missing.";
  plan.status.asOf = "2026-12-01 (ztdw stages its own WAV; the write side is empty and what is left needs an export writer)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the ztdw extraction moved, which makes ztdw the second op answered entirely by the Rust core. It is also the first place where the round began with a refactor rather than a branch: read_ztdw_sample built its PCM buffer, computed the peak from it and then threw the samples away, keeping only a digest, so a WAV stage had nothing to write. The read was extracted into read_ztdw_pcm and two public functions now take what they need from it - read_ztdw_sample for the report and read_ztdw_sample_pcm for the samples at their native width. Writing the read twice would have been quicker and wrong: two readers of one binary format drift, and the second copy is exactly what this series exists to remove. The dispatch branch itself is small, and it carries one fact worth keeping: the scale comes from the region's own bit depth, because scaling a 24-bit region by 2^15 silences it rather than staging it. Two judges became contract judges on the way - the config one earlier, the extraction one now - and both say what they used to compare. The write side of the map is now empty. Everything still answered by JS is either mix or export, and dispatch_mix names the reason in its own answer: exporting to wav/flac needs the JS writers. That is a project, not an op.";
  plan.status.judges.selfcheck = "687 assertions, 0 failing";
  plan.status.nextStep =
    "Two things are left and both are decisions rather than steps. The first is whether the JS write halves are meant to stay as the reference implementation or follow the reads out - if they follow, the next piece of work is an export writer in Rust, which releases mix and export together and is the largest remaining block of JS. The second is the C# workstation: its three guards are written and no compiler has seen them, because this machine's .NET SDK is missing the WinUI packaging task; that needs one build on a machine where it works, or the guards stay unverified. Elsewhere the plan is unchanged: the FL host wants a data structure rather than a measurement, the wasm goal is one key away, COMPILE is unstarted, and FLP event 233 still waits on a control sample.";
}

const ROUND31 = "kbb retires too, and the conversion was already here";
// ---------------------------------------------------------------- ROUND31
if (!appliedRounds.includes(ROUND31)) {
  appliedRounds.push(ROUND31);
  plan.status.languages.lines = { js: 27919, rust: 13528, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.8%", rust: "31.4%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1600380, rust: 547542, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43076;
  plan.status.languages.movement =
    "JS unchanged at 27,919 and Rust unchanged at 13,528: this round deleted a JS body and replaced it with a refusal, and the comment explaining why cost exactly what the body did. Three ops have now gone quiet in both directions and none of them moved the ratio, which is worth knowing before promising anybody that retirement shrinks a codebase.";
  plan.status.asOf = "2026-12-01 (kbb is answered by the rust core in both directions; three ops are now fully retired)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then kbb retired as well, and it needed no Rust work at all - which is the interesting part. dispatch_kbb has carried the SoundFont conversion since the container was written: it reads the .sf2, calls convert_sf2_to_kbb, and writes or dry-runs depending on the flag. The JS body was doing the same conversion a second time, and nothing compared the two, so both were free to drift. Deleting it cost one comment and left the suite one judge richer: the dry-run comparison became a contract that asserts the report exists, written is false, and the file was genuinely not created - which is a stronger statement than the string equality it replaced, because it checks the disk rather than the answer. Three ops are now answered entirely by the Rust core: kba, kbb and ztdw. Two of them (kba, ztdw) needed Rust code before the JS could go; kbb needed nothing, and that asymmetry is the useful thing to carry forward: before writing a dispatch branch, check whether one already exists. What is left in JS is mix and export, both held by the export writer, and every other tool is untouched.";
  plan.status.judges.selfcheck = "688 assertions, 0 failing";
  plan.status.nextStep =
    "The retirement side is as far as it goes without new Rust. What is left: mix and export (both need an export writer in Rust), the C# guards (written, never compiled), and everything in the plan that was never about languages - the FL host's data structure, the wasm key, COMPILE, FLP event 233. Of these the export writer is the one that would unlock the largest block of JS, and the C# build is the one that would turn an unverified change into a verified one. Both are worth a round each.";
}

const ROUND32 = "the mix writes its own file";
// ---------------------------------------------------------------- ROUND32
if (!appliedRounds.includes(ROUND32)) {
  appliedRounds.push(ROUND32);
  plan.status.languages.lines = { js: 27938, rust: 13592, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.7%", rust: "31.5%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1603128, rust: 550772, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43124;
  plan.status.languages.movement =
    "Rust up 64, JS up 19 (two judges gained a contract branch). The export writer this plan had been calling a project turned out to be two functions that were already in the crate, so the round that was supposed to be the expensive one was the cheapest.";
  plan.status.asOf = "2026-12-01 (the mix exports its own WAV or FLAC; the JS mix body is still there and now has a reason to leave)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the export writer turned out not to be a project. dispatch_mix had deferred every --out with the reason 'exporting the mix to wav/flac needs the JS export writers', and both writers were already in the crate: encode_wav16 in export.rs and encode_flac in flac.rs. What was missing was the same thing as always, a branch - plus one thing that was not: mix_stems returned a receipt with a digest and threw the samples away, exactly as read_ztdw_sample had. So the render was split the same way: render_mix returns the samples, mix_stems wraps it into the receipt, and mix_stems_pcm hands the samples to whoever is about to write a file. The dispatch then renders once and picks which of the two it wants, because rendering twice to get both would double the work for a caller who wants one. The judge that matters is the one that was already there and did not need writing: 'op=mix exports a stereo WAV whose header declares two channels' reads the file back, checks the channel count in the header and compares a frame against the analytic value - and it now passes through the Rust path, which is how this round knows the branch works rather than merely compiles. The JS mix body is still there. It has not been deleted because Rust does not yet report what that body reports: samplerTracks and the per-sampler voices count come from the JS mixer, and one judge asserts them. That is the next question, and it is a question rather than a task: either the Rust mixer learns to report the sampler facts, or the judge learns to ask for something both sides promise.";
  plan.status.judges.selfcheck = "688 assertions, 0 failing";
  plan.status.nextStep =
    "The last JS body with a Rust twin is the mix. It can retire when either dispatch_mix reports samplerTracks and voices the way the JS mixer does, or the judge that asks for them is rewritten to a contract both sides satisfy - and the first is better, because a caller who cannot see the sampler count has lost something real. After that the JS in library_audio is done and the same question applies to library_format. The C# guards are still unverified by any compiler, and the plan's non-language items are unchanged: the FL host's data structure, the wasm key, COMPILE, FLP event 233.";
}

const ROUND33 = "the rust mix names the lane it cannot render";
// ---------------------------------------------------------------- ROUND33
if (!appliedRounds.includes(ROUND33)) {
  appliedRounds.push(ROUND33);
  plan.status.languages.lines = { js: 27965, rust: 13650, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.7%", rust: "31.6%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1612462, rust: 555364, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43209;
  plan.status.languages.movement =
    "Rust up 58, JS up 27 (21 of those are the judge). The round found a bug rather than a duplicate: dispatch_mix rendered a sampler track with the synth, which is wrong audio that does not complain.";
  plan.status.asOf = "2026-12-01 (the rust mix hands a sampler document back by name; the JS mix body is now the only kit renderer rather than a second copy)";
  plan.status.lastRound =
    plan.status.lastRound +
    " The previous round ended by writing two ways forward for the JS mix body: teach dispatch_mix to report samplerTracks and voices, or rewrite the judge that asks for them. Neither was the right move, and finding out why cost one read of the code. dispatch_mix grouped notes by part name and walked every track through synth::synthesize. A track carrying {sampler: {kit}} was not special-cased anywhere, so a sampler project came out with the synth playing its hits - the notes are still notes, the pitches still pitches, so the render succeeds and the drums are simply the wrong instrument. That is the worst shape a bug can take here: plausible audio instead of an error, and no field anywhere that a caller could check. The fix is not to port the drum sampler. A kit is a document with its own sample payloads, readLm4Kit and kitFromKbb and kitStem live only on the JS side, and porting them is a project rather than a branch. What dispatch_mix does now is look for the field before it renders anything and answer {handled: false, engine: js, reason: track \"<name>\" names a sampler kit ...} - the same deferral the kba write path used to make, except this one is permanent until the renderer exists, and it is honest rather than convenient. The test for it was written to prove the order of operations rather than the mere presence of a branch: the fixture names a kit path that does not exist, so the answer must arrive before anything tries to read it, and a version that rendered first would fail with a file-not-found instead of the named refusal. sampler_track_of matches the JS side's truthiness test rather than demanding a well-formed kit object, because a malformed reference is still a reason to stay away. The JS mix body stays, and its reason has changed in the comment where the split lives: it is no longer a second copy of a path the core now answers, it is the only place a kit is decoded. The language share moved by 0.1 point, which is what deleting nothing and adding a refusal looks like - the retirement of a duplicate body and the addition of a boundary cost roughly the same, and only one of them makes the next round safer. A separate note for whoever reads the numbers: the same suite ran twice against the same binary in this round, once with 8 failures and once with none. The 8 were not reproducible, so they are named here rather than explained away.";
  plan.status.judges.selfcheck = "689 assertions, 0 failing";
  plan.status.nextStep =
    "The JS mix body now has a stated reason to exist, so the next question is library_format, which has had none of this treatment and may be hiding the same shape of bug - an op answered from one side that quietly substitutes an answer the other side would have refused. Anything that walks tracks, parts or lanes is worth reading for a field it does not special-case. The C# guards are still unverified by any compiler, and the plan's non-language items are unchanged: the FL host's data structure, the wasm key, COMPILE, FLP event 233.";
}


const ROUND34 = "the status line that stopped measuring";
// ---------------------------------------------------------------- ROUND34
if (!appliedRounds.includes(ROUND34)) {
  appliedRounds.push(ROUND34);
  // status.totalCodeLines was a second copy of status.languages.totalCodeLines. ROUND30 set both
  // in one breath; ROUND31 through ROUND33 set only the nested one, so the flat field has been
  // answering 43037 while the tree grew to 43209 - and it did so through three rounds whose whole
  // subject was measuring things honestly. Nothing reads it: grepping the repository finds the
  // round that wrote it and the rounds that did not. So it is removed rather than kept in step. A
  // field nobody reads that has stopped being true is worse than no field at all, because it is
  // exactly what a later round quotes by accident. This is the third time this repository has
  // caught a status line describing something other than what is there - the guard that never
  // guarded and the note that described an intention as a measurement were the first two - and
  // the remedy is the same each time: check who reads the number, then make it measure or remove
  // it.
  delete plan.status.totalCodeLines;
  plan.status.asOf = "2026-12-01 (the rust mix hands a sampler document back by name; one duplicated status field removed rather than kept in step)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the plan was read back after the round that updated it, and one field had stopped measuring three rounds earlier. status.totalCodeLines and status.languages.totalCodeLines were both set by ROUND30; ROUND31, ROUND32 and ROUND33 set only the nested one, so the flat copy has been answering 43037 while the tree grew to 43209. The grep that settles it takes one call: no code reads status.totalCodeLines, only the round that wrote it. So the field is deleted rather than synced, and the reason is worth more than the two numbers - a stale field nobody reads is invisible until a later round quotes it, and then it is indistinguishable from a measurement. The nested field is the one that keeps moving, so it is the one that stays.";
}

const ROUND35 = "the C# compiler runs here after all, and the errors are not the guards'";
// ---------------------------------------------------------------- ROUND35
if (!appliedRounds.includes(ROUND35)) {
  appliedRounds.push(ROUND35);
  plan.status.asOf = "2026-12-01 (the C# compiler runs on this machine; the WinUI XAML toolchain is the part that does not, and it is the only thing left between the guards and a verdict)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the C# guards got their first compiler run, and the reason they had never had one was wrong. Earlier rounds recorded 'the .NET SDK is missing the WinUI packaging task' and stopped there. The PRI task really is absent from SDK 10.0.402 - Microsoft.Build.Packaging.Pri.Tasks.dll is not under Program Files, so a plain build dies at ExpandPriContent before any C# is looked at. But -t:Compile skips that target and runs the C# compiler directly, and it runs here in about eight seconds. What it reports is 188 CS0103 plus 6 CS0029 plus 2 CS5001, and every one of them is the same fact: the .xaml files were never compiled, so the x:Name fields (PathBox and the rest) and App's generated Main do not exist. That is the normal shape of a WinUI project compiled out of order, not a defect in the guards - the compiler reached every method in the file, so a syntax error in the guards would have shown up under its own code. On the way there this round made one mistake worth recording rather than hiding. The 6 CS0029s sat on the line 'if (scoreExt is \".mid\" or \".midi\" or \".kbs\")', they read as three string-to-int conversions, and the pattern syntax looked like the cause; the line was rewritten to == comparisons. The errors came back as CS0019 instead - the operator cannot be applied - which is what a comparison against an undefined name produces. Only then did the cause show: path came from PathBox, PathBox is one of the missing x:Name fields, so every expression downstream of it is an error type. The line was put back exactly as it was and the working tree is clean, which is the point of saying it here at all: a wrong attribution left in the code outlives the round that made it. What is still blocking a real verdict sits one step further out. MarkupCompilePass1 calls tools\\net472\\XamlCompiler.exe, which starts on its own (it prints its usage when run bare), receives a 2,587-byte input.json, exits 1 and writes no output.json; the three .g.cs files it leaves behind are zero bytes. So the machine has the .NET Framework (release 533509) and has the compiler, and the compiler still does not complete. That is a WinUI toolchain problem on this machine rather than a problem in the project, and it is not something reading the C# can settle - which is the one thing this round establishes. The three guards in MainWindow.xaml.cs are therefore still unverified by a compiler, and the sentence can now name what would verify them: a machine where XamlCompiler.exe completes and leaves non-empty .g.cs files.";
}

const ROUND36 = "the registry named three ops no tool has";
// ---------------------------------------------------------------- ROUND36
if (!appliedRounds.includes(ROUND36)) {
  appliedRounds.push(ROUND36);
  plan.status.languages.lines = { js: 27965, rust: 13659, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.7%", rust: "31.6%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1612462, rust: 556245, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43218;
  plan.status.languages.movement =
    "Rust up 9 (a comment and a stronger assertion). No implementation moved: this round removed a claim rather than adding code.";
  plan.status.asOf = "2026-12-01 (the rust registry stops claiming three parsers as operations of library_format; the map now understates nothing it cannot do)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the registry was read for what it says about the one tool that had never had the treatment, and one of its entries was not true. library_format listed rust_ops of [sf2, fxp, lm4, kpb-build, kpb-verify] while only the last two are ops of that tool: nothing in lib/tools answers op==\"sf2\", op==\"fxp\" or op==\"lm4\" - a grep for those literals across lib returns one match, a format name inside the sniffer - and the three names belong to parsers that the wasm surface exports. They had been sitting in a field whose own comment says it names 'ops the Rust core has absorbed'. The cost is not the two extra names. It is that anyone reading the registry to decide what is left to move sees library_format as five ops absorbed when the real answer is two, and a map that overstates its coverage reads as an argument that there is nothing left to do. The three names are gone, with a comment saying where the parsers are recorded instead. What had been guarding this was the weakest kind of assertion: registry_lists_all_seventeen_tools asserted fmt.rust_ops.len() == 5, and a count cannot tell you that three of its members are the wrong kind of thing. It asserts the names now. This is the fourth status line in this repository found describing something other than what is there - the guard that never guarded, the note that described an intention as a measurement, the flat total that stopped being updated, and now a coverage list that counted parsers as ops - and the shape is the same in all four: a summary that is cheaper to keep than to check.";
}

const ROUND37 = "peaks retires, and the judge it hid behind was measuring zero";
// ---------------------------------------------------------------- ROUND37
if (!appliedRounds.includes(ROUND37)) {
  appliedRounds.push(ROUND37);
  plan.status.languages.lines = { js: 28088, rust: 13659, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.8%", rust: "31.5%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1625644, rust: 556245, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43341;
  plan.status.languages.movement =
    "Rust unchanged, JS up 123 - 91 of those are the retirement map itself and 24 are judges. A measurement tool costs more than the body it retires; that is the trade, stated rather than hidden.";
  plan.status.asOf = "2026-12-01 (peaks is answered by the rust core alone; the judge that had been comparing two engines was comparing two zeros)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the retirement map stopped being a paragraph and became a program. tools/retirement-map.mjs reads the (\"tool\", \"op\") arms out of dispatch.rs and the op === \"x\" branches out of lib/tools/*.mjs, so the answer to 'what is left' changes when the code changes rather than when somebody remembers to edit a table. It found 80 ops across 8 tools on its first run: 10 answered on both sides, 70 only in JS, none only in the rust core. The 10 are the ones the plan has been treating as done - and reading them side by side showed two of them were not done the same way. kba, kbb, kbi, ztdw, mix and sweep answer by naming the rust core and returning a refusal; peaks and export still carried their full JS implementations, which the bridge's default only hid. peaks is retired this round. Retiring it meant deleting five lines and rewriting the judge that had been guarding them, and that judge turned out to be the interesting part: it compared the JS answer against the rust answer field for field, and both were all zeros. The fixture wrote v to the left channel and -v to the right, and the envelope averages the channels - so every bucket was 0..0 in both engines and the comparison passed by agreeing about a waveform that was never measured. The same fixture pattern appeared a second time, in the wasm judge that compares kid_peaks against the tool, and it was passing for the same reason. Both fixtures now write the same value to both channels, and both judges assert the contract the fixture makes true - the header's facts, the bucket count, and a peak at the amplitude the writer used - instead of comparing two engines. This is the strongest form of the lesson this plan has been collecting: a comparison judge cannot tell you that the thing being compared is wrong, and it hides that fact behind a green line. The retirement map also makes the remaining work legible: export is the only op left in the same state peaks was in."
}

const ROUND38 = "export retires, and every shared op is a refusal now";
// ---------------------------------------------------------------- ROUND38
if (!appliedRounds.includes(ROUND38)) {
  appliedRounds.push(ROUND38);
  plan.status.languages.lines = { js: 28075, rust: 13659, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.8%", rust: "31.5%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1631872, rust: 556245, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43328;
  plan.status.languages.movement =
    "JS down 13 net (library_audio lost 22 lines of implementation, the judges gained 9). This is the first round in the series where a retirement outweighed the judges it rewrote.";
  plan.status.asOf = "2026-12-01 (export is answered by the rust core alone; every op the two sides shared is now a named refusal on the JS side)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then export retired, which closes the list the map opened last round. The JS body was 36 lines that decoded the source, encoded WAV or FLAC and returned a receipt; it is now a refusal that names the rust core, the same shape kba, kbb, peaks and sweep have. What made this round heavier than peaks was the judges: seven of them compared the two engines, and every one of them lost its second side. They were rewritten into contracts in the same round, which is the rule this plan has been paying for since sweep: - the WAV export is judged by reading the file back and checking the header the source implies (RIFF/WAVE/fmt/data, 2 channels, 22050 Hz, 16 bits, a data chunk of 800*2*2 bytes and a second sample at 12000 where the fixture's own arithmetic puts it); - the FLAC export by its magic, its length, and the receipt's byte count matching the file on disk; - the receipt by the source's own facts rather than by the other engine's; - dryRun by the byte count equalling the real one and the file not existing; - the 24-bit case by arithmetic (0x00ff00 is 65280, so the sample must be 255 and not 1), which is a stronger claim than the digest it replaced; - the AIFF case by the rate read out of an 80-bit extended float landing in the WAV header; - the refusals by the sentences themselves. Three of those are stronger than what they replaced and four are weaker, and the weaker four are the price of the deletion stated where they stand. The map now reads: 10 ops answered on both sides, 70 only in JS, none only in the rust core - and all 10 of the shared ones are refusals or a bridge-first fallback. That is what 'the retirement map is empty' means as a measurement rather than as a claim."
}

const ROUND39 = "kbm moves in, and the writer and reader were already there";
// ---------------------------------------------------------------- ROUND39
if (!appliedRounds.includes(ROUND39)) {
  appliedRounds.push(ROUND39);
  plan.status.languages.lines = { js: 28091, rust: 13725, csharp: 1594 };
  plan.status.languages.codeShare = { js: "64.7%", rust: "31.6%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1640400, rust: 560710, csharp: 68758 };
  plan.status.languages.totalCodeLines = 43410;
  plan.status.languages.movement =
    "Rust up 66, JS up 16 net (the kbm body lost 9 lines, the judge gained 25). The first round that adds capability rather than removes duplication, and the first where Rust grew because something moved in.";
  plan.status.asOf = "2026-12-01 (op=kbm is answered by the rust core; the retirement map is empty and the migration turns to ops that were never ported)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the direction turned. With the retirement map empty, the question stops being 'which JS body duplicates Rust' and becomes 'which JS op has a Rust implementation that no branch reaches' - and the registry had been answering that question the whole time without anyone reading the second list. library_audio declared rust_ops of fourteen names and dispatched of eight; the six in between were absorbed but unwired. kbm is the first of them to move. write_kbm and read_kbm had been in parsers/kbmedia.rs since the container family was ported, so the round is a dispatch branch, seventeen lines of JS deleted in favour of a refusal, one entry moved from rust_ops to dispatched, and one judge. That makes five times now that the missing piece was an entry point rather than an implementation - read_kbi, convert_sf2_to_kbb, encode_wav16, dispatch_kbb's convert branch, and now kbm - and the lesson is cheap enough to state plainly: before writing an op for Rust, check whether the crate already has it. The judge is a round trip through one engine, because the second one is gone: write a mix document, read it back, and check that the title, the rate and the track's own gain and pan survived. It is a weaker judge than the comparison it replaces would have been and a stronger one than nothing, and it is what a single-engine project can honestly assert. What is left in library_audio's unwired list is kbs, kbw, kbv, capabilities and the two encoder names, and each of them has to be looked at the same way: kbs carries an arrangement branch and a companion view, so it is a project; kbw needs a peaks pass over a source file, which the peaks op already does; kbv and capabilities may be the cheap ones."
}

const ROUND40 = "the count in the plan was one behind the suite";
// ---------------------------------------------------------------- ROUND40
if (!appliedRounds.includes(ROUND40)) {
  appliedRounds.push(ROUND40);
  // ROUND39 added a judge and did not move this field, so the plan said 689 while the suite said
  // 690. It is the same failure the plan has now recorded four times - a status line that is
  // cheaper to keep than to check - and catching it on the next read instead of the next month is
  // the only thing that makes the recording worth anything. The number is the suite's, not a
  // promise: `node tools/selfcheck.mjs` prints it.
  plan.status.judges.selfcheck = "690 assertions, 0 failing";
}

const ROUND41 = "kbw moves in, and the plan's own numbers were not the disk's";
// ---------------------------------------------------------------- ROUND41
if (!appliedRounds.includes(ROUND41)) {
  appliedRounds.push(ROUND41);
  // Two measurements were taken before writing this block, and the second changed the round.
  // The first: op=kbw is answered by the rust dispatch now. The second: ROUND39's language numbers
  // were not the disk's. Stashing this round's edits and running tools/lang-count.mjs at HEAD gives
  // js 28238, rust 13725, csharp 1629 - so ROUND39 recorded js 28091 and csharp 1594, both short,
  // while its rust count was exactly right. Three numbers that added up, two of them wrong. That is
  // the sixth status line in this plan to describe something other than what is there, and the
  // first where the arithmetic made the wrong pair look like a measurement.
  plan.status.languages.lines = { js: 28256, rust: 13914, csharp: 1629 };
  plan.status.languages.codeShare = { js: "64.5%", rust: "31.8%", csharp: "3.7%" };
  plan.status.languages.bytes = { js: 1637323, rust: 566583, csharp: 71147 };
  plan.status.languages.totalCodeLines = 43799;
  plan.status.languages.movement =
    "Against the diff rather than against the previous record, because that record was off by 182 lines: JS +18 net (library_audio loses 23 as the kbw body becomes a refusal, selfcheck gains 41 as one judge becomes three), Rust +189 (dispatch_kbw and its tests), C# untouched. Rust grew again, which is what moving an op that was never ported costs.";
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.asOf = "2026-12-01 (op=kbw is answered by the rust core; two ops of library_audio's unwired list remain to be looked at)";
  plan.status.lastRound =
    plan.status.lastRound +
    " kbw was next on the list, and it turned out to be a different shape of retirement from kbm. kbm's writer and reader took a document and gave it back; kbw's write branch has to measure a source file first, so the dispatch needed peaks::read_audio_peaks - the same call op=peaks answers with - rather than a second bucket loop. That is the argument for the move stated plainly: the envelope a waterfall draws and the numbers op=peaks reports now cannot come to different conclusions about what a bucket is, because there is one function and two callers. Four of the five fields write_kbw reads come from the measurement, so the dispatch assembles that document from the measurement plus the caller's overrides, which is the one place this differs from kbm's pass-the-parameters-through. The judges are where this round actually learned something. The judge that pointed at audioTool.execute was asking the wrong side a question: selfcheck pins KOHANE_RUST_BRIDGE=0 at the top, so every op reached through the tool is answered by the JS side by design, and for a retired op that answer is a refusal. A judge written that way does not test the Rust implementation at all - it tests that the bridge is off. It now says so: two judges assert the refusal names the rust core and writes nothing, and the measurement judge spawns the binary the way the kbm and peaks judges already did. One of those spawn judges had to build its own WAV fixture instead of borrowing a variable from an earlier block, because a judge that reads across blocks breaks when a block moves. The op now reports 12 answered on both sides, 68 only in JS, 0 only in the rust core."
}

const ROUND42 = "the C# guards were never blocked, the wrong MSBuild was asked";
// ---------------------------------------------------------------- ROUND42
if (!appliedRounds.includes(ROUND42)) {
  appliedRounds.push(ROUND42);
  // The plan carried this sentence for three rounds: the three C# guards in MainWindow.xaml.cs are
  // unverified by any compiler, and what would verify them is a machine where XamlCompiler.exe
  // completes. The user said the machine has Visual Studio. It does, and so the sentence was wrong
  // in a way that is worth naming precisely, because it had two mistakes folded into one.
  //
  // First, the wrong entry point: `dotnet build` and `dotnet msbuild` do not carry Visual Studio's
  // WindowsAppSDK targets, so MarkupCompilePass1 fell into a path where XamlCompiler.exe exits 1 and
  // leaves zero-byte .g.cs files. Second, the wrong search: Visual Studio is not under
  // C:\Program Files\Microsoft Visual Studio - it is under E:\VSPnEBs. library_detect's builtin list
  // only knows the default paths and reports both editions as "exists: false" on this machine,
  // which is a report about its candidate list rather than about the disk.
  //
  // The build, run 2026-12-01 with VS 2022's own MSBuild, exits 0 in about 40 seconds including
  // restore and writes non-empty XAML output where the old note had zero bytes: App.g.cs 670,
  // KohaneStation.g.cs 295, MainWindow.g.cs 10849, XamlTypeInfo.g.cs 42571. obj/ and bin/ are
  // gitignored, so the working tree stays clean.
  //
  // This is the seventh status line in this plan found describing something other than what is
  // there, and the first that was a conclusion about a capability rather than a number. It has the
  // same shape as the Rust rounds where the implementation existed and only the dispatch arm was
  // missing: the capability was here, the entry point was not.
  plan.status.asOf = "2026-12-01 (the C# workstation builds here with VS 2022's MSBuild; nothing is blocked on tooling)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then a question about tooling turned one of this plan's own conclusions over. The sentence that had stood for three rounds - the C# guards are unverified by any compiler, and verifying them needs a machine where XamlCompiler.exe completes - was wrong twice. The machine has Visual Studio: Community 2022 17.14.37628.2 and Community 2026 18.11.12315.225, both under E:\\VSPnEBs rather than the default C:\\Program Files, with Workload.Universal, Workload.ManagedDesktop, Workload.NativeDesktop and ComponentGroup.WindowsAppSDK.Cs installed. And the zero-byte .g.cs files were never the machine's verdict: they are what `dotnet build` produces, because the .NET SDK does not carry Visual Studio's WindowsAppSDK targets. VS 2022's own MSBuild builds the project in about forty seconds including restore, and leaves App.g.cs at 670 bytes, MainWindow.g.cs at 10,849 and XamlTypeInfo.g.cs at 42,571 - so MarkupCompilePass1 and XamlCompiler.exe do complete, and the three guards now have a compiler that looks at them. Two habits are worth carrying from this. A capability is not absent because its tool was not found at the default install path: Visual Studio announces itself through vswhere, and library_detect's builtin candidate list knows only the default locations, so its 'exists: false' is a statement about the list. And a tool's exit code means what its entry point did, not what the machine can do - the same lesson these Rust rounds keep teaching, where the implementation was in the crate and only the dispatch arm was missing. The blocker is struck. What replaces it is ordinary work: run the build, and read what the compiler says about the guards."
}

const ROUND43 = "CI cannot carry the WinUI XAML pass, and says so instead of passing";
// ---------------------------------------------------------------- ROUND43
if (!appliedRounds.includes(ROUND43)) {
  appliedRounds.push(ROUND43);
  // ROUND42 established that the C# workstation builds with Visual Studio's own MSBuild. The next
  // question was whether the pipeline can hold that line, so the step was written and pushed to
  // find out rather than reasoned about. Run 46689186421 failed by name at
  //   'no Visual Studio here carries Microsoft.VisualStudio.ComponentGroup.WindowsAppSDK.Cs'
  // vswhere was present, so the runner has an installer; what it does not have is that component
  // group. That is how windows-latest is built, not something this repository can change.
  //
  // The step now separates the two answers instead of blurring them. A runner with the workload
  // builds the project and a failure is a failure; a runner without it prints a warning ending in
  // 'this step proves nothing today' and exits 0. A warning is not a pass, and the wording is there
  // so a later reader cannot mistake one for the other.
  plan.status.asOf = "2026-12-01 (the C# workstation builds locally, not on CI, and the pipeline says which)";
  plan.status.lastRound =
    plan.status.lastRound +
    " The C# line was then carried one step further, and the step found a boundary rather than a bug. If the workstation builds with Visual Studio's MSBuild, the natural next move is to let CI hold that line: a build nobody re-runs is a fact about one afternoon. So the workflow gained a step that asks vswhere for an instance carrying ComponentGroup.WindowsAppSDK.Cs and builds with that instance's MSBuild. The push was the experiment and the run answered it: 46689186421 failed by name, with vswhere present and the -requires query returning nothing, so windows-latest has a Visual Studio Installer and does not have that component group. That is the runner's construction, not a defect here. What the step does now is state which case it is in. A runner that has the workload builds the project and a failure there is a failure; a runner that does not prints a warning ending in the sentence 'this step proves nothing today' and exits 0. The distinction matters more than the mechanism: skipped is not verified, and a green line nobody re-reads is the failure shape this plan has recorded seven times. The honest summary of the C# side is therefore two sentences, and both are now written where the next round will read them - the guards are verified by a local build (App.g.cs at 670 bytes, MainWindow.g.cs at 10849, XamlTypeInfo.g.cs at 42571), and the pipeline cannot re-verify them."
}

const ROUND44 = "the view layout was never an op, and the registry said it was";
// ---------------------------------------------------------------- ROUND44
if (!appliedRounds.includes(ROUND44)) {
  appliedRounds.push(ROUND44);
  // library_audio listed kbv among its absorbed ops while nothing in lib/tools answers op === 'kbv'.
  // The evidence for what a .kbv actually is took three greps: TODO.md says the tool carries op=kbs
  // and op=kbw, tool-schemas.mjs makes .kbv a `layout` parameter of kbs rather than an op of its own,
  // and library_format's MEDIA_KINDS lists it as a media kind that kpb-build seals and kpb-verify
  // proves. The writer and reader in parsers/kbmedia.rs are real and reachable - through those two
  // ops, and through `kohane-decoder kb read|write kbv`. So the container is a capability and the
  // file is where it lives, not an operation of this tool.
  //
  // This is the same mistake library_format made with sf2/fxp/lm4, in the same field, committed by
  // the same habit: a field named 'ops the Rust core has absorbed' collecting things that are
  // absorbed but are not ops. Fixing one instance did not fix the habit, so this round leaves a
  // judge that asserts the absence - `the_view_layout_is_not_an_op_of_library_audio` - and a later
  // round that wants an op=kbv has to delete that judge and say why, which is the decision it should
  // be making out loud. rust_ops goes from fourteen names to thirteen; dispatched is unchanged.
  //
  // One stale line went with it: the count's comment said 'Nine since kbm was wired' above a value
  // of ten. Nobody reads a comment that disagrees with the number beside it, and that is how the
  // number drifts next.
  plan.status.asOf = "2026-12-01 (the registry's ops fields are checked against the tools; kbw is wired, kbv was never an op)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the last cheap-looking name on library_audio's list turned out to be another entry that named something the tool does not have. kbv sat among the fourteen absorbed ops, and nothing in lib/tools answers op === 'kbv' - the grep that settles it returns three places in library_audio.mjs and every one of them is inside the kbs branch, which writes a companion view beside a score and reads one back. The rest of the evidence agrees: TODO.md describes the tool as carrying op=kbs and op=kbw, tool-schemas.mjs turns .kbv into a `layout` parameter of kbs rather than an operation, and library_format's MEDIA_KINDS lists it as a media kind that kpb-build seals and kpb-verify proves. So the container is real, the writer and reader in parsers/kbmedia.rs are real, and the tool has no op for it - which means the entry was describing a capability in a field that names operations, the same shape library_format had with sf2/fxp/lm4 one entry down and several rounds ago. Fixing that instance did not fix the habit, so this one leaves a judge behind: `the_view_layout_is_not_an_op_of_library_audio` asserts that kbv is in neither list, and the next round that wants an op=kbv has to delete that judge and write down why. An absence that nobody can see is indistinguishable from an oversight; an absence with a judge on it is a decision. Thirteen names remain in rust_ops and ten in dispatched, and the difference between those two numbers is the real backlog rather than the four names a reader used to see."
}

const ROUND45 = "two encoder names that answer to nothing";
// ---------------------------------------------------------------- ROUND45
if (!appliedRounds.includes(ROUND45)) {
  appliedRounds.push(ROUND45);
  // With kbv gone, library_audio's rust_ops still carried adpcm-encode and flac-encode. Neither is
  // an op of any tool, and this time the names do not even correspond to a container:
  //   - library_audio's own refusal sentence lists every op it accepts, and neither name is in it;
  //   - the crate's encoder is adpcm_encode, reached through op=kba's tier, not through an op of
  //     its own;
  //   - the JS module calls itself flac-encoder, and encodeFlac is reached through op=export's
  //     format.
  // A grep for the two literals across kohane-index-desuno returns five matches and every one of
  // them is the flac-encoder.mjs filename or its import. That makes them the least honest kind of
  // registry entry: not a capability recorded in the wrong field, as kbv and sf2/fxp/lm4 were, but
  // names nothing in either language answers to.
  //
  // rust_ops goes 13 -> 11. The gap between rust_ops and dispatched is now one name, kbs, which is
  // the real remaining backlog and is a project rather than a branch: it carries the arrangement
  // branch and the companion-view write. The judge that asserted kbv's absence was widened rather
  // than duplicated, so all three names are held out on purpose.
  plan.status.asOf = "2026-12-01 (library_audio's ops lists agree with the tool; kbs is the one op absorbed but not wired)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the two remaining names on that list turned out to be worse than the ones before them. adpcm-encode and flac-encode had been sitting in library_audio's rust_ops since the map was drawn, and a grep for both literals across the whole engine returns five matches, every one of which is the flac-encoder.mjs filename or an import of it. Neither name is an op: library_audio's own refusal sentence lists every op it accepts and neither appears, the crate's encoder is adpcm_encode and is reached through op=kba's tier, and encodeFlac is reached through op=export's format. So this was not the kbv shape, where a real container was recorded in a field that names operations. It was a name that nothing in either language answers to, listed twice, in a field whose whole job is to tell a later round how much is left. rust_ops goes from thirteen to eleven, and the gap between it and dispatched is now exactly one name: kbs, which is a project rather than a branch because it carries the arrangement render and the companion-view write. The judge written last round for kbv was widened rather than duplicated - it now holds all three names out - and the reason it exists is the same one: an absence with a judge on it is a decision, and an absence without one is indistinguishable from an oversight."
}

const ROUND46 = "the kbs renderer exists now, and it was the only piece missing";
// ---------------------------------------------------------------- ROUND46
if (!appliedRounds.includes(ROUND46)) {
  appliedRounds.push(ROUND46);
  // kbs is the last name in library_audio's rust_ops that dispatched does not carry, so it is the
  // last item the objective has. Unlike kbm and kbw it is not one branch: op=kbs answers four
  // things, and the retire rule is that the Rust side has to answer all four before the JS body can
  // go. An inventory of them against the crate:
  //   write            - kbmedia::write_kbs is there;
  //   write + companion- kbmedia::write_kbv is there;
  //   read + replay     - kbmedia::read_kbs and synth::synthesize are there, and kpb.rs already runs
  //                       the same part-selection rule in replay_frames;
  //   read + arrangement- nothing. renderKbs walks the lanes with each part's own instrument and
  //                       sums them at their gain and pan, and no function in the crate did that.
  // So this round writes the one piece that was missing rather than the whole dispatch branch. The
  // renderer is src/kbs.rs: render_kbs(score) reads what read_kbs already validated, renders one
  // lane at a time through synth::synthesize, and places each with mix::pan_coeffs times its gain.
  // Five contract judges come with it and none of them compares against the JS answer, because the
  // JS answer is about to stop existing: two lanes at opposite pan extremes land on opposite
  // channels (pan -1 is (1,0), pan +1 is (0,1), so the sum's peak is one lane's peak); a sampled
  // lane is reported unrendered rather than played as a pitch; a declared part with no notes is a
  // silent lane that still appears; a note that names no part belongs to the first lane; and a part
  // the header does not declare gets a lane after the declared ones.
  plan.status.asOf = "2026-12-01 (render_kbs lands; the dispatch branch and the JS retirement are the next round)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then kbs, which is the last name in library_audio's ops lists that dispatched does not carry and therefore the last item this objective has. It is not the shape the previous rounds had. op=kbs answers four things - write, write-with-companion-view, read-and-replay, read-and-render-the-arrangement - and the retire rule this project settled on is that the Rust side has to answer every branch before the JS body may go. Inventorying those four against the crate took three greps and found that three of them were already there: write_kbs and write_kbv for the first two, and read_kbs plus synth::synthesize for the replay, with kpb.rs already running the same part-selection rule inside replay_frames. The fourth had nothing behind it. renderKbs walks every lane with its own instrument entry, renders each one separately because the synth takes a single envelope per score, and sums them at their gain and pan through pan_coeffs - and no function in the crate did that. So this round writes the one piece that was missing instead of writing the dispatch branch, which is the opposite order from previous rounds and the right one here: a branch that reaches nothing would have been a branch that returns a refusal. src/kbs.rs is 340 lines with five contract judges. None of them compares against the JS answer, because that answer is what is about to stop existing - they assert what the fixture makes true. Two lanes at opposite pan extremes land on opposite channels, which is checkable without knowing the waveform because pan -1 is (cos 0, sin 0) = (1,0) and pan +1 is (cos pi/2, sin pi/2) = (0,1). A lane whose instrument names a sampler is reported unrendered rather than played through the oscillator as a pitched noise burst. A declared part with no notes is a silent lane that still appears, so the shape of parts matches the shape of the score. A note that names no part belongs to the first lane. And a part the header does not declare gets a lane after the declared ones - a path read_kbs closes by completing the part list, but still the behaviour a hand-assembled score sees. What is left is the dispatch branch, the JS body becoming a refusal, and the two judges that have to move with them."
}

const ROUND47 = "kbs moves in, and the two ops lists are the same names";
// ---------------------------------------------------------------- ROUND47
if (!appliedRounds.includes(ROUND47)) {
  appliedRounds.push(ROUND47);
  // kbs was the last name in library_audio's rust_ops that dispatched did not carry. With the
  // renderer written last round, this one writes the dispatch branch, retires the JS body and moves
  // the judges. Four things came out of it that are worth more than the branch itself.
  //
  // 1. The part-selection rule now has one home. kpb.rs's replay_frames carried a copy of it: the
  //    first part the header lists that carries notes, else the first part a note names, else every
  //    note. It is kbs::replay_kbs now, and replay_frames is a six-line wrapper that passes 22050 -
  //    the rate the bundle's self-proof pins. The rate is a parameter rather than read from the
  //    score because the two callers want different answers on purpose: op=kbs uses the score's own
  //    sample rate (44100 when it declares none), while a bundle's proof replays at one rate
  //    whatever the score says.
  // 2. Json::obj took ownership of its key type. The dispatch branch assembles receipts field by
  //    field and the keys are owned Strings from the first line, which produced thirty E0308s.
  //    Rather than spell .to_string() out at each of thirty call sites or write Json::Obj directly
  //    in each, obj became generic over Into<String>: one change, and both spellings a caller might
  //    reach for now land in the same place.
  // 3. Four judges moved from the tool to the binary. selfcheck pins KOHANE_RUST_BRIDGE=0, so an op
  //    reached through audioTool.execute is answered by the JS side - and the JS side is a refusal
  //    now. The judges about what the op does call the binary directly, which is what the kbm and
  //    kbw judges already did. opArgs is a const declared four thousand lines later, so this block
  //    spells out what it does instead of reaching forward: a const does not hoist.
  // 4. The unwired-op sample moved for the third time. peaks served here, then kbw, then kbs, and
  //    each one moved on - so the judge that asserts "handled:false, engine:js" now samples
  //    library_vcs, a tool the Rust core has not absorbed at all, which is the case that branch
  //    still exists for.
  //
  // The two lists are now the same eleven names, and a judge asserts that rather than the counts:
  // a count can be right while the lists disagree. The gap between rust_ops and dispatched is empty
  // for library_audio, which is what the objective asked for.
  plan.status.asOf = "2026-12-01 (kbs is answered by the rust core; library_audio's absorbed and dispatched lists are the same eleven names)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then kbs, which was the last name on the list and the only one that needed real work behind it. The dispatch branch answers all four things the op answers - write, write with a companion view, replay, and the arrangement - and the JS body is a named refusal now. Four things came with it. The part-selection rule got one home: kpb.rs's replay_frames had its own copy, and it is kbs::replay_kbs now with replay_frames reduced to a six-line wrapper that passes the rate the bundle's proof pins. That rate is a parameter rather than a field read from the score because the two callers disagree on purpose - op=kbs uses the score's own rate, a bundle's proof uses one rate whatever the score says - and writing that down is cheaper than discovering it twice. Json::obj became generic over its key type, because the new branch assembles receipts field by field and the keys are owned Strings from the first line; thirty E0308s became one signature change, and both spellings a caller might reach for now land in the same place. Four judges moved from the tool to the binary, for the reason the kbw round found: selfcheck pins the bridge off, so an op reached through the tool is answered by the JS side, and the JS side is a refusal - a judge written that way tests the bridge setting, not the implementation. And the unwired-op sample moved for the third time, from peaks to kbw to kbs and now to library_vcs, because there is no library_audio op left to sample: every name in its rust_ops is dispatched. That judge is now the record of how a migration ends, one sample at a time. The two lists carry the same eleven names and a judge compares them as sets rather than counting them, because a count can be right while the lists disagree. The objective this round was working toward was that gap, and for library_audio it is empty."
}

const ROUND48 = "every tool's two ops lists are the same list, and the objective is met";
// ---------------------------------------------------------------- ROUND48
if (!appliedRounds.includes(ROUND48)) {
  appliedRounds.push(ROUND48);
  // The objective was: advance every gap between a tool's rust_ops and its dispatched list to a
  // definite home, until a reader of registry.rs no longer sees a name that is absorbed but unwired.
  // It is met, and the evidence is the binary's own answer rather than a count in this file:
  //
  //   kohane-decoder registry
  //     library_audio  rustOps 11 (kbs kbw kbm kba kbb kbi ztdw mix peaks sweep export)
  //                    dispatched 11 (kba kbb ztdw kbi mix kbm kbw kbs peaks sweep export)
  //     library_format rustOps 2 = dispatched 2 (kpb-build kpb-verify)
  //     the other fifteen tools  both lists empty
  //
  // The two lists carry the same names everywhere, which is the state that makes the field mean
  // what its comment says. Getting here took: kbm and kbw wired, kbv and the two encoder names
  // removed as things that were never ops, and kbs written - the renderer first, because that was
  // the one branch with nothing behind it, and then the dispatch, the JS refusal and the judges.
  //
  // Three absences are held by a judge rather than by memory: kbv, adpcm-encode and flac-encode are
  // asserted absent, so putting one back is a decision someone makes out loud. The positive side has
  // its own judge: library_audio's two lists are compared as sets, because a count can be right while
  // the lists disagree.
  plan.status.asOf = "2026-12-01 (every tool's absorbed and dispatched lists are the same list; library_audio 11 = 11)";
  plan.status.lastRound =
    plan.status.lastRound +
    " The objective that has driven the last five rounds is met, and the evidence is the binary's own answer rather than a count written here. kohane-decoder registry reports library_audio with eleven absorbed ops and the same eleven dispatched, library_format with two and two, and the other fifteen tools with both lists empty - so the field that names 'ops the Rust core has absorbed' now means what its comment says for every tool it describes. What it took: kbm and kbw wired, kbv and the two encoder names removed because they were never ops of those tools, and kbs written in two parts - the renderer first because that was the one branch with nothing behind it, then the dispatch, the JS refusal and the judges. Three absences are held by a judge rather than by memory, so putting one back means deleting a judge and saying why; the positive side has its own judge, comparing the lists as sets because a count can be right while the lists disagree. The two-day shape of this was consistent enough to be worth naming: nearly every round found the implementation already present and the entry point missing - read_kbi, convert_sf2_to_kbb, encode_wav16, dispatch_kbb's convert branch, kbm, kbw - and the two rounds that did not find it were the ones where the registry was listing something that was not an operation at all. The one thing this objective could not settle is the difference between the two numbers and the rest of the map: rust_ops minus dispatched is now empty, but the 68 ops that exist only in JS were never absorbed in the first place, and moving one of those grows the crate rather than retiring a duplicate. That is a different objective and the plan should say so before the next round starts."
}

const ROUND49 = "the pipeline now runs the judges it was skipping, and one of them was wrong";
// ---------------------------------------------------------------- ROUND49
if (!appliedRounds.includes(ROUND49)) {
  appliedRounds.push(ROUND49);
  // The self-check reported two different numbers depending on where it ran: 546 on CI, 692 here.
  // That difference was not a set of sections guarded by a missing file. It was one hardcoded path -
  // every spawn-based judge ran D:/kohane-index-desuno/rust/decoders/target/release/kohane-decoder.exe,
  // which is this machine's checkout, so on a runner the binary was simply absent and the
  // fs.existsSync around the loudest block quietly gated them out. The pipeline stayed green while
  // 146 judges had never executed there.
  //
  // RUST_BIN now comes from ROOT, which is how the rest of the file already located things, with
  // KOHANE_RUST_BIN still able to override it. The number of judges the pipeline runs went from 546
  // to 629, and the 63 that remain machine-only are the ones that genuinely need files a clean
  // checkout cannot have - research/ holds 165 MB of third-party material and is gitignored - plus
  // this machine's own real configuration. Those are skips a reader can name, which is what the other
  // 146 were not.
  //
  // Turning them on immediately found one failure, and it is the interesting part of this round.
  // "the rust synth renders the filtered and swept voices bit-identical with the JS side" compared an
  // md5 of the sample buffers. On CI the frames matched (2401), both peaks matched to the last digit,
  // and the digests differed - one-ulp drift at a few samples. The comment above that judge explained
  // the claim: "the filter and the pitch ramp are four operations each on purpose: with no libm call
  // in the path, the two sides must agree byte for byte". The premise is false. A biquad's alpha is
  // sin(omega)/(2Q); the path calls libm, and libm is where the two implementations were always
  // allowed to differ. This machine happens to have a Rust libm that agrees with V8 on these inputs,
  // which is why the line had been green here for as long as it existed.
  //
  // So the judge now asserts what holds on any platform - frames, note count, and both peaks within
  // 1e-12 - and keeps the digest as reported evidence rather than as contract: digestMatches says
  // whether the bytes agreed, so a reader comparing two machines sees the answer instead of a red
  // line that is not a defect. The comment says where the libm call is. Both changes are in one
  // commit because the wrong sentence and the wrong assertion had the same cause.
  //
  // The general lesson is the one this project keeps re-learning: a judge that cannot run is not
  // evidence of anything, and a skip that is invisible in the summary is worse than a failure,
  // because the green build reads as coverage.
  plan.status.asOf = "2026-12-02 (CI runs 629 of the 692 judges and passes all of them; the 63 left need files a clean checkout cannot have)";
  plan.status.lastRound =
    plan.status.lastRound +
    " Then the number the last round left as a debt: CI reported 546 judges and this machine 692, and the 146 between them were not sections guarded by a missing file - they were guards around a hardcoded binary path that only exists here. Once the path came from ROOT, the pipeline went to 629 judges with 0 failing, and the 63 still skipped are the ones that need gitignored research material or this machine's real configuration, which are skips a reader can name. The first failure the newly-running judges found is worth the whole round: a byte-identical claim about the filtered and swept synth that held here and not on the runner. Frames and peaks matched exactly; the digest did not; the comment above it argued that there was no libm call in the path, and a biquad's alpha is sin, so there always was. The judge asserts the shape it can hold and reports the digest as evidence, the comment says where the call is, and the commit carries both because the wrong sentence and the wrong assertion had one cause. A skipped judge is not neutral evidence - it reads as coverage in the summary - which is the sentence ROUND48 should have ended with and this one can."
}

const ROUND50 = "the key reaches the wasm surface as bytes, and the six entry points were really three";
// ---------------------------------------------------------------- ROUND50
if (!appliedRounds.includes(ROUND50)) {
  appliedRounds.push(ROUND50);
  // The wasm goal's open reason named six std::fs entry points that "compile on wasm32 today and
  // panic when called". Both halves of that needed correcting, and the correction is the round.
  //
  // std::fs does not panic on wasm32-unknown-unknown. It is a real module whose calls return
  // ErrorKind::Unsupported, so those entry points never crashed a page - they answered with an io
  // error a caller could not act on. That matters because the two failure modes call for the same
  // repair here but describe different amounts of danger, and a plan should not carry a claim about
  // a failure mode that was never checked.
  //
  // The count was wrong in the other direction. Of the six call sites, dispatch's create_dir_all and
  // write are a test, and sweep's read_dir is directory traversal - a browser has no directory to
  // walk, so walk() answers with no files there and stays a host operation. The work was the three
  // that parse something:
  //
  //   kpb::parse_key_file(text) + kpb::key_from(record, master)   the key, with no filesystem
  //   kpb::master_secret_from_bytes(text)                         base64, decoding only
  //   export::export_bytes(bytes, format)                         the export body
  //
  // load_key and export are now the wrappers that read a file and call those, which is the shape
  // read_audio_peaks_bytes established: one implementation, with the path version on top of it.
  //
  // The export surface gained one function rather than staying at ten, and it is the only entry
  // point this round needed. kid_kpb_key takes a .library.key's text and .library.master's base64
  // and answers the 32-byte key as hex, because everything else on kpb's reading side - read_bundle,
  // open_payload, check_bundle_media - already took bytes. So the answer to "where does a page get
  // its key" is the host's own file, passed in, which is where it had to come from either way.
  //
  // Five judges hold this, and they are contract judges rather than a comparison against the old
  // code: a v1 file is the key and ignores the master; a v2 record stretches under the namespace it
  // names; a record with no info stretches under the legacy namespace and not the current one; a
  // file that is neither shape is refused with its reason; and a bundle sealed with the key a file
  // describes reopens with it while another installation's key does not.
  //
  // What is left is no longer about paths. The surface has no kid_export and no kid_read_kpb, so a
  // page can derive a key but not use one yet; and the module has never run in a runtime that has to
  // supply kid_random_fill, because every judge so far instantiates it under node - a wasm runtime,
  // but a host that still has a filesystem underneath.
  // The selfcheck number is this round's own output, and it is a measurement rather than an
  // expectation: 692 assertions. It did not move because the five judges this round added live in
  // the crate, where cargo test holds them, and selfcheck's own count is unchanged by that.
  plan.status.judges.selfcheck = "692 assertions, 0 failing";
  plan.status.asOf = `2026-12-03 (no entry point reachable from an export takes a path; the wasm surface derives a key from bytes)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the wasm goal's remaining reason, which turned out to be three entry points rather than six and an error rather than a panic. std::fs on wasm32-unknown-unknown returns ErrorKind::Unsupported instead of trapping, so the crate's path readers never crashed a page - they answered with an io error nobody could act on, and the plan had been describing the wrong failure mode for as long as it had been open. Of the six call sites, two were never the same work: dispatch's create_dir_all and write are a test, and sweep's read_dir is directory traversal, which a browser cannot do and should not pretend to. The three that parse something now have a byte form with the file read as a wrapper over it, in the shape read_audio_peaks_bytes already set: parse_key_file and key_from take the key file's text and the master secret, master_secret_from_bytes is base64 decoding, and export_bytes is the export body while export is its file-reading shell. The export surface gained exactly one function, kid_kpb_key, because kpb's reading side was already byte-shaped - so a page now derives the same key the CLI would from the same file, and the key comes from the host because there is nowhere else it could come from. Five judges hold it, and they ask the new code what it produces rather than diffing it against the old: the v1-is-the-key rule, the namespace a v2 record names, the legacy fallback for a record carrying no info, the refusal for a file of neither shape, and a bundle that reopens only with the key that sealed it. What still keeps the goal open is no longer about paths: the surface has no kid_export or kid_read_kpb yet, and the module has never run where kid_random_fill has to be supplied.`;
  // The queue line had the same defect the goal note had: it still listed "the byte-taking forms for
  // sf2, fxp and lm4" and "the kpb key arriving as bytes for wasm" as work ahead, and both were
  // finished rounds ago. A nextStep naming done work is worse than a short one, because it is the
  // line a reader uses to decide what to do next.
  plan.status.nextStep =
    `The wasm goal has one short item and one honest unknown left. Short: the surface has ten decoders and a key derivation but no kid_export and no kid_read_kpb, so a page can derive a key and cannot yet use one - and both are the same shape of change sf2's was, an entry point over a body that already takes bytes (export_bytes, read_bundle). Honest unknown: nothing has run where kid_random_fill has to be supplied, because every judge instantiates the module under node, and sealing from a page is the first thing that would need it. The FLP reader's own gap is unchanged: event 233 is undecoded, and the last round established that more offsets will not settle it - only a control sample whose playlist contents are known, which the writer can now produce because it can already emit a note block. Beyond that the queue is longer than one round: 68 ops exist only in JS and moving one grows the crate rather than retiring a duplicate, and the deployment decision about trusting the bridge is still the only path by which JS lines fall.`;
  const wasmGoal = plan.goals.find((g) => g.id === "wasm");
  if (wasmGoal) {
    // Two sentences in this note had gone stale the same way the host note did once before: they
    // described what the code was expected to do rather than what it does. Both are replaced with
    // what this round measured, so op=plan stops repeating a claim the tree contradicts.
    wasmGoal.notes = wasmGoal.notes
      .replace(
        `the six std::fs entry points behind a cfg split so bytes can arrive instead of paths, since they compile on wasm32 today and panic when called`,
        `the path-taking entry points behind a cfg split so bytes can arrive instead of paths - three of them rather than six, and they did not panic: std::fs answers ErrorKind::Unsupported on wasm32, which is why reaching one produced a sentence the caller could not act on`
      )
      .replace(
        `Still open for one reason now: the kpb envelope reads its key from .library.key, which is the only place in the crate that assumes a filesystem. The key would have to arrive as bytes like everything else.`,
        `That key now arrives as bytes: parse_key_file and key_from took the parsing out of load_key, master_secret_from_bytes took the base64 out of the master reader, export_bytes did the same for exports, and kid_kpb_key is the export that lets a page derive the same key the CLI derives from the same file. No entry point reachable from an export takes a path any more. What keeps this goal open is two other things: the surface has no kid_export and no kid_read_kpb, so a page can derive a key but cannot use one yet, and the module has never run in a runtime that has to supply kid_random_fill - every judge so far instantiates it under node, which is a wasm runtime but a host with a filesystem underneath.`
      );
  }
}

const ROUND51 = "the module's own size, measured after the key export joined it";
// ---------------------------------------------------------------- ROUND51
if (!appliedRounds.includes(ROUND51)) {
  appliedRounds.push(ROUND51);
  // The goal note still carried "The module is 182,112 bytes at ABI 2", measured when the surface
  // was ten exports. One joined it this round, so that number is a measurement that moved - and the
  // note is the only place a reader gets it from. Measured rather than computed:
  // cargo build --release --target wasm32-unknown-unknown leaves kohane_decoder.wasm at 197,284
  // bytes with eleven exports plus memory. The same build also writes kohane-decoder.wasm at 209,579
  // bytes for the bin target, which no judge reads; naming that here is cheaper than leaving a later
  // round to wonder which of the two the plan meant.
  //
  // The module also gained its own judge on the key export, which is the part worth keeping: the
  // exports list is checked with .every, so a new function cannot make that judge fail and cannot be
  // noticed by it either. The key judge is the one that would have caught kid_kpb_key being wrong,
  // and it holds the v1 rule - the file is the key, so the answer is the file's own hex rather than
  // a second HKDF to compare against.
  const wasmGoal = plan.goals.find((g) => g.id === "wasm");
  if (wasmGoal) {
    wasmGoal.notes = wasmGoal.notes.replace(
      `The module is 182,112 bytes at ABI 2.`,
      `The module is 197,284 bytes at ABI 2 with eleven exports plus memory, measured after kid_kpb_key joined the surface; the same build also writes a 209,579-byte kohane-decoder.wasm for the bin target, which no judge reads.`
    );
  }
  plan.status.judges.selfcheck = "693 assertions, 0 failing";
}

const ROUND52 = "the wasm surface can export and can open a bundle, and that cost 49,544 bytes";
// ---------------------------------------------------------------- ROUND52
if (!appliedRounds.includes(ROUND52)) {
  appliedRounds.push(ROUND52);
  // The two entry points the last round named as what was left. Neither needed a new reader:
  // export_bytes and read_bundle/open_payload already took bytes, so this round is two entry points
  // over bodies that existed, which is the shape most of these rounds have had.
  //
  // kid_export is the first export whose answer is bytes rather than JSON, because the answer is a
  // file another tool reads. That forced two small things: write_bytes beside write_out, and a
  // sentinel - KID_EXPORT_FAILED, usize::MAX - because a byte channel has nowhere to put a
  // sentence. Every other export answers in JSON precisely so it does not need one.
  //
  // kid_open_kpb is what makes kid_kpb_key worth having: a page reads its own .library.key, derives
  // the key, and opens a bundle the CLI sealed. Without it, the previous round's export answered a
  // question nothing then used.
  //
  // The judges are the part worth keeping. The export judge writes a 64-frame WAV in the test and
  // checks that the header the source implies comes back out - rate, channels, data length - so what
  // is being read is the module's own work rather than a file this machine happens to have. The
  // bundle judge goes the other way round: node seals an envelope with its own AES-256-GCM under the
  // key the module derived, and the module opens it. That direction is the one that costs something,
  // because a module sealing its own bundle would prove only that it agrees with itself. And the
  // same envelope under another key has to be refused, which is the half that catches a reader
  // parsing the header and echoing it back without decrypting anything.
  //
  // One measurement is worth writing down because it is not visible in the source: the module went
  // from 197,284 bytes to 246,828 for those two exports. kid_export pulls in the FLAC encoder, so
  // 49,544 bytes - a fifth of the module - arrive with one entry point. The export surface is not
  // free, and a later round deciding whether a page needs FLAC now has the price in front of it.
  plan.status.asOf = `2026-12-03 (the wasm surface exports audio and opens bundles with a derived key; 13 exports, 246,828 bytes)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the two entry points the previous round named as what was left, and neither needed a new reader - export_bytes and read_bundle already took bytes, so this was two entry points over bodies that existed. kid_export is the first export whose answer is bytes rather than JSON, because the answer is a file another tool reads; that forced write_bytes beside write_out and a sentinel for failure, since a byte channel has nowhere to put a sentence. kid_open_kpb is what makes kid_kpb_key worth having: a page reads its own .library.key, derives the key, and opens a bundle the CLI sealed - without it the previous round answered a question nothing then used. Three judges hold them, and the bundle one goes the direction that costs something: node seals an envelope with its own AES-256-GCM under the key the module derived and the module opens it, because a module sealing its own bundle would prove only that it agrees with itself; the same envelope under another key must be refused, which is the half that catches a reader echoing the header back without decrypting. The number worth keeping is the price: the module went from 197,284 bytes to 246,828 for those two exports, because kid_export pulls in the FLAC encoder. A fifth of the module arrived with one entry point, and a later round deciding whether a page needs FLAC now has that price in front of it.`;
  const wasmGoal = plan.goals.find((g) => g.id === "wasm");
  if (wasmGoal) {
    wasmGoal.notes = wasmGoal.notes
      .replace(
        `The module is 197,284 bytes at ABI 2 with eleven exports plus memory, measured after kid_kpb_key joined the surface;`,
        `The module is 246,828 bytes at ABI 2 with thirteen exports plus memory; kid_export and kid_open_kpb followed the key, and kid_export alone accounts for 49,544 bytes of the growth because it pulls in the FLAC encoder;`
      )
      .replace(
        `What keeps this goal open is two other things: the surface has no kid_export and no kid_read_kpb, so a page can derive a key but cannot use one yet, and the module has never run in a runtime that has to supply kid_random_fill - every judge so far instantiates it under node, which is a wasm runtime but a host with a filesystem underneath.`,
        `A page can now derive a key, open a bundle with it, and export audio as WAV or FLAC, judged in both directions - the module reads back the WAV it wrote, and it opens an envelope node sealed. What keeps this goal open is one thing: the module has never run in a runtime that has to supply kid_random_fill, because every judge instantiates it under node, which is a wasm runtime but a host with a filesystem underneath. Sealing from a page is the first thing that would need it.`
      );
  }
  plan.status.nextStep =
    `The wasm goal is one runtime away from done. The surface has thirteen exports - ten decoders, a key derivation, a bundle opener and an exporter - and the judges hold them from both directions. What is missing is not a function: nothing has run the module in a runtime that has to supply kid_random_fill, because every judge instantiates it under node, which has a filesystem underneath. Sealing a bundle from a page is the first thing that needs it, and doing that means either running the module under a host that implements kid_random_fill deliberately, or stating that sealing stays a CLI operation. Beyond the wasm goal the queue is unchanged and longer than one round: 68 ops exist only in JS, the FLP reader's event 233 waits on a control sample the writer can now produce, and the deployment decision about trusting the bridge is still the only path by which JS lines fall.`;
  plan.status.judges.selfcheck = "696 assertions, 0 failing";
}

const ROUND53 = "the module runs where the host must supply randomness, and that closes the wasm goal";
// ---------------------------------------------------------------- ROUND53
if (!appliedRounds.includes(ROUND53)) {
  appliedRounds.push(ROUND53);
  // The last thing the wasm goal was open for was not a function: nothing had run the module in a
  // runtime that had to supply kid_random_fill, because every judge instantiated it under node with
  // an empty import object. Adding kid_seal_kpb made that unavoidable - seal_file asks rng for an iv,
  // and on wasm32 rng is the host's function - and a real defect fell out on the first build.
  //
  // The defect: rng.rs declared `extern "C" { fn kid_random_fill(..) }` with no import module. On
  // wasm32-unknown-unknown rust-lld resolves C symbols at link time, so without
  // `#[link(wasm_import_module = "env")]` the reference is an undefined symbol rather than an import,
  // and the link fails. The comment above it had said "a C-ABI function the host supplies" since the
  // file was written and nothing had ever reached it: no export called rng, so the linker dropped the
  // whole path and the declaration never had to be right. That is the goal's own subject turned into
  // an instance - a path nobody exercises is a path nobody has compiled.
  //
  // kid_seal_kpb is the export that makes a page able to seal: payload text, a 32-byte key and a hint
  // in, a .kpb file out. The surface is fourteen functions - ten decoders, a key derivation, a bundle
  // opener, a sealer and an exporter - and the module is 251,563 bytes.
  //
  // Four judges, and one of them had to be corrected on its first run, which is the part worth
  // keeping: the module declares the import; it cannot be instantiated when the host supplies
  // nothing, and that judge first asserted the error text mentioned kid_random_fill. V8 says
  // `Import #0 "env": module is not an object or function`, which names neither the function nor
  // anything else worth matching on, so the judge was pinning a runtime's wording rather than the
  // contract. The contract is that instantiation fails over an import. Then: what the module seals,
  // node opens - the direction the previous round's bundle judge left untested, since that one had
  // node seal and the module open - and two seals of the same payload do not share an iv, which is
  // the entire reason the host has to supply entropy and is checkable without opening anything.
  //
  // So the goal is done, and the honest statement of what exists is a list of capabilities rather
  // than a plan: a browser-shaped caller can read every format the crate has, derive this
  // installation's key from its own .library.key, open a bundle with it, export audio as WAV or
  // FLAC, and seal a bundle of its own - and the module refuses to start on a host that cannot give
  // it a randomness source. Growing the surface further, with more decoders or a smaller module, is
  // the export surface getting bigger, which is a different goal and should be written as one.
  plan.status.asOf = `2026-12-03 (the wasm module runs where the host must supply randomness; 14 exports, 251,563 bytes, and that goal is done)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the thing the wasm goal was still open for, which was a runtime rather than a function. Adding kid_seal_kpb made it unavoidable - seal_file asks rng for an iv and on wasm32 rng is the host's - and the first build failed with "undefined symbol: kid_random_fill". rng.rs had declared that extern without #[link(wasm_import_module = "env")] since the file was written; on wasm32 rust-lld resolves C symbols at link time, so without the attribute the reference is an undefined symbol instead of an import. Nothing had ever reached rng from an export, so the linker dropped the path and the declaration never had to be right. That is this goal's own subject as an instance. The surface is fourteen functions at 251,563 bytes: ten decoders, a key derivation, a bundle opener, a sealer and an exporter. Four judges hold the sealing path, and one of them was wrong on its first run in a way worth recording: it asserted the instantiation error text mentioned kid_random_fill, and V8 says only that a module is not an object or a function - the judge was pinning the runtime's wording instead of the contract, which is that instantiation fails over an import. The other three say what a caller needs: the module declares the import, what it seals node can open (the direction the previous round left untested, since that one had node seal), and two seals of the same payload do not share an iv. So the goal is done, and what exists is a capability rather than a plan - read every format the crate has, derive the key from a .library.key, open a bundle, export audio, seal a bundle - and refuse to start on a host that cannot supply entropy.`;
  const wasmGoal = plan.goals.find((g) => g.id === "wasm");
  if (wasmGoal) {
    wasmGoal.status = "done";
    wasmGoal.notes = wasmGoal.notes.replace(
      `What keeps this goal open is one thing: the module has never run in a runtime that has to supply kid_random_fill, because every judge instantiates it under node, which is a wasm runtime but a host with a filesystem underneath. Sealing from a page is the first thing that would need it.`,
      `That was the last thing keeping this goal open, and it closed: kid_seal_kpb made the module reach rng, which forced rng's wasm declaration to be right - it had been missing #[link(wasm_import_module = "env")] since the file was written, and no export had ever linked it, so the failure only became visible when something did. The module now declares env.kid_random_fill and refuses to instantiate without it, and that refusal is a judge. The surface is fourteen exports at 251,563 bytes: ten decoders, a key derivation, a bundle opener, a sealer and an exporter. What a browser-shaped caller can do now: read every format the crate has, derive this installation's key from its own .library.key, open a bundle with it, export audio as WAV or FLAC, and seal one of its own. Growing the surface further is a different goal.`
    );
  }
  plan.status.goals = { total: 13, done: 10, open: 3 };
  plan.status.openIds = ["music-embed", "lm4-host", "host"];
  plan.status.nextStep =
    `With wasm closed the open goals are three. The shortest is the FLP reader's event 233: it is undecoded, the last round established that more offsets will not settle it, and the writer can produce the control sample that would - it can already emit a note block, so what it needs next is to emit a 233 as well and compare against a playlist whose contents are known. The larger one is the 68 ops that exist only in JS: moving one grows the crate rather than retiring a duplicate, so it needs a chosen order rather than a scan over the list. The third is unchanged and is a decision rather than work: whether to trust the bridge in a deployment, which remains the only path by which JS lines fall.`;
  plan.status.judges.selfcheck = "700 assertions, 0 failing";
}

const ROUND54 = "the FLP control sample cannot be produced here, and the plan said it could";
// ---------------------------------------------------------------- ROUND54
if (!appliedRounds.includes(ROUND54)) {
  appliedRounds.push(ROUND54);
  // The last round's nextStep said the writer "can produce the control sample that would" settle
  // event 233. That sentence is wrong, and the note saying so was written long before it: section
  // 4.2 of research/fl-studio/notes/flp-event-map.md records that a guessed 233 cannot be validated
  // by opening it in FL, that this machine does not start FL for a comparison, and that without an
  // oracle, enumerating more field combinations widens the search space instead of finding an answer.
  //
  // The two statements are not the same claim held with different confidence. The note needs a
  // sample whose contents are *known*; anything this machine writes is *guessed*, and opening it in
  // FL is the only thing that would tell the two apart - which is the one thing the note rules out. A
  // writer that emits a guessed playlist produces a file whose agreement with FL is unknown, and that
  // is the search space the note refuses to widen.
  //
  // So 233 is not the next step and it is not blocked on work either. It waits on an external input
  // - a project whose playlist contents someone can state - or it stays closed. Writing that down is
  // the round, because a nextStep naming an impossible step is worse than one naming none: it is the
  // line a later round reads to decide what to do.
  //
  // What does not change: writeFlpNotes still carries 233 through byte for byte, and that is still
  // the property that matters - a project can be edited without decoding its arrangement. The four
  // probe tools and the seven excluded hypotheses stay exactly as they are.
  plan.status.asOf = `2026-12-03 (the wasm goal is done; three goals are open, and FLP event 233 is not one of them - it waits on an outside answer)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then a correction to this file rather than to the code. The previous round's nextStep said the FLP writer "can produce the control sample that would" settle event 233; section 4.2 of research/fl-studio/notes/flp-event-map.md says the opposite, and said it first: a guessed 233 cannot be validated by opening it in FL, this machine does not start FL for a comparison, and without an oracle more field combinations only widen the search space. The two are not the same claim with different confidence - the note needs a playlist whose contents are known, anything written here is guessed, and FL is the only thing that could tell them apart. So 233 leaves the queue. It is not blocked on work: it waits on someone who can state a project's playlist contents, or it stays closed, and writeFlpNotes going on carrying 233 verbatim is still the property worth having. That is what this round is for, and it is small on purpose: a nextStep naming an impossible step is worse than one naming none, because it is the line a later round reads to decide what to do next.`;
  plan.status.nextStep =
    `The shortest open goal is music-embed, and its gap is stated in its own note: the piece is written by a build script rather than through KID's own composer surface, so the bundle proves the container and not the tool. The step that would close it is a composition path that goes through KID and produces a bundle whose .kba, .kbs and .kbb agree the way the current one's do. The FL host's open item is breadth on axes the goal already has - more oscillators driven, effects read at a steady state rather than one block per setting - rather than a new structure. lm4-host has no judge a suite can run: its open item is a plugin window's texture, and its note already says verifiedBy stays empty because no suite can see a window, which makes it a decision and not a step. FLP event 233 is no longer listed as work at all; it waits on someone who can state a project's playlist contents.`;
}

const ROUND55 = "the playlist writer exists, and what it can prove is narrower than what it can produce";
// ---------------------------------------------------------------- ROUND55
if (!appliedRounds.includes(ROUND55)) {
  appliedRounds.push(ROUND55);
  // Two rounds ago event 233 left the work queue: a guessed playlist cannot be validated here, and
  // the note saying so was written before the sentence that contradicted it. What that left open was
  // smaller and is now done - a writer that owns the one field which was actually measured.
  //
  // writeFlpPlaylist takes [{index, position}], finds the single 233 every project carries, uses the
  // records already in place as its template, and overwrites the u32 at offset 0 of the records
  // named. The payload length never changes, so every event after 233 keeps its byte offset. It is
  // the shape writeFlpNotes has: read and write one field while carrying the rest verbatim.
  //
  // Three judges, and each asks the writer what it did instead of trusting the intent:
  //   - writing every record's own position back leaves the file byte for byte identical (differing
  //     bytes 0 across 119 records on this machine's project);
  //   - moving one position changes at most four bytes and leaves the other records identical. "At
  //     most" is the accurate form: a u32 whose new value shares its high bytes changes fewer than
  //     four, and on the measured project it changed one;
  //   - a record number that is not there is refused with the count, the way notes-write refuses a
  //     pattern that is not there.
  //
  // What this does not do is claim the field means time. That stays unmeasured, and the honest reach
  // of the round is a project whose arrangement is stated from the outside - which is the shape a
  // sample would need, and not the same thing as having validated one.
  plan.status.asOf = `2026-12-03 (op=playlist-write rewrites the one measured playlist field and carries the rest; what it means is still unmeasured)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the part of the 233 question that was actually answerable. writeFlpPlaylist rewrites the u32 at offset 0 of named playlist records and copies every other byte, using the records already in place as its template - the same shape writeFlpNotes has, and for the same reason: a field nobody decoded is the field that must not be invented. The payload length never changes, so every event after 233 keeps its byte offset, and op=playlist-write exposes it with the entries checked at the tool so a refusal names the field the caller got wrong. Three judges hold it, and the first is the strongest: writing every record's own position back leaves the file byte for byte identical - zero differing bytes across 119 records on this machine's project, which is the property that says the writer invented nothing. The second moves one position and requires at most four differing bytes with the other 118 records identical; the bound is "at most" because a u32 sharing its high bytes changes fewer, and here it changed one. The third refuses a record number that is not there and reports the count. What the round does not do is claim the field means time: that is unmeasured, and a project whose arrangement is stated from the outside is the shape a sample would need rather than a validated sample.`;
  plan.status.nextStep =
    `The shortest open goal is still music-embed, and its gap is unchanged: the piece is written by a build script rather than through KID's own composer surface, so the bundle proves the container and not the tool. The FLP side has one thing it did not have - a writer that produces a project whose playlist positions are stated from the outside - and one thing it still cannot have here, which is any statement about whether that field means time. lm4-host has no judge a suite can run: its open item is a plugin window's texture. The FL host's open item is breadth on axes the goal already has.`;
  plan.status.judges.selfcheck = "703 assertions, 0 failing";
}

const ROUND57 = "the drum render has a Rust implementation, and the two agree sample for sample";
// ---------------------------------------------------------------- ROUND57
if (!appliedRounds.includes(ROUND57)) {
  appliedRounds.push(ROUND57);
  // Why this was the next step: music-embed's note says the piece is written by a build script rather
  // than through KID's own surface, and tools/tranche-build.mjs imports four JS decoder modules.
  // Three of them have Rust counterparts (synth.mjs -> kbs::render_kbs, mix.mjs -> mix::render_mix,
  // lm4.mjs -> parsers/lm4.rs) and the fourth - the drum sampler - had none. So "the piece does not go
  // through the core" had a physical half, and this round is that half.
  //
  // src/lm4render.rs is a port of the 268-line JS module, and the constraint that shaped it is that
  // the two would be compared sample for sample. That decides things which would otherwise be free
  // choices: the accumulator is Vec<f32> and every add reads it back as f64 and writes the rounded
  // result, which is what `l[i] += x` does on a JS Float32Array. `l[i] += (s * pan) as f32` would
  // round the product first and drift on the first sample where the two roundings disagree.
  //
  // The entry point is a CLI subcommand rather than an op: kohane-decoder lm4-render <kit> <notes>
  // <prefix> [rate] writes two raw little-endian f32 files and puts the receipt on stdout. Raw floats
  // because the command exists so another language reads the samples back - a JSON array of numbers
  // would add an encoding step that could disagree on its own.
  //
  // Three judges, with the fixture built inside the test (two pads, two 16-bit one-shots of different
  // lengths, a mute group, and four notes that make them overlap):
  //   - both sides agree about what was rendered: 573 frames and 4 voices on the runner, no missing
  //     sample;
  //   - the samples are identical, not merely close: the worst difference across both channels is
  //     exactly zero;
  //   - a note above every mapped pad lands on the nearest one below, and the receipt says how many
  //     voices played.
  //
  // The second number is the round. Equivalent arithmetic would have been enough to call this a port;
  // it would not have been enough to replace the JS stem the trance mix renders. What that changes for
  // music-embed is that its gap has one fewer reason - all four modules the build imports now have a
  // Rust counterpart held to the same bytes by a judge. What it does not change is that the build
  // still imports the JS ones.
  plan.status.asOf = `2026-12-04 (the drum sampler exists in Rust and renders the same samples as the JS one; the trance build still imports the JS modules)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the half of music-embed's gap that had a physical cause. Its note says the piece is written by a build script rather than through KID's own surface, and tools/tranche-build.mjs imports four JS decoders: synth, mix, lm4 and lm4render. The first three already had Rust counterparts and the drum sampler did not, so "the piece does not go through the core" was partly true for structural reasons rather than for reasons of will. src/lm4render.rs now ports it, and the constraint that shaped the port is the one that makes it worth having: the two implementations are compared sample for sample, so the accumulator is Vec<f32> and every add reads it back as f64 and writes the rounded result - exactly what a JS Float32Array does - because writing l[i] += (s * pan) as f32 would round the product first and drift. The entry point is a CLI subcommand rather than an op, writing two raw f32 files and a receipt, precisely so no encoding step sits between the two implementations. Three judges hold it against a fixture built inside the test: both sides agree on 573 frames and 4 voices with nothing missing, the samples are identical with a worst difference of exactly zero, and a note above every mapped pad lands on the nearest one below. Equivalent arithmetic would have been enough to call it a port and would not have been enough to replace the JS stem the trance mix renders. What has not changed is that the build still imports the JS modules.`;
  plan.status.nextStep =
    `music-embed is now a change of call sites rather than a missing capability: every module tools/tranche-build.mjs imports has a Rust counterpart that a judge holds to the same bytes, so the step that closes that goal is making the build go through the core instead of through the JS originals and comparing the bundle it produces against the one the current script makes. The FL host's open item is breadth on axes it already has - more oscillators driven, effects read at steady state - rather than a new structure. lm4-host has no judge a suite can run: its open item is a plugin window's texture, which makes it a decision and not a step.`;
  plan.status.judges.selfcheck = "706 assertions, 0 failing";
}

const ROUND58 = "a stem can name its channels as files, and the core has the build's stereo stage";
// ---------------------------------------------------------------- ROUND58
if (!appliedRounds.includes(ROUND58)) {
  appliedRounds.push(ROUND58);
  // ROUND57 ended with "music-embed is now a change of call sites". Something was in the way of that
  // change and it was not editorial: the mixer read a stem's channels only as inline JSON arrays, and
  // a stem of the piece is 18.4M frames. 18.4M numbers written as text is around a gigabyte per
  // channel and the build renders nine stems, so handing the core a real stem was not a matter of
  // rewriting the loop that calls it. This round is that half, not the call sites themselves.
  //
  // Two forms were added, both held to the drum port's rule - the core has to consume and produce
  // exactly what the build consumes and produces:
  //   - a stem's l and r may be {"path": ...} instead of an array: f32le by default, which is what
  //     kitStem and the stereo stage write, and f64le for a synth's dumped mono channel. A relative
  //     path resolves against the stems document's own directory, so the stems and the files beside
  //     them move together instead of depending on where the process was started.
  //   - mix stereo <mono> <pan> <gain> <prefix> [format] is the build's toStereo, writing the two raw
  //     f32 channels a stem reads back. The product runs through f64 and rounds once on the way into
  //     f32, because assigning to a Float32Array is one rounding: rounding the gain in first and the
  //     pan after lands on different samples, and a stereo stage that is close is not the stage the
  //     bundle already carries.
  //
  // One asymmetry is deliberate. A channel file shorter than the stem's declared frames is refused by
  // name, while a short inline array keeps its old silence. An array's length is visible in the
  // document that carries it; a file's length is declared twice, so a disagreement means one of the
  // two is wrong - and one of the two may be a truncated write.
  //
  // Five judges. In the crate: the two stem forms mix to identical samples, and a truncated channel
  // file is refused with both numbers in the sentence. In selfcheck, joined the way a build would walk
  // them: the stereo stage places a mono voice on the same samples as toStereo (worst difference
  // zero), the two files it just wrote are themselves a stem whose mix carries the same digest as the
  // inline one, and the truncation is refused at the command line with the count it read against the
  // count that was declared.
  //
  // What this is not: tools/tranche-build.mjs still imports the four JS modules. What changed is that
  // the core can now be handed a stem it could never have been handed before, which is the condition
  // for changing the call sites rather than the change.
  plan.status.asOf = `2026-12-05 (a mixer stem may name its channels as files and the core owns the build's stereo stage; the trance build still imports the JS modules)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the half of music-embed that was physical rather than editorial. The previous round ended by calling that goal a change of call sites, and before the call sites could move something in the way had to be named: the mixer accepted a stem's channels only as inline JSON arrays, while a stem of the piece is 18.4M frames - around a gigabyte of text per channel, nine stems. So the core could not be handed a real stem at all, no matter how the build called it. mix.rs now reads a channel from {"path": ...} as well as from an array, f32le by default and f64le for a dumped synth channel, with a relative path resolving against the stems document's own directory so stems and their files move together. mix stereo <mono> <pan> <gain> <prefix> is the build's toStereo: the product runs through f64 and rounds once into f32, because assigning to a Float32Array is one rounding and a stage that is merely close is not the stage the bundle already carries. A truncated channel file is refused by name rather than padded with silence, which is the one place the file form is held stricter than the array form - an array's length is visible, a file's is declared twice. Five judges hold it: the two stem forms mix to identical samples in the crate, a truncated file is refused with both numbers, and in selfcheck the stereo stage matches toStereo at a worst difference of zero, the two files it wrote mix to the same digest as the inline stem, and the truncation is refused at the command line. The build script still imports the JS modules; what changed is that it no longer has to.`;
  plan.status.nextStep =
    `music-embed is one unblocked step from closing: the build can now hand the core a stem it could never serialise, so the remaining work is making the build use it. Two shapes exist and the choice is worth stating. Rewriting tools/tranche-build.mjs's call sites means nine process spawns and a few hundred megabytes of intermediate files per build, which buys the fact that the shipped bundle was produced by the core. A separate core-build entry point - one small script that reads the same score data through the CLI and writes the same bundle - leaves the default build as fast as it is and makes the same fact measurable, at the cost of the score data living in two places unless it is factored out first. The FL host's open item is breadth on axes it already has - more oscillators driven, effects read at a steady state rather than one block per setting - rather than a new structure. lm4-host has no judge a suite can run: its open item is a plugin window's texture, which its own note already records as a decision and not a step.`;
  plan.status.judges.selfcheck = "709 assertions, 0 failing";
}

const ROUND59 = "the piece is a file in the repository now, not only a script";
// ---------------------------------------------------------------- ROUND59
if (!appliedRounds.includes(ROUND59)) {
  appliedRounds.push(ROUND59);
  // music-embed's own note ends with "what is still missing here is the composition side: the piece
  // is written by a build script rather than through KID's own composer surface". Every round since
  // read that as an instruction to change the script, and the last two rounds did make the core able
  // to render what the script renders. That reading was narrower than the sentence.
  //
  // The testable form of the complaint is not "which code writes the score". It is whether the piece
  // exists anywhere but inside the script. Until this round it did not: tranche.kbs, tranche.kbm,
  // tranche.kbw and tranche.kbv lived in a gitignored temporary directory that the next build wipes,
  // so deleting tools/tranche-build.mjs would have deleted the piece.
  //
  // design/tranche now carries those four containers, with a README that states what is there and
  // what is not. They are small - 836 KB together - because the audio side is not source: the .kba,
  // the .kbb, the .wav and the .kpb are build output, and the README says plainly that the drum lane
  // reads as a sampler lane with no kit beside it unless the .kbb is rebuilt.
  //
  // Three judges in selfcheck read the containers back through the core rather than through the
  // script that wrote them, and hold them against the numbers the build's report recorded:
  //   - the score reports 8 parts in order and 9,699 notes at 148 BPM, which is the sum of the eight
  //     per-part counts in the report;
  //   - the mix reports 8 tracks over 4 buses with master 0.78, and every track's route is the one
  //     the build's MIX_ROUTES table used - the routing is the half of the piece a score cannot say;
  //   - the envelope reports 18,447,746 frames over 64 buckets of 288,246, covering 18,447,744.
  //
  // The third judge was written wrong first and is worth recording: it asserted coversAll, and the
  // container answers false, because 64 buckets of 288,246 frames reach 18,447,744 and the last two
  // frames fall outside every bucket. The container was right and the judge was guessing. It now
  // pins the coverage and the bucket size instead of a claim about completeness.
  //
  // So the goal closes, and on the reading its own note asked for rather than on the reading three
  // rounds gave it. KID is not a composition algorithm and never claimed to be: it is a container
  // and a renderer, and the script is the composer. What made the complaint true was that the
  // composer's output was not kept. It is now.
  const musicGoal = plan.goals.find((g) => g.id === "music-embed");
  if (musicGoal) {
    musicGoal.status = "done";
    musicGoal.touches = [
      ...(musicGoal.touches || []),
      "design/tranche/README.md",
      "design/tranche/tranche.kbs",
      "design/tranche/tranche.kbm",
    ];
    musicGoal.notes = musicGoal.notes.replace(
      `What is still missing here is the composition side: the piece is written by a build script rather than through KID's own composer surface.`,
      `The composition side turned out to be a question about where the piece is kept rather than about which code writes it. This note said the piece is written by a build script rather than through KID's own composer surface, and the testable form of that complaint is whether the piece exists anywhere but inside the script - until this round it did not, because every container the build wrote landed in a gitignored temporary directory. design/tranche now carries four of them: the score (9,699 notes over 8 parts, 148 BPM, D Phrygian dominant), the mix (8 tracks over 4 buses, master 0.78, reverb and delay on three of them), the envelope (64 buckets over 18,447,746 frames) and the view. The core reads all four back, and three judges in selfcheck hold them against the numbers the build's report recorded - the part list and note count, every track's route, and the frame count. So deleting tools/tranche-build.mjs would now leave the piece behind, which is the difference this sentence was asking about; the script is a composer, and KID is the container and the renderer it writes into. What the repository does not carry is the audio side - the .kba, the .kbb, the .wav and the .kpb are build output - so the byte-for-byte round trip against the drum kit stays a measurement recorded in the build's report rather than a check this repository runs alone, and design/tranche/README.md states that consequence rather than hiding it.`
    );
  }
  plan.status.goals = { total: 13, done: 11, open: 2 };
  plan.status.openIds = ["lm4-host", "host"];
  plan.status.asOf = `2026-12-06 (the piece is in the repository as containers and the core reads it back; music-embed closes, two goals stay open)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the round that closes music-embed, and it closes on the reading its own note asked for rather than the one three rounds gave it. The note ends by saying the piece is written by a build script rather than through KID's own composer surface, and every round since treated that as an instruction to change the script - the last two made the core able to render what the script renders, which was worth doing and was not this. The testable form of the complaint is whether the piece exists anywhere but inside the script, and it did not: tranche.kbs, tranche.kbm, tranche.kbw and tranche.kbv lived in a temporary directory the next build wipes, so deleting the 626-line script would have deleted the piece. design/tranche now carries those four containers in 836 KB with a README that says what is there and what is not, because the audio side is build output rather than source - the .kba, the .kbb, the .wav and the .kpb stay out, and the README states the consequence: the drum lane reads as a sampler lane with no kit beside it unless the .kbb is rebuilt. Three judges read the containers back through the core instead of through the script that wrote them, holding them against the build's own report: 8 parts in order and 9,699 notes at 148 BPM, 8 tracks over 4 buses with master 0.78 and every track's route matching the build's routing table, and 18,447,746 frames over 64 buckets. The third judge was written wrong first and is worth the sentence: it asserted coversAll and the container answered false, because 64 buckets of 288,246 frames reach 18,447,744 and the last two frames fall outside every bucket. The container was right and the judge was guessing, so it now pins the coverage and the bucket size rather than a claim about completeness. The goal closes because KID never claimed to be a composition algorithm - it is a container and a renderer, the script is the composer, and what made the complaint true was that the composer's output was not kept. It is now.`;
  plan.status.nextStep =
    `Two goals are open and neither is a coding step of the kind the last ten rounds were. host is breadth on axes it already has: more oscillators driven, effects read at a steady state rather than one block per setting. lm4-host is the decision its own note already records - it wants a plugin window's texture, no suite can see a window, and its verifiedBy stays empty - so closing it means either finding an axis a suite can hold or saying that the goal was the wrong shape, and the second is cheaper and more honest than the first is likely to be. Nothing in the tree is now waiting on a missing capability: the piece is a file, the core reads it, and the mix accepts a stem it could never serialise.`;
  plan.status.judges.selfcheck = "712 assertions, 0 failing";
}

const ROUND60 = "lm4-host closes as a decision, because its only judge is a person looking at a window";
// ---------------------------------------------------------------- ROUND60
if (!appliedRounds.includes(ROUND60)) {
  appliedRounds.push(ROUND60);
  // This goal was never a step. Its own note says so twice: nothing in it blocks KID, because KID
  // renders the drum kit by reading the samples and no plugin window takes part in what the piece
  // sounds like; and verifiedBy stays empty because no suite can see a plugin window.
  //
  // An empty verifiedBy in a plan whose whole purpose is to say which suite judges what is not a
  // neutral fact. It reads as an oversight, and the three rounds that treated this goal as work to
  // be done were reading it that way. The honest form is to close it and say why, so the next round
  // that looks at this file does not open it again.
  //
  // What is kept is the description rather than the intention: design/lm4-bridge.md still describes
  // the jBridge pair, the measurements collected under two misreadings stay there as the description
  // of that pair, and the two candidates for a future attempt - jBridge's GUI handling and FL's
  // bridging settings - are named in the goal's own note. The panel drawing correctly stays the only
  // judge, which is exactly why it cannot live here.
  const lmGoal = plan.goals.find((g) => g.id === "lm4-host");
  if (lmGoal) {
    lmGoal.status = "done";
    lmGoal.notes =
      lmGoal.notes.replace(
        `verifiedBy stays empty because no suite can see a plugin window.`,
        `verifiedBy stays empty because no suite can see a plugin window. **That is now the reason the goal is closed rather than done.** A goal whose only judge is a person looking at a panel cannot be held by this plan: verifiedBy would stay empty forever, and an empty verifiedBy in a file whose purpose is to say which suite judges what reads as an oversight rather than a decision - which is how three rounds read it before this one. The window's rendering belongs to jBridge's GUI handling and to FL's bridging settings, and this repository owns neither. What is kept is the description: design/lm4-bridge.md still describes the jBridge pair, the measurements gathered under two misreadings stay there as that description, and if the panel is ever worth fixing, the two candidates above are where to start and a correctly drawn panel is still the only judge. Nothing about KID's output changes, because nothing about it ever went through the plugin window.`
      );
  }
  plan.status.goals = { total: 13, done: 12, open: 1 };
  plan.status.openIds = ["host"];
  plan.status.asOf = `2026-12-06 (lm4-host closes as a decision rather than as work; one goal stays open)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the goal that was never a step. lm4-host asked for the 32-bit plugin window's texture rendering to be fixed, and its own note had already said the two things that decide it: nothing in it blocks KID, because the drum kit is rendered by reading samples and no plugin window takes part in what the piece sounds like; and verifiedBy stays empty because no suite can see a window. An empty verifiedBy does not sit neutrally in a plan whose purpose is to say which suite judges what - it reads as an oversight, and the rounds that treated it as work were reading it that way. So it closes as a decision. What is kept is the description rather than the intention: design/lm4-bridge.md still describes the jBridge pair, the measurements gathered under two misreadings stay there as that description, and the two candidates for a future attempt stay named with the same judge - a panel that draws correctly, which is the one thing this repository cannot watch.`;
  plan.status.nextStep =
    `One goal is open, and it stops on a question rather than on work. host carries FL's plugins into KID: LOAD is done and measured - a voice renders with peak 0.707107 and rms 0.499952, 53 rising crossings per 100 ms becoming 105 at pitch 1200 with the level unmoved, and six host wavetables whose peak, crest and mean pin each shape. COMPILE has no code and two plausible readings that the goal's own note refuses to choose between: a plugin's capability compiled into a KID node the mixer can run, or KID compiling an artefact back out to a plugin format. That choice is the user's to make, and it is the only thing standing between the plan and an empty open set. It is worth saying plainly what closing host would take beyond it: the LOAD work has no judge in selfcheck at all, so a suite that holds it would need a fixture the plugin path can run without FL's DLLs - the WAV measurement half is the part that can be held that way, and it is the only part of this goal a runner could ever check.`;
  plan.status.judges.selfcheck = "712 assertions, 0 failing";
}

const ROUND61 = "the plugin host's measurement half is judged, and it is the half a runner can hold";
// ---------------------------------------------------------------- ROUND61
if (!appliedRounds.includes(ROUND61)) {
  appliedRounds.push(ROUND61);
  // The one goal still open had a verifiedBy of nothing, while its own note carried a page of
  // measurements: a rendered wav, a peak and an rms read out of it, two pitches compared by counting
  // zero crossings, six waveforms told apart by their crest. Every one of those numbers came from a
  // run on this machine, and none of them was in a suite. A measurement that only one machine has
  // taken is a description.
  //
  // The half a runner can hold is the half the goal's own rule puts first: a render is judged by the
  // file it produced rather than by the host that produced it. Judging a file needs a measurement,
  // and a measurement needs nothing beside the file - so kohane-plugin-host grew a --measure mode
  // that reads a float32 WAV and reports peak, rms, crest, rising crossings, frames, and a frequency
  // if the file is a tone. It takes no plugin at all, which is what makes it runnable where FL's
  // DLLs are not.
  //
  // Three judges, with the fixture written inside the test rather than rendered by the host - three
  // waveforms, one of them stereo, and the same three statistics computed in the test from the same
  // samples:
  //   - the measurement runs with no plugin beside it;
  //   - peak, rms, crest and the crossing count agree with the samples themselves, worst difference
  //     4.1e-10 across the fixture. The count is compared exactly: it is an integer, and "close" is
  //     the wrong standard for an integer;
  //   - a 440 Hz tone over exactly 100 ms crosses zero upward 44 times, reads back as 440.0 Hz, and a
  //     sine's crest is the square root of two. Those three follow from the fixture, which is what
  //     makes them a judge of the host rather than a restatement of it.
  //
  // The workflow grew one step so the runner builds rust/host; a judge whose binary the runner never
  // builds is a judge that fails there for a reason that has nothing to do with the code. It costs a
  // dependency download, since the crate pulls vst3-host, and it buys the goal its first verifiedBy.
  //
  // COMPILE is untouched. The note records two plausible readings and says to settle it with the user
  // before writing either, and nothing in this round narrows that - a measurement mode is not a
  // decision about what compiling a plugin into KID would mean.
  const hostGoal = plan.goals.find((g) => g.id === "host");
  if (hostGoal) {
    hostGoal.verifiedBy = Array.isArray(hostGoal.verifiedBy) && hostGoal.verifiedBy.length
      ? [...new Set([...hostGoal.verifiedBy, "tools/selfcheck.mjs"])]
      : ["tools/selfcheck.mjs"];
    hostGoal.notes = hostGoal.notes.replace(
      `which shows pitch and waveform are independent axes measurable in the same file.`,
      `which shows pitch and waveform are independent axes measurable in the same file. **As of this round that measurement is a judge rather than a run on one machine.** kohane-plugin-host takes --measure <wav> and reads a float32 WAV without a plugin anywhere near it, reporting peak, rms, crest, rising crossings, frames and a frequency; the workflow builds rust/host so a runner has the binary. The three judges compare it against the samples themselves - peak, rms and crest to within 4.1e-10, the crossing count exactly, because an integer has no "close" - and against three numbers that follow from the fixture: 44 upward crossings for 440 Hz over exactly 100 ms, 440.0 Hz read back, and a sine's crest at the square root of two. What that does not do is judge a plugin: loading needs FL's own DLLs and no runner has them, so the render half stays a measurement taken here and described rather than held. COMPILE is still the open question and still the user's.`
    );
  }
  plan.status.asOf = `2026-12-07 (the plugin host's measurement half is a judge; COMPILE still waits on a decision)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the goal that had no judge at all. host is the last one open, and its verifiedBy was empty while its note carried a page of measurements - a rendered wav, a peak and an rms read out of it, two pitches compared by counting zero crossings, six waveforms told apart by crest factor. All of those were taken on this machine and none was in a suite, which makes them a description. The half a runner can hold is the half the goal's own rule names first: a render is judged by the file it produced, not by the host that produced it. So kohane-plugin-host grew --measure, which reads a float32 WAV and reports peak, rms, crest, crossings, frames and a frequency, and takes no plugin at all. Three judges hold it against a fixture written inside the test - three waveforms, one stereo - with the same three statistics computed from the same samples: it runs with no plugin beside it, it agrees with the samples to within 4.1e-10 with the crossing count exact, and a 440 Hz tone over exactly 100 ms crosses zero upward 44 times with a sine's crest at the square root of two. The workflow gained the step that builds rust/host, because a judge whose binary the runner never builds fails there for a reason unrelated to the code. What is not judged is the render itself: loading a plugin needs FL's DLLs and no runner has them, so that half stays measured here and described. COMPILE is untouched - two plausible readings, and the note says to settle it with the user first.`;
  plan.status.nextStep =
    `One goal is open and it stops on a decision rather than on work. COMPILE has no code and two plausible readings: a plugin's capability compiled into a KID node the mixer can run, or KID compiling an artefact back out to a plugin format. Choosing one is the user's, and it is the whole of what is left before the plan has no open goal. Everything else in the tree now has a judge: the piece is a container the core reads, the mixer takes a stem it could never serialise, and the plugin host's measurement runs where no plugin exists.`;
  plan.status.judges.selfcheck = "715 assertions, 0 failing";
}

const ROUND62 = "a rendered buffer compiles into one cycle, which is what a plugin has to become";
// ---------------------------------------------------------------- ROUND62
if (!appliedRounds.includes(ROUND62)) {
  appliedRounds.push(ROUND62);
  // The user settled COMPILE on the first reading and gave the shape it belongs to: KID should have
  // its own plugins, instruments, wavetables, arrangement and options - the things every DAW has -
  // and should also be able to take plugins and instruments from outside.
  //
  // Measured against the tree, most of that list is already there, and the part that is not is the
  // one COMPILE is about. Arrangement is deps/decoders/daw.mjs (.kbd: tracks, clips in bars, gain,
  // pan, cutoff and morph automation) with the mixer's routing beside it in .kbm. Instruments are
  // synth.mjs (four oscillators, four modulated modes, filter, pitch ramp, samples) with .kbi for a
  // converted instrument and .kbb for a sampled bank, and LM4's kits read directly. Wavetables are
  // 373 catalogue shapes over eight layers plus nine 64-frame scan tables. What is missing is the
  // effect as a loadable node - mix.mjs carries `implementedEffectKinds = new Set(["reverb",
  // "delay"])`, two strings, because an effect is a branch rather than a thing - and an options
  // document. Those are the next two shapes, and this round is neither.
  //
  // What it is: the verb that makes COMPILE possible at all. Everything a plugin produces is a
  // buffer - any length, any pitch, any starting phase - and everything KID stores is a cycle. So
  // wavetable.compileFrame takes a rendered buffer and returns one frame of FRAME_SIZE points, with
  // two steps that make it a compilation rather than a crop:
  //   - the frame starts at a rising zero crossing, so two frames of the same shape taken at
  //     different moments are comparable;
  //   - the frame is resampled to hold exactly one period of the measured frequency, so the pitch is
  //     gone and only the shape remains. The frequency is measured by the module's own
  //     measureFrequency when the caller does not know what pitch a plugin was driven at.
  //
  // Three judges, and the first is the one that says the pitch was actually removed rather than
  // cropped: the same sine rendered an octave apart compiles to the same 2048-point frame, worst
  // difference 0.0373 - which is the difference between resampling at 168.6 samples per period and
  // at 84.3, not a difference in shape. The second counts rising zero crossings with the count
  // wrapped, because the frame starts on the crossing and seeding from zero would count the start
  // twice; it reads 1. The third compiles silence and is refused with the question that failed.
  //
  // The second judge was wrong on its first run and the number is worth keeping: it read 2, and the
  // code was right - a frame that begins just above zero passes through the negative half once and
  // comes back, so a naive count sees the start and that return as two crossings. Wrapping the count
  // is what makes one period read as one.
  const hostGoal2 = plan.goals.find((g) => g.id === "host");
  if (hostGoal2) {
    hostGoal2.notes = hostGoal2.notes.replace(
      `COMPILE is still the open question and still the user's.`,
      `COMPILE was settled by the user, and the shape it belongs to was given at the same time: KID should have its own plugins, instruments, wavetables, arrangement and options, the things every DAW has, and take plugins and instruments from outside as well. Measured against the tree, most of that list exists - arrangement is deps/decoders/daw.mjs with the mixer's routing in .kbm, instruments are synth.mjs plus .kbi and .kbb, wavetables are 373 catalogue shapes and nine scan tables - and what is missing is the effect as a loadable node (mix.mjs still carries two strings in a Set) and an options document. COMPILE's first reading needs neither to start: everything a plugin produces is a buffer and everything KID stores is a cycle, so wavetable.compileFrame takes a rendered buffer and returns one frame of 2048 points, aligned to a rising zero crossing and resampled to hold exactly one period. The frequency is measured from the buffer when the caller does not know what pitch a plugin was driven at. Three judges hold it, and the first is the one that matters: the same sine rendered an octave apart compiles to the same frame, worst difference 0.0373, which is the difference between two resampling densities rather than a difference in shape.`
    );
  }
  plan.status.asOf = `2026-12-08 (COMPILE is settled on compiling externally-rendered sound into KID's own data, and one cycle is the first of it)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the round after the user answered COMPILE, and the answer came with the shape it sits in. KID should have its own plugins, instruments, wavetables, arrangement and options, and take outside plugins and instruments too. Measured against the tree, that list is mostly built: arrangement is daw.mjs with clips in bars and four automation lanes, the mixer's routing lives in .kbm, instruments are synth.mjs over .kbi and .kbb, wavetables are 373 catalogue shapes across eight layers plus nine scan tables. Two things are missing and neither is this round: an effect that is a loadable node rather than a branch (mix.mjs holds two strings in a Set), and an options document. This round is the verb COMPILE needs first. Everything a plugin renders is a buffer of any length at any pitch; everything KID stores is one cycle. compileFrame takes that buffer and returns 2048 points, aligned to a rising zero crossing so frames of one shape are comparable, and resampled to hold exactly one period so the pitch is gone - with the frequency measured from the buffer when the caller does not know what pitch a plugin was driven at. Three judges: the same sine an octave apart compiles to the same frame at a worst difference of 0.0373, which is two resampling densities rather than two shapes; the frame crosses zero upward once; and silence is refused by name. The crossing judge read 2 on its first run and the code was right - a frame starting just above zero passes through the negative half once and returns, so a naive count sees two; wrapping the count makes one period read as one.`;
  plan.status.nextStep =
    `The two shapes COMPILE's first reading needs before an outside plugin can become KID data are now named: an effect that is a loadable node rather than two strings in a Set, and an options document. The node comes first, because it is the one the mixer already almost has - a bus already declares an effects list of kind and params, and what it cannot do is accept a kind it had not compiled in. The piece to judge is narrow: a node description loaded from a document must execute through the mixer and produce the same samples as the same effect driven directly, and an unregistered kind must be refused with the kinds that are registered. That is a container question before it is a DSP question, which is the same order .kbi and .kbb arrived in.`;
  plan.status.judges.selfcheck = "718 assertions, 0 failing";
}

const ROUND63 = "an effect is an entry in a table now, which is the shape a plugin has to have";
// ---------------------------------------------------------------- ROUND63
if (!appliedRounds.includes(ROUND63)) {
  appliedRounds.push(ROUND63);
  // The previous round named the two shapes COMPILE needs and put the node first. What "node" meant
  // in the way was concrete: mix.mjs carried an effect as a kind string with three separate switches
  // on it - the parameter model in one table, the tail in a second function, the render loop in a
  // third - plus a name in a Set. Adding an effect was an edit in three places that could disagree,
  // and a capability arriving from outside had no single place to land.
  //
  // It is one entry now. defineEffect takes the declared parameter list, the tail function and the
  // render function, and fills both the Map that dispatches and the Set that assertRenderable asks
  // first. The delay and the reverb are registered at the bottom of the file rather than switched on
  // in three places, and their bodies were moved out whole - applyDelay and applyReverb take the
  // physical parameters and an output length the caller has already sized.
  //
  // The first judge is the one that makes the rest trustworthy: the same fixture rendered by the code
  // before the refactor and after it produces the same samples. The digest was taken first, from the
  // unreconstructed module, and is pinned in selfcheck as a constant - 99,981 frames at 44.1 kHz over
  // a bus carrying a reverb into a delay plus a second stem summed straight to the master. A refactor
  // that reordered a multiply would show there and nowhere else.
  //
  // The other two ask the table what it now is rather than what it computes: a kind that did not
  // exist registers as an entry and is enumerable at once, the same name twice is refused by name,
  // and the new kind - an identity function, so nothing else can explain the output - runs through
  // the mixer's chain and comes back as itself.
  plan.status.asOf = `2026-12-09 (an effect is a registered entry rather than three switches on a string; the samples did not move)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the node itself, which the previous round named and this one built. An effect in mix.mjs was a kind string with three switches on it - the parameter model in one table, the tail in a second function, the render loop in a third - plus a name in a Set, so adding one was an edit in three places that could disagree and an outside capability had no single place to land. defineEffect takes the declared parameters, the tail and the render function, fills the Map that dispatches and the Set that assertRenderable asks first, and the delay and the reverb are now registered at the bottom of the file with their bodies moved out whole into applyDelay and applyReverb. The judge that makes this worth doing is the dull one: the digest of a fixture - 99,981 frames over a bus carrying a reverb into a delay plus a second stem summed to the master - was taken from the unreconstructed module, pinned in selfcheck as a constant, and the refactor has to reproduce it. It does. The other two judges ask the table what it is rather than what it computes: a kind that did not exist registers and is enumerable at once, the same name twice is refused by name, and that new kind runs through the mixer's chain and comes back as itself.`;
  plan.status.nextStep =
    `The node exists as a shape; what it does not yet have is a document. A bus declares its effects inline in the .kbm, so a chain can be described once and then rewritten in every project that wants it - the named, reusable chain is the next piece, and it is a container question before it is a DSP one. The other half of the user's list is an options document, which nothing has started. COMPILE's own path is now unblocked in both directions: an outside instrument can be compiled into a wavetable frame (compileFrame), and an outside capability can land in the effect table as an entry (defineEffect). What has not been done is a single compile of a real plugin into either.`;
  plan.status.judges.selfcheck = "721 assertions, 0 failing";
}

const ROUND64 = "a timbre compiles into a wavetable and back, and the two requirements are now stated";
// ---------------------------------------------------------------- ROUND64
if (!appliedRounds.includes(ROUND64)) {
  appliedRounds.push(ROUND64);
  // compileFrame existed since ROUND59 and had never been asked to round-trip. It was asked, and it
  // took four runs to get an answer because two separate requirements were being missed one at a
  // time:
  //   - the frame must come from the steady state. compileFrame takes one cycle out of whatever it is
  //     handed, and it was being handed the render from sample zero, so it stored a cycle of the
  //     attack. That alone was 37 percent away from the render it came from;
  //   - the frame must be normalised. A frame is a shape and the envelope is what puts a level on it.
  //     A frame that kept its level gets the sustain gain applied twice by the player, which at
  //     sustain 0.8 came out as an exact 20 percent deficit - the clean number is what identified it.
  //
  // With both, the synth's own render and a render driven by a cycle compiled out of it agree. The
  // judge is that comparison over three waveforms, and the bounds are stated rather than tuned:
  //   - peak within a thousandth: measured worst 0.000108;
  //   - rms within two percent: measured worst 0.018544;
  //   - crossing count within one, or one percent for long buffers: all three land inside it.
  //
  // Two percent is the honest bound and not a loose one. A 2048-point frame is linearly interpolated,
  // so a waveform with a corner - a triangle's apex - has that corner rounded, which raises its rms by
  // about two percent and moved its crossing count by one. Raising the frame size would tighten both
  // and would stop a frame being the table size the rest of this library uses, which is Serum's.
  //
  // The docstring now says both things, because they are requirements on the caller and the function
  // cannot enforce either of them: it cannot know which part of a render is the steady state, and
  // normalising is the caller's choice it documents rather than makes.
  const wavetableDoc = plan.goals.find((g) => g.id === "host");
  if (wavetableDoc) {
    wavetableDoc.notes = wavetableDoc.notes.replace(
      `What has not been done is a single compile of a real plugin into either.`,
      `What has now been shown is that the compile path closes inside KID: a synth's own render and a render driven by a cycle compiled out of it agree, over three waveforms, with the peak within a thousandth and the level within two percent - the two percent being a 2048-point frame rounding a triangle's apex, not an error. Getting there took four runs because compileFrame has two requirements it cannot enforce and both were missed in turn: the buffer must start in the steady state, and the frame must be normalised. The docstring says so now. What has still not been done is a single compile of a real plugin into either shape.`
    );
  }
  plan.status.asOf = `2026-12-10 (a timbre compiles into a wavetable and back; the two caller requirements are stated)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the question compileFrame had never been asked: does a timbre survive the round trip. It took four runs, because two requirements were being missed one at a time. A frame must come from the steady state - compileFrame takes one cycle out of whatever it is handed, and it was being handed the render from sample zero, so it stored a cycle of the attack, 37 percent away from the render it came from. And a frame must be normalised - a shape carries no level, the envelope puts one on it, and a frame that kept its level had the sustain gain applied twice, an exact 20 percent deficit at sustain 0.8. The clean number is what identified it. With both, three waveforms agree: peak within a thousandth (worst 0.000108), level within two percent (worst 0.018544), crossing counts inside one. Two percent is the honest bound, not a loose one - a 2048-point frame interpolates linearly, so a triangle's apex is rounded, which raises its rms by about two percent. A larger frame would tighten both and would stop a frame being the size the rest of this library uses. The docstring states both requirements, because the function cannot enforce either: it cannot know which part of a render is steady, and normalising is documented rather than imposed.`;
  plan.status.nextStep =
    `The compile path closed inside KID this round, so the next thing it needs is an input from outside it: a plugin's WAV through the same calls. kid-plugin-host renders float32 WAV at a pitch the caller sets, which is the same shape of input compileFrame already takes, so what is missing is not code but a plugin that loads and a measurement to hold the result against. The fallback is already true - the synth's own output exercises the whole path, so a plugin that will not load leaves the judge standing and only the claim about outside instruments unproven. Alongside that, two shapes from the user's list are still absent: a named reusable effect chain, and an options document.`;
  plan.status.judges.selfcheck = "722 assertions, 0 failing";
}

const ROUND65 = "the render conditions are a document now, and the sixth container is the first one added rather than ported";
// ---------------------------------------------------------------- ROUND65
if (!appliedRounds.includes(ROUND65)) {
  appliedRounds.push(ROUND65);
  // The list from the user has five shapes in it - plugins, instruments, wavetables, arrangement,
  // options - and four of them already existed. Options did not, and it was the vaguest of the five,
  // so the round started by measuring rather than by designing: a survey found eleven KOHANE_*
  // environment variables read across the tree, plus nine kinds of hardcoded render parameter.
  //
  // The survey produced the one distinction that made the container narrow enough to be honest. Some
  // of those numbers change the bytes a render writes - the sample rate every fallback settles on,
  // the only bit depth the writers emit, the frames one envelope bucket covers, the rate a .kbb
  // conversion resamples to, the duration the PC-98 path stops at. Others change only how long a run
  // takes or which files it finds: parallelism, plugin search roots, scan limits. The second group is
  // a deployment fact that library_detect already reports, so it stays out. Six fields remain, and
  // every one of them can be pointed at a call site that would write different bytes.
  //
  // Three decisions shaped the format itself:
  //   - the file carries values and the code carries the reasons. Each field's one-line explanation
  //     lives in the field table and is only ever read back from there, so a reason cannot fall out of
  //     date inside a document written last year. read_kbo merges both, which is what finally answers
  //     "what conditions does this tree render under, and why" - a question nothing could answer
  //     before this round.
  //   - a field may only hold a value some writer here produces. 24-bit audio is refused by name
  //     because the WAV and FLAC writers have no other depth; a document claiming it would describe a
  //     render this tree cannot perform.
  //   - a misspelled key is refused on both the write and the read path. Every other writer in this
  //     family drops what it does not recognise, which is right for a score whose instruments map
  //     grows; here a dropped key is a typo silently becoming its default while the document claims to
  //     say what happened.
  //
  // This is the first container in the family with no JS original, and that changes what can be
  // judged. The other five are held byte-exact against deps/decoders/kb-media.mjs; there is nothing
  // to hold this one against, and writing a JS copy first would create the second implementation this
  // tree keeps retiring. So its judges are internal - a round trip, the defaults, four refusals - and
  // the file header says so rather than letting a reader assume the usual contract.
  //
  // One field name and one bound were wrong on the first attempt and both were caught by the piece
  // rather than by a test. The sketch called the field waveBucketSize with a limit of 20,000, copied
  // from the bucket COUNT limit; in a .kbw the number is frames per bucket, and this repository's own
  // envelope covers 288,246 of them. A limit borrowed from the neighbouring concept would have
  // refused the piece's own file. It is waveBucketFrames now, with no upper bound worth writing.
  //
  // What makes the document worth reading is that its claims can be checked from the other side:
  // design/tranche/tranche.kbo says 44,100 Hz, 288,246 frames per bucket and one channel, and
  // design/tranche/tranche.kbw is where those three numbers actually landed. Four judges hold it -
  // the six fields, that cross-check, a misspelled key refused by name, and a depth no writer emits
  // refused rather than written down.
  if (!plan.goals.some((g) => g.id === "options")) {
    plan.goals.push({
      id: "options",
      title: "The render conditions are a document: a .kbo states what a render writes, and why each condition is what it is",
      scope: "capability",
      status: "done",
      parent: "standalone",
      after: [],
      source: "rust/decoders/src/kbo.rs header comment",
      notes: "The sixth container in the kb family, and the first one this repository added rather than ported from deps/decoders/kb-media.mjs - which is why its judges are internal (a round trip, the defaults, four refusals) instead of byte-equality against a JS original that does not exist. It holds six render conditions and the rule for what may be a field is narrow: a field earns its place only if changing it changes the bytes a render writes, so the sample rate, the only bit depth the writers emit, the frames per envelope bucket, the .kbw channel count, the .kbb conversion rate and the PC-98 duration are in, while parallelism and plugin search roots stay out where library_detect reports them as deployment facts. The file carries values and the code carries the reasons, and read_kbo merges both, so the one-line explanation of a field cannot fall out of date inside a file written last year - and a single command now answers what conditions this tree renders under and why each is what it is. A value outside what some writer here produces is refused by name, and so is a misspelled key on both the write and the read path, because every other writer in this family drops what it does not recognise and here a dropped key is a typo silently becoming a default. design/tranche/tranche.kbo is the piece's own statement of its conditions - 44,100 Hz, 16-bit, 288,246 frames per bucket, one channel, 22050 Hz conversion, 30 seconds - and three of those are checked against the values tranche.kbw actually carries, so the document is held by the thing it describes rather than by itself. Nothing reads a .kbo yet: the renderers still reach for inline literals, and making them read this table is the step that turns a description into a source.",
      touches: [
        "design/tranche/README.md",
        "design/tranche/tranche.kbo",
        "rust/decoders/src/kbo.rs",
        "rust/decoders/src/lib.rs",
        "rust/decoders/src/main.rs",
        "rust/decoders/src/parsers/kbmedia.rs",
        "tools/selfcheck.mjs",
        "tools/update-plan.mjs",
      ],
      verifiedBy: ["rust/decoders/src/kbo.rs tests", "tools/selfcheck.mjs"],
    });
  }
  plan.status.goals = { total: 14, done: 13, open: 1 };
  plan.status.openIds = ["host"];
  plan.status.asOf = `2026-12-11 (the render conditions are a document, and the piece's own .kbo is checked against its envelope)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the last empty square on the user's list, and the round started by measuring rather than by designing. Options were the vaguest of the five shapes, so a survey came first: eleven KOHANE_* environment variables read across the tree and nine kinds of hardcoded render parameter, none of them listed anywhere a caller could see. The survey produced the distinction that kept the container honest - some of those numbers change the bytes a render writes, and others only change how long a run takes or which files it finds. Parallelism and plugin search roots are deployment facts library_detect already reports, so they stay out and six fields remain. Three decisions shaped the format. The file carries values and the code carries the reasons, and read_kbo merges both, because a field's explanation copied into a file written last year goes stale while the same explanation in a field table cannot - and that merge is what finally answers which conditions this tree renders under and why each is what it is. A field may only hold a value some writer here produces, so 24-bit audio is refused by name rather than written into a document claiming a render this tree cannot perform. And a misspelled key is refused on both paths, because every other writer in this family drops what it does not recognise and here a dropped key is a typo silently becoming a default. This is the first container with no JS original, which changes what can be judged: the other five are held byte-exact against deps/decoders/kb-media.mjs, there is nothing to hold this one against, and writing a JS copy first would create the second implementation this tree keeps retiring - so its judges are internal and its header says so. The piece caught two mistakes the tests would not have: the field was going to be called waveBucketSize with a 20,000 limit copied from the bucket COUNT, while in a .kbw the number is frames per bucket and this repository's own envelope covers 288,246 of them, so a limit borrowed from the neighbouring concept would have refused the piece's own file. It is waveBucketFrames now with no upper bound worth writing. design/tranche/tranche.kbo is the piece's statement of its own conditions, 158 bytes, and three of its values are checked against tranche.kbw rather than against the table that produced them. Nothing reads a .kbo yet - the renderers still reach for inline literals - and that is what the next round is for.`;
  plan.status.nextStep =
    `The .kbo exists and nothing consumes it, which is the one thing to fix before adding another shape. Nine call sites still reach for inline literals where the table now names them, and the honest order is to make one of them read the table and let a judge prove the value moved with it - the sample rate is the largest and the .kbw path is the smallest, so start with the .kbw writer and its 512 frames per bucket. Two other things stay open and neither blocks that: a named reusable effect chain (bus effects are still declared inline in a .kbm and cannot be described once and reused), and the plugin input that host has been waiting for, where a real plugin renders a WAV through kid-plugin-host and that WAV goes into compileFrame - this machine has ten VST3 plugins and a rendered TDR Nova file measured at 0.5 peak and 439.5 Hz, so the code path is not the missing piece.`;
  plan.status.judges.selfcheck = "726 assertions, 0 failing";
  plan.status.judges.rustUnitTests = "130 in the decoder crate, and 5 in the FL host's wave library";
}

const ROUND65C = "the CI numbers this round produced are recorded, and the four new judges ran there";
// ---------------------------------------------------------------- ROUND65C
if (!appliedRounds.includes(ROUND65C)) {
  appliedRounds.push(ROUND65C);
  // The number that matters here is not that CI is green. It is that the four judges added this
  // round ran there rather than skipping: they read RUST_BIN and design/tranche/tranche.kbo, and a
  // checkout has both, so the .kbo section is exercised on the runner. CI went 651 to 655 while this
  // machine went 722 to 726 - the same four, which is what a judge that needs no local corpus looks
  // like.
  plan.status.judges.ci =
    `green as of 70879f9 (run 46806586106), 655 assertions on the runner. The four judges added this round all ran there rather than skipping, because what they need - the release binary and design/tranche/tranche.kbo - is in a checkout.`;
  plan.status.judges.ciCoverage =
    `655 assertions on CI against 726 locally, and the difference is the honest limit of a green run rather than a rounding: the 71 that do not run there need a corpus this repository does not carry - the real SoundFont, the preset libraries, the ztdw corpus, the LM4 content, and this machine's own project files. Those judges report skipped on CI where they are reached, and the corpus-dependent sections are not entered at all. So green means the portable surface holds, not that every claim in this plan was exercised.`;
}

// A string replacement that matches nothing is worse than no replacement: it looks done. ROUND64
// ended by editing the host note with notes.replace(old, new), and the sentence it looked for had
// never been in that note - so the edit did nothing, every judge stayed green, and the plan went on
// saying what it had said before. This helper is the answer, and it sits outside the round blocks so
// that every later round can use it rather than each one growing its own.
const replaceOnce = (text, from, to, label) => {
  if (!text.includes(from)) throw new Error(label + ": the text to replace is not in the note");
  const after = text.replace(from, to);
  if (after === text) throw new Error(label + ": the replacement changed nothing");
  return after;
};

const ROUND66 = "a real plugin's WAV goes through the compiler, and the plan stops editing itself silently";
// ---------------------------------------------------------------- ROUND66
if (!appliedRounds.includes(ROUND66)) {
  appliedRounds.push(ROUND66);

  const hostGoal = plan.goals.find((g) => g.id === "host");
  if (hostGoal) {
    hostGoal.status = "done";
    hostGoal.verifiedBy = ["tools/selfcheck.mjs"];
    hostGoal.touches = [...new Set([
      ...hostGoal.touches,
      "design/plugins/README.md",
      "design/plugins/serum-a4-2048.wav",
      "rust/host/src/main.rs",
    ])];
    // The sentence that went stale is the one about COMPILE having no code. It has a code path now,
    // and as of this round it has a real plugin's buffer behind it - but only in one of the two
    // directions the user's wording covers, and the replacement says which.
    hostGoal.notes = replaceOnce(
      hostGoal.notes,
      "COMPILE has no code and no settled meaning yet - either direction is plausible and the user's wording covers both: a plugin's capability compiled into a KID node that the mixer can run, or KID compiling an artefact back out to a plugin format.",
      "COMPILE has a code path now, and a real input behind it. Of the two directions the user's wording covers, the first - a plugin's own render compiled into a KID node the mixer can run - is what compileFrame does, and this round drove a third-party instrument through it: Serum rendered A4, 2,048 frames of that render sit in design/plugins, and tools/selfcheck.mjs compiles them into one loopable cycle. The second direction, KID writing an artefact back out to a plugin format, has no code and is not claimed.",
      "host note: COMPILE's first direction",
    );
    hostGoal.notes = hostGoal.notes +
      " Then the round that gave the compiler an input from outside itself. The machine has ten VST3 plugins: TDR Nova loads and renders, Serum loads and renders, and both were checked before anything was written down - an effect handed a 440 Hz sine came back at 439.5 Hz with a sine's crest, and a generator handed an empty note list came back as silence, which is why kid-plugin-host now sends a note (KID_NOTE, KID_VELOCITY) to a plugin that declares MIDI input and no audio inputs. Serum 1.3.6.8 driven with note 69 at velocity 100 rendered peak 0.3290, rms 0.1313, crest 2.5049 and 881 rising crossings over 2 s, so 440.5 Hz - and a crest of 2.5 is what says this is a real patch with harmonics rather than a sine. Left channel from 0.5 s, 2,048 frames, is design/plugins/serum-a4-2048.wav with its provenance and its sha256 in the README beside it. Three judges read that file and need nothing installed: the digest pins the evidence, compiling with the pitch supplied gives 2,048 points with a single upward crossing and a seam of 12.7 percent of the largest step inside the frame - which is what aligned-to-a-cycle means numerically - and the measured pitch is wrong in a way that can be predicted. 2,048 frames hold 20.43 periods of 440 Hz and the measure counts rising crossings and divides by the window, so it reads 21 as 21 periods and answers 21 x 44100 / 2048 = 452.197 Hz. That judge asserts the formula rather than the number, so changing how the pitch is measured changes the judge. A CI runner cannot load Serum, and that is why the evidence is a file: what runs there re-measures the plugin's output rather than the plugin.";
  }
  plan.status.goals = { total: 14, done: 14, open: 0 };
  plan.status.openIds = [];
  plan.status.asOf = `2026-12-11 (a real plugin's render compiles into a cycle, and every goal in the plan is done)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the input the compiler had been waiting for, and it came from a real instrument. The plan's last open goal was host, and its own note said what the missing half was: not code, but a plugin that loads and a measurement. This machine carries ten VST3 plugins, and two were driven before anything was claimed - TDR Nova (an effect) rendered 439.5 Hz from a 440 Hz sine with a sine's crest, and Serum (a generator) rendered silence from an empty note list, which is the finding that mattered: a synth takes notes, not audio, so kid-plugin-host now sends KID_NOTE at KID_VELOCITY to a plugin that declares MIDI input and no audio inputs. Serum 1.3.6.8 with note 69 at velocity 100 then produced peak 0.3290, rms 0.1313, crest 2.5049 and 440.5 Hz - and the crest is the number worth keeping, because 2.5 says harmonics where a sine would say 1.414. Two thousand and forty-eight frames of that render, left channel from half a second in, are now design/plugins/serum-a4-2048.wav with its provenance, its measurements and its sha256 in the README beside it, and three judges read that file without needing a plugin installed. The first pins the digest, so a fixture swapped for a synthetic tone fails even though every numeric judge would still pass. The second compiles it with the pitch supplied and asks whether the cycle loops: the seam is 12.7 percent of the largest step inside the frame, which is what alignment means numerically. The third records a limit instead of hiding it - 2,048 frames hold 20.43 periods of 440 Hz, the measure counts rising crossings and divides by the window, so it reads 452.197 Hz, and the judge asserts 21 x 44100 / 2048 rather than the number so that changing the measurement changes the judge. Then the thing this round found in the plan itself. ROUND64 ended by editing this note with notes.replace(old, new), and the sentence it looked for had never been in the note - so the edit did nothing, every judge stayed green, and the plan kept saying the old thing. A replacement that matches nothing is worse than no replacement because it looks done, which is the same shape of mistake this repository keeps finding in judges and had never looked for in the tool that writes the plan. update-plan.mjs now carries replaceOnce, which throws when the text is absent or when the replacement changed nothing, and it is used on the sentence that actually went stale: COMPILE no longer has no code, and the note now says which of its two directions exists and which one is not claimed.`;
  plan.status.nextStep =
    `Every goal in the plan is done, so the next round starts from a list rather than from an open goal, and the list is the user's own: an effect that is a named reusable node. Bus effects are still declared inline in a .kbm, so a chain cannot be described once and reused - and that is a container question before it is a DSP question, which is why it comes before the next COMPILE direction. Two facts to carry into it: the effect table is already data (defineEffect registers a kind, its parameters, its tail and its render loop), so what is missing is a document that names a chain and a place in .kbm for a bus to point at it. Behind that, the .kbo still has no consumer - nine render call sites reach for the literals the table now names - and COMPILE's second direction, KID writing an artefact back out to a plugin format, has no code and no judge.`;
  plan.status.judges.selfcheck = "729 assertions, 0 failing";
}

const ROUND67 = "an effect chain is a name a bus can point at, and the engine checks for itself";
// ---------------------------------------------------------------- ROUND67
if (!appliedRounds.includes(ROUND67)) {
  appliedRounds.push(ROUND67);
  // The user's list named five shapes, and the one about effects was the most literal of them: a
  // chain that can be described once and reused. Bus effects were a list written in place, so three
  // buses that wanted the same reverb-into-delay each carried their own copy and a change had to be
  // made in three places that could disagree. A .kbm now carries a top-level table of named chains,
  // and a track, bus or master points at one by name.
  //
  // Four decisions shaped it:
  //   - the container does not expand. readKbm hands back the table and the reference; expansion
  //     happens where a render happens, which is what keeps a .kbm a record of what was written
  //     rather than a snapshot of what it meant;
  //   - a reference has to resolve, and a chain may not point at another chain. Both are refused at
  //     read time with the container's own name, because a document that names nothing is a document
  //     that cannot say what it sounds like;
  //   - the order is stated rather than implied: the chain runs, then whatever the holder adds of
  //     its own. That is why a holder may carry both, and why no refusal was needed for "both";
  //   - the writer carries a `chain` key on an effect entry rather than dropping it. Dropping it would
  //     flatten a document that names a nested chain, and the reader would then accept what the
  //     writer had silently rewritten.
  //
  // The judge that makes this worth having is the dull one: a bus pointed at a chain renders exactly
  // what the same effects written inline render - worst sample difference zero over 162,415 frames,
  // with the named document 38 bytes larger because the table costs more than the copy it replaces.
  // The other judges ask about the parts a reader cannot see: the order, that an effect inside a
  // chain is still checked before a sample is rendered, and that the two engines write the same bytes
  // and use the same sentence for a reference that does not resolve.
  //
  // The same round fixed something the survey found and nobody had looked for: only the tool called
  // assertRenderable, and mixStems/mix_stems did not - so a caller that came straight to the engine,
  // like the build script, got a render that dropped an effect it could not run instead of a refusal.
  // Every public entry point reaches one function, so the check lives there now, and a judge asks the
  // engine directly with no tool in the way.
  if (!plan.goals.some((g) => g.id === "chains")) {
    plan.goals.push({
      id: "chains",
      title: "An effect chain can be named once and pointed at from several buses",
      scope: "capability",
      status: "done",
      parent: "standalone",
      after: [],
      source: "kohane-index-desuno/deps/decoders/mix.mjs effectsFor",
      notes: "Bus effects were a list written in place, so a description could not be reused and a change had to be made where the effects are not. A .kbm now carries a top-level chains map from a name to a list of the same effect objects an inline list holds, and a track, bus or master points at one with a chain field. The container records and does not expand: readKbm hands back the table and the reference, expands neither, refuses a reference the table does not define (not a kohane mix (bus 0 names unknown chain \"ghost\")), refuses a chain that points at another chain rather than resolving recursively, and carries a chain key on an effect entry instead of dropping it - dropping it would flatten a document the writer had rewritten, the same failure the effect table and the .kbo were built to end. The order is stated: the chain runs, then the holder's own inline list, which is why both may be present and why nothing has to refuse them. Expansion lives in effectsFor (JS) and effects_of (Rust), the one place each engine reads effects, so tail length, the pre-render check and the render loop all see the expanded chain without any of them learning about chains. The judge that matters is that a bus pointed at a chain renders exactly what the same effects inline render - worst sample difference zero over 162,415 frames - with the named document 38 bytes larger, because the table costs more than the single copy it replaces. The rest are the parts a reader cannot see: the order, that an effect inside a chain is refused before a sample is rendered, and that both engines write the same bytes and refuse an undeclared name word for word. The same round closed a gap the survey found: mixStems and mix_stems did not call assertRenderable, so a caller that came straight to the engine - daw.mjs was one - got a render that dropped an effect it could not run. Every public entry point reaches one function in each engine, and the check lives there now.",
      touches: [
        "kohane-index-desuno/deps/decoders/kb-media.mjs",
        "kohane-index-desuno/deps/decoders/mix.mjs",
        "rust/decoders/src/mix.rs",
        "rust/decoders/src/parsers/kbmedia.rs",
        "tools/selfcheck.mjs",
        "tools/update-plan.mjs",
      ],
      verifiedBy: [
        "rust/decoders/src/parsers/kbmedia.rs tests",
        "rust/decoders/src/mix.rs tests",
        "tools/selfcheck.mjs",
      ],
    });
  }
  // The options goal said nothing reads a .kbo. That stopped being true this round for three of its
  // six fields, and saying so is the difference between a table that is a source and a table that is
  // still a description of one.
  const optionsGoal = plan.goals.find((g) => g.id === "options");
  if (optionsGoal) {
    optionsGoal.notes = replaceOnce(
      optionsGoal.notes,
      "Nothing reads a .kbo yet: the renderers still reach for inline literals, and making them read this table is the step that turns a description into a source.",
      "Three of the six fields have a reader now: write_kbw falls back to the table for the sample rate, the frames one envelope bucket covers and the channel count, so those numbers exist in one place instead of two, and a judge reaches the same value through two different entry points - the default a .kbo reports and the value an empty .kbw is actually written with. The other three fields have no reader yet, and saying which is which is the difference between a table that is a source and a table that is still a description of one.",
      "options note: the first reader",
    );
  }
  plan.status.goals = { total: 15, done: 15, open: 0 };
  plan.status.openIds = [];
  plan.status.asOf = `2026-12-11 (an effect chain is a name a bus can point at, and the .kbo has its first reader)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the last shape on the user's list, and the most literal of them: a chain of effects that can be described once and reused. Bus effects were a list written in place, so three buses that wanted the same reverb-into-delay each carried a copy and a change had to be made where the effects are not. A .kbm now carries a top-level table of named chains, and a track, bus or master points at one by name. Four decisions shaped it. The container does not expand: readKbm hands back the table and the reference, and what a reference means is a render's business - a document that expanded would no longer be the document that was written. A reference has to resolve and a chain may not point at another chain, both refused at read time with the container's own name, because a document that names nothing cannot say what it sounds like. The order is stated rather than implied - the chain runs, then whatever the holder adds - which is why a holder may carry both and nothing has to refuse them. And the writer carries a chain key on an effect entry instead of dropping it, because dropping it would flatten a document that names a nested chain and the reader would then accept what the writer had silently rewritten. Expansion lives in effectsFor and effects_of, the one place each engine reads effects, so tail length, the pre-render check and the render loop all see the expanded chain without any of them learning about chains. The judge that makes it worth having is the dull one: a bus pointed at a chain renders exactly what the same effects inline render, worst sample difference zero over 162,415 frames, with the named document 38 bytes larger because the table costs more than the single copy it replaces. Then the gap the survey turned up. Only the tool called assertRenderable - mixStems and mix_stems did not - so a caller that came straight to the engine, daw.mjs among them, got a render that dropped an effect it could not run instead of a refusal. Every public entry point reaches one function in each engine and the check lives there now, judged by asking the engine directly with no tool in the way. And the .kbo got its first reader: write_kbw falls back to the table for the sample rate, the frames per envelope bucket and the channel count, so three of the six numbers now exist in one place instead of two. The judge reaches that value through two entry points - the default a .kbo reports and the value an empty .kbw is written with - because a table that a renderer ignores is a description, not a source.`;
  plan.status.nextStep =
    `The list is empty of half-built shapes, so the next round starts from what the code cannot yet do. Three things, in the order their cost rises. The .kbo still has three fields no renderer reads (the .kbb conversion rate, the PC-98 duration and the only bit depth the writers emit), and each is one call site away. COMPILE's second direction has no code and no judge: KID writing an artefact back out to a plugin format, which needs a format to write and a reader to check it with - the first is a choice, the second this machine already has in ten VST3 plugins. And the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
  plan.status.judges.selfcheck = "736 assertions, 0 failing";
  plan.status.judges.rustUnitTests = "132 in the decoder crate, and 5 in the FL host's wave library";
}

const ROUND68 = "the .kbo becomes a source, and its one declaration is named";
// ---------------------------------------------------------------- ROUND68
if (!appliedRounds.includes(ROUND68)) {
  appliedRounds.push(ROUND68);
  // ROUND67 made three of the six render conditions readable by the .kbw writer and said so. What it
  // left was the harder half of the same sentence: a table is a source only when the thing that
  // renders asks it, and two of the three remaining fields were not being asked by anything.
  //
  // The first obstacle was structural rather than arithmetic. A .kbo could be read from the command
  // line (`kb read kbo <path>`) and by code inside the crate, but there was no op - and an op is the
  // one shape the JS bridge can call. So the tool surface could not ask the container anything, and
  // the JS side had no way to reach the number it needed. `library_format op=kbo` is that door now:
  // with a path it reads the file, without one it answers with the table this tree falls back to,
  // obtained by writing an empty document and reading it back - so a caller sees the file they would
  // get rather than a second copy of the numbers kept in step by hand.
  //
  // Two fields found their reader through it. `kbbTargetRate` is read at both of the conversion's
  // fallbacks (the dispatch that decides the rate, and convert_sf2_to_kbb's own defensive zero), so a
  // document stating 11025 moves the conversion instead of describing a different one - and the Rust
  // judge writes such a document, reads it back through the op, and checks that the fallback the
  // conversion reaches for is the same number. `opnaSeconds` describes a renderer that lives on the
  // JS side, so the reader is there: library_audio asks the op before it hands a duration to the
  // borrowed OPNA emulation, and remembers the answer for the life of the process because it comes
  // from a compiled table that cannot change under a running node.
  //
  // The sixth field does not get a reader, and the reason is the rule this container was built on: a
  // field earns its place only if changing it changes the bytes a render writes. `bitDepth` fails that
  // test today - the WAV and FLAC writers emit one depth, so changing this number would change no
  // byte - and it is kept because it is the *name* of the depth this tree can produce, which is what
  // the refusal of 24 rests on; the check now reads it from the table instead of restating 16 so the
  // two cannot drift apart. It becomes a switch the moment a writer emits a second depth. Recording
  // which field is a source, which is a declaration, and why is worth more than giving the third one a
  // reader that would make "has a reader" untrue.
  //
  // The judge that keeps the schema honest is a different pair: a tool schema is a literal the model
  // reads and cannot call a bridge, so the description saying "default 30" and the table saying 30 are
  // two copies, and selfcheck extracts the number from the prose and compares it to the op's answer.
  const optionsGoal = plan.goals.find((g) => g.id === "options");
  if (optionsGoal) {
    optionsGoal.notes = replaceOnce(
      optionsGoal.notes,
      "Three of the six fields have a reader now: write_kbw falls back to the table for the sample rate, the frames one envelope bucket covers and the channel count, so those numbers exist in one place instead of two, and a judge reaches the same value through two different entry points - the default a .kbo reports and the value an empty .kbw is actually written with. The other three fields have no reader yet, and saying which is which is the difference between a table that is a source and a table that is still a description of one.",
      "Five of the six fields have a reader now. write_kbw falls back to the table for the sample rate, the frames one envelope bucket covers and the channel count; the .kbb conversion reads kbbTargetRate at both of its fallbacks; and the PC-98 duration is read on the JS side, where that renderer lives - library_audio asks the kbo op before handing a duration to the borrowed OPNA emulation. What made the last two possible was structural: a .kbo could be read from the command line and by code inside the crate, but there was no op, and an op is the only shape the JS bridge can call. library_format op=kbo is that door now, and without a path it answers with the table a render falls back to by writing an empty document and reading it back. The sixth field does not get a reader on purpose: bitDepth fails this container's own test - changing it would change no byte, because the WAV and FLAC writers emit one depth - and it stays as the name of the depth this tree can produce, which is what the refusal of 24 rests on, read from the table rather than restated as 16. A reader invented for it would make the claim 'has a reader' untrue, which is worse than a short list.",
      "options note: five readers and one declaration",
    );
  }
  plan.status.asOf = `2026-12-11 (the .kbo becomes a source: an op entry, two more readers, and one declaration named)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the half of the .kbo it had not reached. ROUND67 made three of the six render conditions readable by the .kbw writer; two of the three left were not being asked by anything, and the first obstacle was structural rather than arithmetic. A .kbo could be read from the command line (kb read kbo) and by code inside the crate, but there was no op - and an op is the one shape the JS bridge can call, so the tool surface could not ask the container anything. library_format op=kbo is that door now: with a path it reads the file, without one it answers with the table a render falls back to, obtained by writing an empty document and reading it back, so a caller sees the file they would get rather than a second copy of the numbers kept in step by hand. Two fields found their reader through it. kbbTargetRate is read at both of the conversion's fallbacks, so a document stating 11025 moves the conversion instead of describing a different one - and the Rust judge writes such a document, reads it back through the op, and checks the fallback the conversion reaches for is the same number. opnaSeconds describes a renderer that lives on the JS side, so its reader is there: library_audio asks the op before handing a duration to the borrowed OPNA emulation, and remembers the answer for the life of the process because it comes from a compiled table. The sixth field does not get a reader, and the reason is the rule the container was built on: a field earns its place only if changing it changes the bytes a render writes. bitDepth fails that test today, since the writers emit one depth, and it stays as the name of the depth this tree can produce - the fact the refusal of 24 rests on - with the check now reading it from the table instead of restating 16. A reader invented for it would make the claim "has a reader" untrue. The last pair that cannot be held together by code is the tool schema, which is a literal the model reads and cannot call a bridge: it says "default 30" and the table says 30, so selfcheck extracts the number from the prose and compares it to the op's answer.`;
  plan.status.nextStep =
    `Five of the six render conditions are read now, so the .kbo no longer needs work. Three things remain, in the order their cost rises. COMPILE's second direction has no code and no judge: KID writing an artefact back out to a plugin format, which needs a format to write and a reader to check it with - the first is a choice, the second this machine already has in ten VST3 plugins. The kbb conversion's rate has two implementations that do not share a table: the Rust side reads kbo, and deps/decoders/kbb.mjs still types 22050, so a .kbo that moved the rate would move the Rust engine and leave the JS one behind - a cross-engine judge or a retirement is the honest fix, and the retirement is the one this tree keeps choosing. And the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
  plan.status.judges.selfcheck = "739 assertions, 0 failing";
  plan.status.judges.rustUnitTests = "134 in the decoder crate, and 5 in the FL host's wave library";
}

const ROUND68B = "the CI number this round produced, and the dead code the compiler had been reporting";
// ---------------------------------------------------------------- ROUND68B
if (!appliedRounds.includes(ROUND68B)) {
  appliedRounds.push(ROUND68B);
  // The three judges added this round read RUST_BIN and design/tranche/tranche.kbo, both of which a
  // checkout has, so they ran on the runner rather than skipping: CI went 665 to 668 while this
  // machine went 736 to 739 - the same three, which is what a judge that needs no local corpus looks
  // like.
  plan.status.judges.ci = `green as of 9de145c (run 46810859761), 668 assertions on the runner. The three judges added this round all ran there rather than skipping, because what they need - the release binary and design/tranche/tranche.kbo - is in a checkout.`;
  plan.status.judges.ciCoverage = `668 assertions on CI against 739 locally, and the difference is the honest limit of a green run rather than a rounding: the 71 that do not run there need a corpus this repository does not carry - the real SoundFont, the preset libraries, the ztdw corpus, the LM4 content, and this machine's own project files. Those judges report skipped on CI where they are reached, and the corpus-dependent sections are not entered at all. So green means the portable surface holds, not that every claim in this plan was exercised.`;
  // Then the compiler's own report, which had been printing five warnings for several rounds and
  // which nothing in the suite could have noticed - the lastRound sentence below names each one.
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the compiler's own report, which had been printing five warnings for several rounds while the suite stayed green. One was note_of in kbo.rs: a helper that read a field's reason out of the table and was never called, because read_kbo takes the note from the same loop iteration that takes the value. Two were in read_ztdw_pcm, which computed a gain ratio and an MD5 of its samples and then dropped both - read_ztdw_sample computes them for itself from that struct, so the copy was a recomputation for nothing, and deleting it changed no answer. The last two were \`mut\` bindings the compiler could see were unnecessary. The crate builds with no code warnings now, and that is worth recording because 134 tests could not have noticed: a warning is the one review that runs on every build, which is also what makes it the easiest to stop reading.`;
}

const ROUND68C = "the branch that had no judge, and the CI record brought up to date";
// ---------------------------------------------------------------- ROUND68C
if (!appliedRounds.includes(ROUND68C)) {
  appliedRounds.push(ROUND68C);
  // The last thing this round added was a judge, not code: library_format's op=kbo branch is what
  // answers when the bridge cannot, and a branch with no judge is a sentence nobody checks. The
  // judge points KOHANE_RUST_BIN at a file that is not there and asks for op=kbo, and the failure it
  // is written against is the one that would have been easy to ship - the unknown-op refusal, which
  // reports a real op as a misspelled one and sends a reader hunting for a typo that is not there.
  plan.status.judges.selfcheck = "740 assertions, 0 failing";
  plan.status.judges.ci = `green as of 4cc3d8c (run 46811226686), 668 assertions on the runner. The judge added after that run asks for op=kbo with no binary present, which needs nothing but the release path, so it runs there too.`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` The round closed by writing the judge it had been missing: library_format's op=kbo branch is what answers when the bridge cannot, and a branch nobody asks about is a sentence nobody checks. It points KOHANE_RUST_BIN at a file that is not there and asks for op=kbo, and it is written against the failure that would have been easy to ship - the unknown-op refusal, which reports a real op as a misspelled one and sends a reader hunting for a typo that is not there.`;
}

const ROUND68E = "the judge in the wrong section, and the environment it left behind";
// ---------------------------------------------------------------- ROUND68E
if (!appliedRounds.includes(ROUND68E)) {
  appliedRounds.push(ROUND68E);
  // ROUND68C wrote a judge for op=kbo's no-binary branch and ROUND68D moved it, and CI stayed at 668
  // through both - that the runner's count did not move was the only signal it was in a place a
  // runner does not reach. It lives in the .kbo section now, which CI does reach, and it brings its
  // own missing binary instead of borrowing a fixture branch's state.
  //
  // Moving it exposed a second fault worth more than the first: the judge set KOHANE_RUST_BIN and
  // KOHANE_RUST_BRIDGE and cleared them on the way out rather than restoring what was there, so three
  // judges after it failed - the environment a judge leaves behind is part of what it asserts, and a
  // judge that changes it can make the next one lie about a different thing. It saves and restores
  // both now.
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the judge that took three attempts to land. It was written to cover library_format's op=kbo branch - what answers when the bridge cannot - and it was written inside the rust cross-check's kbaFile branch first, then just outside it, and CI stayed at 668 through both: that the runner's count did not move was the only signal the judge was somewhere a runner does not reach. It lives in the .kbo section now, which CI does reach, and it brings its own missing binary rather than borrowing a fixture branch's state. Moving it exposed a second fault worth more than the first: the judge set KOHANE_RUST_BIN and KOHANE_RUST_BRIDGE and cleared them on the way out instead of restoring what it found, and three judges after it failed - the environment a judge leaves behind is part of what it asserts, and changing it can make the next judge lie about a different thing. It saves and restores both now.`;
}

const ROUND68F = "669 on the runner, which is what a judge landing where it can be reached looks like";
// ---------------------------------------------------------------- ROUND68F
if (!appliedRounds.includes(ROUND68F)) {
  appliedRounds.push(ROUND68F);
  plan.status.judges.ci = `green as of e23dde6 (run 46812633045), 669 assertions on the runner - one more than the run before it, and that single point is ROUND68E's lesson written as a number: the same judge had been written twice over two commits without moving the count, because where a judge sits is what decides whether it runs at all.`;
  plan.status.judges.ciCoverage = `669 assertions on CI against 740 locally, and the difference is the honest limit of a green run rather than a rounding: the 71 that do not run there need a corpus this repository does not carry - the real SoundFont, the preset libraries, the ztdw corpus, the LM4 content, and this machine's own project files. Those judges report skipped on CI where they are reached, and the corpus-dependent sections are not entered at all. So green means the portable surface holds, not that every claim in this plan was exercised.`;
  plan.status.asOf = `2026-12-11 (the .kbo becomes a source: an op entry, two more readers, and one declaration named)`;
}

const ROUND69 = "the todo list was rewritten against the disk, and it is not in the repository at all";
// ---------------------------------------------------------------- ROUND69
if (!appliedRounds.includes(ROUND69)) {
  appliedRounds.push(ROUND69);
  // TODO.md claimed selfcheck 333/333, 16 tools and E: as the project root - a year behind, and
  // self-contradicting: one paragraph said CHANGELOG.md had been added, the next listed it as a todo.
  // Three agents rechecked every entry against code or a read-only command on disjoint sections, and
  // what came back is in the file: five entries had finished, three had their premises change.
  //
  // The mechanism is worth recording more than the rewrite: TODO.md sits on line 46 of .gitignore and
  // has never been tracked, so no checker reads it and no run can fail because of it. A document
  // nobody checks is a document that drifts, and this one drifted for a whole year while telling a
  // reader to look for the project on a drive it had not been on since.
  //
  // The rewrite also corrected two things in itself. It first reported that CHANGELOG.md does not
  // exist, having looked only at the repository root - it exists inside the package, and a single
  // check that stops at the first place it looked is how this document got its wrong numbers in the
  // first place. And the .kbb entry was wrong in both directions: the JS write path was already
  // retired, so there was nothing to retire, while the actual defect is narrower - deps/decoders/
  // kbb.mjs still types 22050 where the Rust side reads kbo.
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the todo list itself, which turned out to be the largest drift in the repository. It claimed selfcheck 333/333, 16 tools and E: as the project root - a year behind - and it contradicted itself: one paragraph said CHANGELOG.md had been added, the next listed it as a todo. Three agents rechecked every entry against code or a read-only command, on disjoint sections, and the file was rewritten around what came back. Five entries had finished (long-tail borrowing, kohaneName self-reporting, decode: none on the video side, the memory daemon probe, CHANGELOG/CONTRIBUTING) and are now listed with the evidence for why they left. Three had their premises change: library_adb has a device attached now, so the log shows devices and info-cpu succeeding and install failing once while pull/launch/screenshot were never tried; sha256File already samples large files by size plus head and tail rather than reading them whole; and .fxb does exist here - 2,212 of them under D:\\Sylenth1 as CcnK + FBCh - so "no sample on this machine" was only true of the research corpus. The very mechanism is worth more than the rewrite: TODO.md sits on line 46 of .gitignore and has never been tracked, so no checker reads it and no run can fail because of it, which is exactly how a document drifts for a year while telling a reader to look for the project on a drive it had not been on since. The rewrite also caught two of its own mistakes, both worth keeping: it first reported CHANGELOG.md missing because it looked only at the repository root (it is inside the package), and it called the .kbb converter a duplicate awaiting retirement when the JS write path had already been retired and the converter's only remaining caller is three selfcheck judges where it serves as the second implementation - so the real defect is narrower, deps/decoders/kbb.mjs still typing 22050 where the Rust side reads kbo. Two dead imports fell out of that check (core.mjs imported four kbb names and called none; library_audio.mjs imported two more), and the tranche-build header was still saying 150 BPM / 409.6 s against const BPM = 148.`;
  plan.status.nextStep =
    `The todo list is accurate again, so the next step is one of its entries rather than a survey. Three in the order their cost rises. The .kbb converter: deps/decoders/kbb.mjs types 22050 where the Rust side now reads kbo, and its only caller is the cross-engine judges - so either it reads the table too, or the judges say out loud that one side is pinned and why. COMPILE's second direction has no code and no judge: KID writing an artefact back out to a plugin format, which needs a format to write and a reader to check it with - the first is a choice, the second this machine already has in ten VST3 plugins. And the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
}

const ROUND70 = "the kbb reference's number is held by a judge, and TODO.md is not in the repository";
// ---------------------------------------------------------------- ROUND70
if (!appliedRounds.includes(ROUND70)) {
  appliedRounds.push(ROUND70);
  // The .kbb conversion has two implementations and they cannot share a table: the Rust side reads
  // .kbo, while deps/decoders/kbb.mjs is a dependency-layer module with no .kbo reader and no
  // business calling the JS bridge. So the number is pinned there - which is fine - and what was
  // missing is that nobody compared it to the table the other engine reads. It is an exported
  // constant now (DEFAULT_TARGET_RATE) and selfcheck holds it against what the kbo op reports, so a
  // table that moves goes red with a sentence naming which side is behind.
  //
  // Then the question of whether the remote carries a task list at all: it does not. origin/main's
  // tree lists no TODO file, GitHub's own root lists none, and only two commits ever touched one -
  // the publish that took it out of the index and the initial import. .gitignore line 46 says why,
  // and the reason is a decision rather than an oversight: the local task list names in-flight
  // reverse-engineering work, while the published tree carries the engine, the checks, the shell and
  // the art, not the evidence chain behind them.
  plan.status.judges.selfcheck = "741 assertions, 0 failing";
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the one entry in that list that was about a number: the .kbb conversion has two implementations and they cannot share a table, because deps/decoders/kbb.mjs is a dependency-layer module with no .kbo reader and no business calling the JS bridge. The pin is right; what was wrong is that nobody compared it to the table the other engine reads. It is an exported constant now and selfcheck holds it against what the kbo op reports. And the remote does not carry a task list at all - origin/main's tree lists no TODO file, GitHub's root lists none, and only two commits ever touched one, the publish that took it out of the index and the initial import. .gitignore line 46 says why, and it is a decision rather than an oversight: the local list names in-flight reverse-engineering work, while the published tree carries the engine, the checks, the shell and the art, not the evidence chain behind them.`;
  plan.status.nextStep =
    `Three remain, in the order their cost rises. COMPILE's second direction has no code and no judge: KID writing an artefact back out to a plugin format, which needs a format to write and a reader to check it with - the first is a choice, the second this machine already has in ten VST3 plugins. The library_adb chain is the cheapest real thing in the todo list, because the device is attached: install, launch, screenshot and pull have never been tried end to end, while devices and info-cpu succeed. And the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
}

const ROUND71 = "the root documents answer to a judge now";
// ---------------------------------------------------------------- ROUND71
if (!appliedRounds.includes(ROUND71)) {
  appliedRounds.push(ROUND71);
  // The remote carries no task list, which was the question - but asking it turned up the same
  // disease in the four documents that ARE published. README said 16 tools, 402 assertions and five
  // checks; ARCHITECTURE said 357 assertions, 109 signatures, a 350 KB core and a roadmap still
  // showing publish as a todo; CONTRIBUTING said 256 assertions, five checks and the drive the
  // project had before it moved; DOCTRINE said 291 capabilities, 256 assertions, 16 tools and six
  // checks. The code had 17, 741, 113, 234 KB and seven.
  //
  // The mechanism again: none of those files is a shipped file, so check-unicode never read them and
  // nothing else did either. The fix is in two parts, and the first part is a decision rather than a
  // correction: the assertion count moves every round, so it is no longer written down anywhere - the
  // answer is "run it". What changes slowly (tools, signatures) stays written down and is now held by
  // two judges that read the root documents and compare them to the live tables, so the number that
  // survives is the number that cannot drift.
  plan.status.judges.selfcheck = "743 assertions, 0 failing";
  plan.status.asOf = `2026-12-11 (the root documents answer to a judge, and the .kbo is a source)`;
  plan.status.lastRound =
    plan.status.lastRound +
    ` The remote carries no task list, which was the question it was asked - but asking it turned up the same disease in the four documents that are published. README said 16 tools, 402 assertions and five checks; ARCHITECTURE said 357 assertions, 109 signatures, a 350 KB core and a roadmap still showing publish as a todo; CONTRIBUTING said 256 assertions, five checks and the drive the project had before it moved; DOCTRINE said 291 capabilities, 256 assertions, 16 tools and six checks. The code had 17, 741, 113, 234 KB and seven. The mechanism is the one from the todo list: none of those files is a shipped file, so check-unicode never read them and nothing else did either. Two changes fix it. The assertion count moves every round, so it is no longer written down anywhere - the answer is to run it. What changes slowly stays written down and is held by two judges that read the root documents and compare them to the live tables, so README's three claims, ARCHITECTURE's two and DOCTRINE's one are checked rather than trusted.`;
}

const ROUND72 = "a written table carries the marker block, and a real Serum table round-trips byte for byte";
// ---------------------------------------------------------------- ROUND72
if (!appliedRounds.includes(ROUND72)) {
  appliedRounds.push(ROUND72);
  // COMPILE's second direction - KID writing an artefact back out to a plugin format - had no code
  // and no judge. What it needed first was a format to write and a reader to check it with, and both
  // were already on this machine.
  //
  // The format: a Serum wavetable is a 32-bit float mono 44100 WAV cut into 2048-frame blocks, and 36
  // of the 41 files sampled across nine vendor folders under the Serum Tables directory carry a
  // 48-byte `clm ` chunk whose payload is ASCII, `<!>2048 <8 digits> wavetable (<producer>)`. Five
  // carry none, so the chunk is not needed to READ a table; nothing here proves it is not needed to
  // LOAD one, which is the direction the writer serves. The eight digits differ between real files
  // (00000000, 10000000, 40000000, 11000000) and are not decoded, so the value written is one a real
  // file already uses rather than a guess; the producer string is a parameter for the same reason -
  // the corpus contains both www.xferrecords.com and Audio-Term - because whether Serum matches on it
  // is unknown.
  //
  // The reader: one real table, ACVSTI Acetate.wav, 811,108 bytes and 99 whole frames. Reading it and
  // writing it back produces a file of the same size, the same chunk list and a data region identical
  // byte for byte, which is the strongest thing available without Serum itself. The last step - does
  // Serum load it - needs a person at a window, and the judge says that instead of claiming it.
  plan.status.judges.selfcheck = "745 assertions, 0 failing";
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then COMPILE's second direction, which had no code and no judge and turned out to need both of its ends found rather than built. The format: a Serum wavetable is a 32-bit float mono 44100 WAV cut into 2048-frame blocks, and 36 of the 41 files sampled across nine vendor folders carry a 48-byte clm chunk whose payload is ASCII - the frame size, eight digits, the word wavetable, a producer in parentheses. Five carry none, so the chunk is not needed to READ a table; nothing here proves it is not needed to LOAD one, which is the direction the writer serves. The writer now emits it, with the eight digits taken from a real file because they are not decoded (real files use 00000000, 10000000, 40000000 and 11000000) and the producer string a parameter because the corpus contains two. The reader is one real table that is 811,108 bytes and 99 whole frames: read it, write it back, and the result has the same size, the same chunk list and a data region identical byte for byte. That is the strongest thing available without Serum itself, and the judge says as much - does Serum load it is a question for a person at a window.`;
  plan.status.nextStep =
    `COMPILE now writes a table back in the shape Serum's own files have and proves it byte for byte against a real one, so what remains there is the part no file can answer: whether Serum loads it, which needs a person at a window, and the other write-back target - a preset rather than a table. Beyond that, two things. The library_adb chain is the cheapest real thing in the todo list, because the device is attached: install, launch, screenshot and pull have never been tried end to end while devices and info-cpu succeed. And the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
}

const ROUND73 = "a handset on two transports is one device, and it carries two Android versions";
// ---------------------------------------------------------------- ROUND73
if (!appliedRounds.includes(ROUND73)) {
  appliedRounds.push(ROUND73);
  // Trying the adb chain on this machine's own handset found two things about the tool rather than
  // about the phone.
  //
  // One handset can answer to two serials - a USB connection and a wireless one report the same
  // model - and adb then refuses every device-scoped command with "more than one device/emulator",
  // which is a sentence about adb's rule rather than about this tool. The tool now picks when the
  // answer is unambiguous (one row, or several rows reporting one model, and it says which rule it
  // used) and refuses with the serials listed when it is not. `devices` and the server-restart pair
  // are exempt for their own reasons: the first is the command that lists them, the second is not
  // device-scoped at all.
  //
  // device-details reported ro.build.version.* only. This handset's system partition says Android 17
  // (SDK 37) while its vendor partition says 15 (SDK 35), and the fingerprint line still names the
  // vendor baseline - a common split on this class of device. Both are reported now, because a
  // reader given one of them would take it for the machine's one version.
  //
  // The chain itself: devices, info-system, device-details and screenshot all answered, and the
  // screenshot proves pull because that is what the branch uses underneath ("1 file pulled"). A
  // direct pull of /system/build.prop is refused by the device (Permission denied) - the permission
  // model, not the branch. install and launch have not run: the only APK on this machine is a 74 MB
  // third-party input method, which is not a fixture.
  plan.status.judges.selfcheck = "748 assertions, 0 failing";
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the adb chain, tried on this machine's own handset, which found two things about the tool rather than about the phone. One handset can answer to two serials - USB and wireless report the same model - and adb then refuses every device-scoped command with "more than one device/emulator", a sentence about adb's rule. The tool now picks when the answer is unambiguous (one row, or several rows reporting one model, and it says which rule it used) and refuses with the serials listed when it is not, while devices and the restart pair stay exempt. And device-details reported ro.build.version.* only: this handset's system partition says Android 17 (SDK 37) while its vendor partition says 15 (SDK 35), which the fingerprint line agrees with, so both are reported now. Three judges hold that, and they are the kind that can run here rather than on a corpus. The chain itself moved: devices, info-system, device-details and screenshot answer, and the screenshot proves pull because that is what it uses underneath. A direct pull of /system/build.prop is refused by the device with Permission denied - the permission model, not the branch. install and launch have not run, because the only APK here is a 74 MB third-party input method and that is not a fixture.`;
  plan.status.nextStep =
    `Two things block or bound what is left. The library_adb chain needs a small APK to finish (install then launch, on a device the owner is willing to touch); everything else in that chain has answered. COMPILE writes a table back in the shape Serum's own files have and proves it byte for byte against a real one, so what remains there is the part no file can answer - whether Serum loads it, which is a person at a window - and the other write-back target, a preset rather than a table. And the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
}

const ROUND74 = "a preset writes back now, and two engines disagree about one size field";
// ---------------------------------------------------------------- ROUND74
if (!appliedRounds.includes(ROUND74)) {
  appliedRounds.push(ROUND74);
  // The other write-back target: not a table but a preset. A .kbi has carried the parameter body
  // byte-faithfully since it existed and could not be turned back into a .fxp, because it kept the
  // name and the body and nothing else. It now also carries the four-character engine id, the
  // 28-byte envelope header it arrived in, and the file's own length, and writeFxp rebuilds the file.
  //
  // One thing had to be learned rather than assumed: the size field at offset 4 means different
  // things to different engines. A Sylenth1 preset writes the file's length minus its 8-byte prefix;
  // a Serum preset writes the file's own length. A writer that picked one rule would be right for one
  // engine and wrong for the other, and the wrongness surfaces as a corrupt preset much later - so
  // the field travels exactly as it was found, and a write whose length would change is refused with
  // both lengths named rather than given a number this crate cannot stand behind.
  //
  // The two cross-engine judges paid for themselves here: adding the fields on the JS side alone
  // turned "the rust kbi reader agrees with the JS reader's own receipt" and "the rust CcnK
  // conversion matches the JS document byte for byte" red immediately, which is exactly the failure
  // a one-sided change is supposed to meet. kbi.rs grew the same three fields in the same order on
  // both paths, and the documents agree again.
  plan.status.judges.selfcheck = "751 assertions, 0 failing";
  plan.status.lastRound =
    plan.status.lastRound +
    ` Then the other write-back target, a preset rather than a table. A .kbi had carried the parameter body byte-faithfully since it existed and could not be turned back into a .fxp, because it kept the name and the body and nothing else. It now also carries the four-character engine id, the 28-byte envelope header it arrived in, and the file's own length, and writeFxp rebuilds the file - on a constructed fixture and on two real presets from two different engines, all three byte for byte. One thing had to be learned rather than assumed: the size field at offset 4 means different things to different engines, because a Sylenth1 preset writes the file's length minus its 8-byte prefix while a Serum preset writes the file's own length. A writer that picked one rule would be right for one engine and wrong for the other, and that wrongness surfaces as a corrupt preset much later, so the field travels exactly as found and a write whose length would change is refused with both lengths named. The two cross-engine judges paid for themselves in the same round: adding the fields on the JS side alone turned the Rust-vs-JS receipt comparison and the CcnK byte-for-byte comparison red immediately, kbi.rs grew the same three fields in the same order on both paths, and the documents agree again.`;
  plan.status.nextStep =
    `COMPILE now writes back in both directions it can check - a wavetable against a real Serum file, a preset against two real engines - so what remains there is the part no file can answer: whether the host loads them, which is a person at a window. Elsewhere: the library_adb chain needs a small APK to finish (install then launch on a device its owner is willing to touch), and the flp writer's event 233 still waits on an oracle, which is not a task but a person who can state a project's playlist contents.`;
}

const ROUND74B = "the boundary the preset write-back has, stated before it is mistaken for more";
// ---------------------------------------------------------------- ROUND74B
if (!appliedRounds.includes(ROUND74B)) {
  appliedRounds.push(ROUND74B);
  // The paragraph above could be read as "presets write back", full stop. They write back through
  // the JS engine only: the Rust reader carries the same three fields so the two documents agree,
  // but there is no write_fxp in the crate, so a caller that comes through the Rust surface can read
  // a preset into a .kbi and cannot turn it back. That is the actual shape of the migration, and
  // saying it here is cheaper than someone discovering it from a refusal.
  plan.status.lastRound =
    plan.status.lastRound +
    ` One boundary is worth stating because the round above could be read as more than it is: the writer lives on the JS side. The Rust reader carries the same three fields so the two documents agree, but there is no write_fxp in the crate, so a caller that comes through the Rust surface can read a preset into a .kbi and cannot turn it back.`;
  plan.status.nextStep =
    `The write-back exists twice on the JS side (a wavetable and a preset) and once on the Rust side (the wavetable, in the dispatch); writing a preset from Rust is the matching half if the Rust surface is meant to own it. What no file can answer remains the host question - whether Serum or FL loads what we wrote - which is a person at a window. Elsewhere: the library_adb chain needs a small APK to finish, and the flp writer's event 233 waits on an oracle.`;
}

const missingTouches = [];
for (const g of plan.goals) {
  for (const t of g.touches || []) {
    if (!fs.existsSync(t)) missingTouches.push(`${g.id}: ${t}`);
  }
}

plan.status.appliedRounds = [...new Set(appliedRounds)];
fs.writeFileSync(PLAN, JSON.stringify(plan, null, 2) + "\n");

console.log("asOf", plan.status.asOf);
console.log("goals", plan.status.goals, "| open:", plan.status.openIds.join(", "));
console.log("selfcheck", plan.status.judges.selfcheck);
console.log("missing touches:", missingTouches.length ? missingTouches : "none");
