# The piece, as files

These five containers are the trance described in [../tranche.md](../tranche.md). Four were written
by `tools/tranche-build.mjs` and they are kept here because until they were, the piece existed only
as a script: the repository carried the generator and the temporary directory carried the work. The
fifth was written by hand with the container's own writer, and it is the one that says what the
other four were produced under.

| file | what it is |
| --- | --- |
| `tranche.kbs` | the score: 9,699 notes over 8 parts, 150 BPM, D Phrygian dominant |
| `tranche.kbm` | the mix: 8 tracks over 4 buses, master gain 0.78, reverb and delay on three buses |
| `tranche.kbw` | the envelope: 64 buckets over 18,203,598 frames |
| `tranche.kbv` | the view: 88 lanes, 4 palette entries |
| `tranche.kbo` | the render conditions: 44.1 kHz, 16-bit, 288,246 frames per envelope bucket, one channel |

The `.kbo` is not build output: no script emits it, and `tranche-build.mjs` does not read it. It is
a statement of the numbers that decide what a render writes - the ones that used to live only in
call sites - and it is kept here so the envelope beside it can be held against a claim. Three of its
values are the envelope's own values, checked from the other side in `tools/selfcheck.mjs`.

Read them with the core, not with the build script:

    kohane-decoder op library_audio kbs '{"op":"kbs","path":"design/tranche/tranche.kbs"}'

## What is not here, and why

`tranche.kba` (18.6 MB), `tranche-drums.kbb` (4.8 MB), `tranche.wav` (69.4 MB) and `tranche.kpb`
(30.4 MB) are build output, not source. The `.kba` and the `.wav` are the same audio in two
containers; the `.kbb` is the twelve drum samples the kit was reduced to, converted from the LM4
content on this machine; the `.kpb` is all of it sealed.

The consequence is stated rather than hidden: from these five files a caller can render every
melodic lane, and the drum lane reads as a sampler lane with no kit beside it. Reproducing the audio
byte for byte needs the `.kbb` as well, which is why the round-trip in `report.json` was measured at
build time and is not a check this repository can run on its own.

## The numbers to hold it against

From the build's `report.json`:

- 256 bars at 150 BPM, 409.6 s of score and 412.8 s of audio
- per-part note counts: drums 4,083 / bassSub 960 / bassBody 960 / bassClick 960 / pad 768 /
  lead 816 / arp 960 / solo 192
- the containers render back to 18,203,598 frames, agreeing with the build's own wav to within one
  16-bit unit, with no sample past it

`tools/selfcheck.mjs` holds the first two of those against the files here.
