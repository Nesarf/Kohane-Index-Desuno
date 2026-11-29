# Two layers KID did not have: wavetables, and a project

The piece before this one was built from five closed-form oscillators and one mix document. That is
enough to render a track and not enough to be a DAW: an oscillator that is only `saw` has one timbre
per note, and a mix document has no timeline. This note records the two layers that close those gaps,
what each one measures, and what is still missing.

## Wavetables

`deps/decoders/wavetable.mjs`.

A table is a stack of single-cycle frames, and a frame is what an oscillator reads instead of a
formula. The reason to prefer a table is aliasing: a naive saw played at 1 kHz has partials running
past Nyquist that fold back as inharmonic noise, while a table is rendered once at a known harmonic
count and playback is a lookup.

That splits into two axes, which is the whole design:

| axis | what moves | what it buys |
| --- | --- | --- |
| **layers** (8) | harmonic budget: 512, 256, 128 … 4 | anti-aliasing — a high note reads a thin layer |
| **frames** (1–16) | the shape itself | morphing — moving through frames moves the timbre |

Frame size is **2048 samples**, which is what Serum writes, so a table from either side can be read by
the other. Nine shapes:

| table | frames | what it is |
| --- | --- | --- |
| saw | 1 | every harmonic at 1/k, the slowest decay that still sums to a bounded peak |
| square | 1 | odd harmonics only, also 1/k |
| triangle | 1 | odd harmonics at 1/k² with alternating sign |
| sine | 1 | one partial, the same at every layer |
| pulse | 16 | duty cycle 0.5 down to 0.05, a scan from square to spike |
| organ | 8 | drawbar partials 1, 2, 3, 4, 6, 8 |
| formant | 12 | a narrow band of harmonics walking from the 2nd to the 12th |
| metallic | 8 | non-integer partials at 1, 3.5, 7, 11 — the ones that ring |
| hollow | 8 | odd harmonics falling as 1/k^1.5, a clarinet chime |

56 frames in total, 448 KB written as 32-bit WAV.

**The layer choice is a checked claim, not a comment.** `layerFor(pitch)` returns the richest layer
whose top partial still fits under Nyquist, and the selfcheck verifies for MIDI 24 through 105 that the
chosen layer fits and the next richer one does not — 0 inconsistencies over 8 pitches. At 440 Hz that
is layer 4 (top partial 14,080 Hz); at 32.7 Hz it is layer 0 (16,744 Hz).

### The bug this caught

The first version wrote 16-bit by scaling by 32767 and read back by dividing by 32768. That leaves a
systematic bias, and the round-trip check reported **3.93e-5 against a one-step tolerance of 3.05e-5**.
Scaling by 32767 in both directions brings it to 1.52e-5. This is the whole argument for checking a
round trip rather than eyeballing a waveform: the error is invisible in the shape and obvious in the
number.

## The DAW layer

`deps/decoders/daw.mjs`, container `.kbd`.

The other containers each hold one axis — `.kbs` a score's notes in seconds, `.kbm` a mix's tracks and
buses. A project is what puts them on a timeline together, and its one non-obvious decision is that
**time is in bars, not seconds**:

> moving the tempo moves everything with it, and a clip that sits at bar 56 sits at bar 56 at every
> tempo.

That conversion happens in exactly one function, `expandClip`, so nothing else can disagree with it.
Measured: `barSeconds` gives 1.6216 s at 148 BPM in 4/4 and exactly 2.0 s at 120.

A track carries an instrument, a chain of clips, and optional automation:

```js
{ name, kind: "synth" | "sampler",
  instrument: { wave, adsr } | { kit },
  gain, pan, route,
  clips: [{ atBar,
            instrument: { wave, table, filter, pitchEnv },   // laid under this clip's notes
            notes: [{ t, dur, pitch, vel }],
            automation: [{ param: "cutoff" | "morph", points: [{ bar, value }] }] }],
  automation: [{ param: "gain" | "pan" | "cutoff" | "morph", points: [{ bar, value }] }] }
```

A clip's instrument is not a second renderer: its fields are defaults for that clip's own notes, and
a note that names one wins. `adsr` is the one field a clip cannot carry, because `synthesize` takes one
envelope per stem — a per-clip envelope needs the stem cut per clip, which is the per-clip stems layer.

`renderProject` expands every track to absolute seconds, renders it (through `synthesize` or through
the LM4 renderer, injected as dependencies rather than imported, so a caller can swap the synth), and
hands the stems to the existing mixer.

**What it refuses**, because a project half-read is worse than one refused: a duplicate track name, a
clip that does not say which bar it starts on, a note that is not a `{t, dur, pitch}` event, automation
of a parameter the mixer does not have, a track with no clips, a file that is another container, a
clip-level `gain` or `pan` lane, and two overlapping clips that both carry the same parameter's lane.

## The gaps this piece was missing, and they are now in

The bass in the trance piece had to approximate a filter with an envelope because KID had none. Every
gap below is closed on both language sides; [synth-shaping.md](synth-shaping.md) has the design, the
arithmetic and the contract that holds it.

- **the filter.** A topology-preserving state-variable filter per voice, lowpass / highpass /
  bandpass, with its own ADSR envelope on the cutoff. One stage or two, so 12 or 24 dB/octave, and an
  optional `1/sqrt(q)` resonance compensation that halves the peak instead of flattening it. This is
  what turns a table into a plucked bass.
- **the pitch envelope.** A linear ramp on the note's frequency - a kick is a sine that starts high
  and falls two octaves in 60 ms.
- **the table dimension in `synth.mjs`.** `synthesize` now takes a `table` as a third voice kind
  beside `wave` and `sample`, reads a morph position across the frames, and picks its anti-aliasing
  layer the way the table builder would.
- **automation.** A score can carry named lanes of breakpoints in note time, and a lane drives the
  cutoff or the morph position per rendered frame rather than once per note. That is the difference
  between a filter that opens on every note and a filter that opens across four bars. The project
  layer hands one down: a track's `cutoff` and `morph` lanes are written in bars, converted once
  alongside the notes, and reach the synth as a lane - and a lane on a track with nothing to drive
  (a cutoff on an unfiltered instrument, anything on a kit) is refused rather than drawn and
  discarded. A clip may carry those two lanes as well, and they fold into the track's one curve
  rather than becoming a second lane, because one stem is one `synthesize` call and that call follows
  one lane per parameter; the clip's point wins a bar the track also states, and two clips carrying
  the same lane may not overlap.

The optional dimensions are identities when they are absent, which the selfcheck checks by rendering
one score bare, once with the new fields present but null, and once with a filter - the first two
digests are equal and the third is not. The same shape holds for the automation lanes, and the lanes
also carry the cross-language digest: `01280922e36e9e18549512c521e9f0f1` with them,
`8993b77e604fe56c530dd81055aaafa7` without.

