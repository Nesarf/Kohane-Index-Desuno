# The piece, as files

These five containers are the trance described in [../aegirine.md](../aegirine.md). Four were written
by `tools/aegirine-build.mjs` and they are kept here because until they were, the piece existed only
as a script: the repository carried the generator and the temporary directory carried the work. The
fifth was written by hand with the container's own writer, and it is the one that says what the
other four were produced under.

| file | what it is |
| --- | --- |
| `aegirine.kbs` | the score: 9,699 notes over 8 parts, 150 BPM, D Phrygian dominant |
| `aegirine.kbm` | the mix: 13 tracks over 4 buses, master gain 0.78, reverb on three buses, a delay on the synth bus |
| `aegirine.kbw` | the envelope: 64 buckets over 18,203,598 frames |
| `aegirine.kbv` | the view: 88 lanes, 4 palette entries |
| `aegirine.kbo` | the render conditions: 44.1 kHz, 16-bit, 284,431 frames per envelope bucket, one channel |

The `.kbo` is not build output: no script emits it, and `aegirine-build.mjs` does not read it. It is
a statement of the numbers that decide what a render writes - the ones that used to live only in
call sites - and it is kept here so the envelope beside it can be held against a claim. Three of its
values are the envelope's own values, checked from the other side in `tools/selfcheck.mjs`.

Read them with the core, not with the build script:

    kohane-decoder op library_audio kbs '{"op":"kbs","path":"design/aegirine/aegirine.kbs"}'

## What is not here, and why

`aegirine.kba` (17.5 MiB), `aegirine.kbb` (206 KiB), `aegirine.wav` (69.4 MiB) and `aegirine.kpb`
(24.5 MiB) are build output, not source. The `.kba` and the `.wav` are the same audio in two
containers; the `.kbb` is the six drum voices the kit is reduced to, each baked from a Sylenth1
preset on this machine rather than taken from an LM4 sample; the `.kpb` is all of it sealed.

The consequence is stated rather than hidden: from these five files a caller can render every
melodic lane, and the drum lane reads as a sampler lane with no kit beside it. Reproducing the audio
byte for byte needs the `.kbb` as well, which is why the round-trip in `report.json` was measured at
build time and is not a check this repository can run on its own.

## The numbers to hold it against

From the build's `report.json`:

- 256 bars at 150 BPM, 409.6 s of score and 412.8 s of audio
- per-part note counts: drums 4,083 / bassSub 960 / bassBody 960 / bassClick 960 / pad 768 /
  lead 816 / arp 960 / solo 192
- the containers render back to 18,203,598 frames, the same length as the build's own wav; the two
  renders agree on level to a ratio of 0.8843 and on shape to a mean difference of 0.0665 of peak

`tools/selfcheck.mjs` holds the first two of those against the files here.
