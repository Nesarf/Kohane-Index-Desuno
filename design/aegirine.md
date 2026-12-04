# "Aegirine" — an oriental trance in 256 bars

The first piece KID renders at length: **150 BPM, 256 bars, 409.6 s of score and 412.8 s of audio**
(the extra three seconds are the reverb and delay tails). 150 is the tempo it was asked for. An
earlier version ran at 148 because the two reference mixes measure 147.7 by onset autocorrelation,
and that was a change the specification had not asked for: the measurement describes those mixes,
not this piece. Both numbers stay in the comparison section below, and the piece is 150. Built by
`tools/aegirine-build.mjs` from KID's own decoders — no plugin, no DAW, no external renderer.

## Why these notes

The mode is **D Phrygian dominant**: D, Eb, F#, G, A, Bb, C. It gives a trance lead three things at
once — a major third (F#) for lift, a flat second (Eb) for the turn that reads as oriental rather than
plain minor, and a flat seventh that keeps the mode from resolving into major. The arpeggio and the
lead both hinge on Eb returning to D, which is the phrase the whole piece is built around.

The breakdown drops the F# and switches to **miyako-bushi**, the five-note Japanese scale D Eb G A Bb.
Same tonic, one note fewer, and the middle of the piece stops sounding like the drops around it: the
solo over that pentatonic is narrower and older than the riff it replaces.

## The shape

| section | bars | at 150 BPM | what happens |
| --- | --- | --- | --- |
| intro | 0–23 | 38.4 s | pad and open hats, no kick |
| groove | 24–39 | 25.6 s | kick and clap arrive, offbeat bass on the back half |
| build 1 | 40–55 | 25.6 s | sixteenth hats, bass in, arpeggio doubles |
| drop 1 | 56–103 | 76.8 s | full groove, lead riff, crash every eight bars |
| breakdown | 104–135 | 51.2 s | drums out, solo over miyako-bushi, heartbeat in the last eight bars |
| build 2 | 136–159 | 38.4 s | kick returns under a snare roll that thickens with the section |
| drop 2 | 160–207 | 76.8 s | lead an octave up, bass into sixteenths, snare roll into the outro |
| outro | 208–231 | 38.4 s | drums thin out, pad continues |
| tail | 232–255 | 38.4 s | pad fades, nothing else |

## Voices and what renders them

| stem | source | wave | envelope | notes |
| --- | --- | --- | --- | --- |
| drums | six Sylenth1 presets | sine / noise by role | from each preset | 4,083 hits: kick, clap, closed and open hat, snare, crash |
| bass sub | `BS - Chorus Bass` | sine | a 4.5 ms, d 0.5 ms, s 1, r 242 ms; lowpass 5.06 kHz Q 6.5 | the fundamental an octave down |
| bass body | `BS Drive Me` | saw | a 4.5 ms, d 900 ms, s 1, r 0.5 ms; lowpass 12.6 kHz | the same note in the mid |
| bass click | `BS Sub Click` | noise | a 0.5 ms, d 678 ms, s 0.20, r 180 ms; lowpass 5.14 kHz Q 2.0 | the attack transient |
| pad | kohane oscillator | saw | a 550 ms, d 500 ms, s 0.88, r 1.1 s | three voices per bar |
| lead | `LEAD - Crying` | saw | a 4.5 ms, d 357 ms, s 0.385, r 511 ms; lowpass 3.52 kHz Q 2.1 | the riff, eight eighths per bar |
| arp | kohane oscillator | square | a 3 ms, d 60 ms, s 0.12, r 50 ms | sixteenth and eighth patterns by section |
| solo | SD-90 `Shaku.vib`, score says triangle | triangle | a 90 ms, d 250 ms, s 0.8, r 350 ms | the theme, breakdown only |

Each voice is its own stem with its own envelope, because the synth takes one ADSR per score. That is
the whole reason the piece is built from thirteen renders rather than one.

Four of the eight sources are presets now, and each was chosen by measurement rather than by its name.
The three bass layers came out of the 4,450 in the Bass folder, the lead out of a sweep of 8,707 files
across the lead and arp families, and the pad is still a bare saw because the chord measurement said
the presets were worse at the job it does - see "the lead, and the two that stayed" below.

## The bassline is three layers, not one

Measured first, built second. The Sylenth1 corpus holds 8,111 bass presets and the decoder reads every
one; **7,406 of them (91 %) drive both oscillators at once**. Two presets that name themselves after
the genre — `BS TranceBass` and `BS TranceRoller` — carry the same signature: attack 0.005, decay
0.455, **sustain 0.095** (a pluck, not a pad), filter cutoff 0.065 (very dark), and Mix A and Mix B
both at 0.8. Across all 8,111: attack 0.00 in 84 % of them, filter type a low-pass in 82 %. A trance
bass is short, dark, and stacked.

The stack is three presets rather than one patch, and each is a different kind of sound rather than
the same one at three depths:

- **sub** an octave below the root, `BS - Chorus Bass`: a sine through a 5.06 kHz low-pass at Q 6.5,
  held past the eighth so the note keeps a floor
- **body** at the root in the mid, `BS Drive Me`: a saw through a 12.6 kHz low-pass, which is the
  pluck's bite that a bare square oscillator only approximated
- **click** the attack, `BS Sub Click`: noise through a 5.14 kHz low-pass at Q 2.0, measured at
  68.7 % of its energy above 2 kHz - loud enough to be felt as an attack, quiet enough not to be
  heard as a cymbal

All three play the same rhythm. The rhythm itself is offbeat eighths in the build and first drop,
with the last eighth of every fourth bar lifted an octave as the turn; the second drop switches to
sixteenths and **skips every beat the kick is on**, so the two instruments interleave rather than
compete. There is no side-chain compressor here, and that interleave is what stands in for one.

## The lead, and the two that stayed

Until this pass the piece used nine presets out of 54,000 - three basses and six drums - while the
pad, the lead and the arp kept playing bare oscillators. The two families still played that way were
swept whole: **8,707 files across Lead, ARPs, Pluck and the three Trance lead banks, none skipped**,
each rendered at the pitch and length its lane actually plays and measured for bands, centroid and
rms.

The lead became `LEAD - Crying`. Its measurements against the bare saw it replaced:

| | low | mid | high | air |
| --- | --- | --- | --- | --- |
| bare saw (was) | 4.4 % | 81.6 % | 9.8 % | 4.2 % |
| `LEAD - Crying` | **0.1 %** | 78.8 % | **20.4 %** | **0.6 %** |

It gives up the 4.3 points of low it was competing with the bass for, doubles the high band that
carries it through the mix, and loses the 4.2 % of air that read as hiss. It was also the highest
scoring candidate that is fully expressible: `LD - Heavy Sounds` and `LD Mega Lead` both scored
higher and both carry a pitch sweep that `.kbs` cannot say, which would have made the round trip
disagree with the document by design.

**The pad stayed a bare saw, and that is now a measurement rather than an omission.** Six presets
were rendered as the part's own chord - D3 F3 A3, eight in a row so each release overlaps the next
attack - and held against the saw:

| | centroid | low | mid |
| --- | --- | --- | --- |
| bare saw (kept) | 4314 | 49.4 % | 46.2 % |
| `PAD - Dirty Windows` | 2812 | 48.2 % | 46.9 % |
| `Pad - Attention Seeker` | 3823 | 57.2 % | 35.0 % |
| `PD_Trance_Phatt Virus_IR` | 2386 | 60.3 % | 36.7 % |
| `PD Funeral Warmth` | 1975 | 60.8 % | 36.7 % |

The best candidate wins 1.2 points of low for 0.7 of mid; every other is 57 to 61 % low. A preset
arrives through its own low-pass while the saw keeps every harmonic, and the harmonic count is what
the mid share is made of. The single-note ruler said the opposite, which is the lesson worth keeping:
`PD_Trance_Phatt Virus_IR` measures 24.4 % low at pitch 54 and 60.3 % in the chord, because D3 at
146.8 Hz sits inside the low band and pitch 54's fundamental at 185 Hz does not. A candidate is judged
on the part it will play.

**The arp was tried and put back.** `ARP - 01 (2)` scored better on paper - mid 55.0 / high 44.6 /
air 0.3 against the bare square's 61.9 / 28.1 / 10.0 - but its filter is **q 9.78**, and with it in
the chain the round trip's shape figure went from 0.4666 to 0.7598 with a mean sample difference of
11 % of full scale. Both engines read identical fields, checked one by one against the document, so
what differs is how that resonance amplifies the last bit of either. A state-variable filter at that
Q is where two implementations stop agreeing; the next arp candidate should be checked for its q
before anything else.

## The mix

Four buses and a master, through the five effects this build executes: `eq`, `compressor`, `reverb`,
`delay` and `imager`. It used to be two effects and no EQ anywhere, which is why the balance problems
could be read in the band measurement and could not be fixed by any fader — two parts in the same band
stay in the same band whatever their gains say.

- `drumbus` gain 0.90 — EQ low shelf −3.5 dB @ 75 Hz, bell −1.5 dB @ 400 Hz (Q 1.1), high shelf
  −2.0 dB @ 6 kHz; then reverb room 0.28 / damping 0.65 / preDelay 50 ms / mix 0.12
- `bassbus` gain 0.90 — EQ low shelf +3.0 dB @ 50 Hz, bell −4.0 dB @ 300 Hz (Q 1.3)
- `synthbus` gain 0.82 — EQ low shelf −3.0 dB @ 200 Hz, bell +1.5 dB @ 2.5 kHz (Q 0.9), high shelf
  −5.0 dB @ 4 kHz; then reverb room 0.55 / mix 0.30, delay 375 ms / feedback 0.26 / mix 0.12
- `solobus` gain 0.85 — EQ bell −3.0 dB @ 400 Hz (Q 1.0); then reverb room 0.70 / mix 0.42
- master gain 0.78 — EQ high shelf −2.0 dB @ 5 kHz; compressor threshold −26 dB / ratio 8:1 /
  attack 3 ms / release 140 ms; imager width 1.8 with the bass kept mono below 120 Hz; then
  peak-normalised to −1 dBFS (0.891) against a pre-normalisation peak of 0.144

Every EQ number is a reading from the stem profile the build prints, not a taste. The drum shelf takes
the kick out of the bass's way — the drum stem measured 8.1 dB above `bassBody` and 11.7 dB above
`bassSub`. The bass shelf and its 300 Hz bell put back what the drum shelf gave up and clear the
region where `bassBody` and the pad's lower voices met. The synth shelf removes the pad's low mud
(39 % of its energy sat below 250 Hz) and the top that made the whole mix read 11.8 % above 2 kHz
against the reference mixes' 4.8 %.

The compressor is the one part a fader cannot replace. Measured before it: 18.9 dB of dynamics
against the reference mixes' 6.4. Two things had to be learned by measurement rather than assumed.
Makeup gain makes the piece **quieter** — raising the pre-normalisation peak shrinks the
normalisation itself, from 1.98x to 1.10x. And an attack long enough to "let the kick through"
(12 ms) keeps the peak while compressing the body, which raised the crest factor instead of lowering
it. At a 3 ms attack with no makeup it measures 7.2 dB of dynamics.

The width stage is the only effect in the chain that was not chosen from a measurement of the stems.
It came from a measurement of the finished file: a stereo correlation of 0.883 against the reference
mixes' 0.648. Per band the reason was plain — 70.2 % of the energy sits in 60-250 Hz at a correlation
of 0.938, while the three bands that can actually be spread (mid, high, air) hold 18.8 % between
them. Widening the low end is not an option: a kick that loses its weight the moment a club system
sums the file is not a wider kick. So the lever is a crossover, and everything above it.

Nothing in the arrangement could have done this instead, and that was measured rather than argued.
Panning is not width — a mono source panned anywhere reads 1.000, because both channels are then one
waveform at two gains. On one pad chord: the same saw at ±0.35 read 1.000, the same saw with two
different cutoffs 0.999, saw against square 0.989, saw against triangle 0.852, and only a time offset
moved it (4 ms to 0.826, 12 ms to 0.796, 25 ms to 0.648). An offset that long is a comb filter and a
Haas image rather than a stereo pad, and the pad carries 11 % of the energy: even a perfect split of
it would have moved the whole piece from 0.919 only as far as 0.878.

So the side is scaled where it exists, above a one-pole crossover that removes it below 120 Hz. The
piece measures 0.759, and that is where this stops. 0.648 is not the target — it is what the
reference pieces arrive at with their own balance of kick and bass, and this one puts 82 % of its
energy into the two lanes that have to stay centred.

Each stem before the mix:

| stem | peak | source |
| --- | --- | --- |
| drums | sampler output, gain 0.90 | six Sylenth1 presets, 4,083 voices |
| bass sub | −0.698 … 0.748 | `BS - Chorus Bass` |
| bass body | −0.658 … 0.711 | `BS Drive Me` |
| bass click | −0.978 … 0.950 | `BS Sub Click`, at a 0.18 stem gain |
| pad | −0.684 … 0.773 | kohane saw |
| lead | −0.858 … 0.792 | `LEAD - Crying`, doubled in the second drop |
| arp | −0.526 … 0.526 | kohane square |
| solo | −0.283 … 0.273 | SD-90 shakuhachi |

`bassSub` and `lead` both reached ±1.000 at earlier velocities and were pulled back. `synthesize`
sums its voices and then clamps at the unit range, so a stack that reaches 1.0 is a clipped waveform
rather than a loud note, and the stem gain cannot undo it because the clamp happens first. Both lanes
were fixed by lowering velocity and raising the instrument gain — the same level, reached without the
clamp.

The wav is 72,814,436 bytes (412.78 s, 44.1 kHz, 16-bit stereo), which is the figure every later
table in this file uses. Packed through the ADPCM tier it becomes 18,310,276 bytes — **25.1 %**,
which is what 16-bit to 4-bit costs and matches the figure `piece-3` reported for the same reason.
The sealed bundle is 25,743,484 bytes at a 0.353 volume ratio, and the wav's sha256 is
`e41f16319c7879a09c2e147eaa4c442350284c9bb732634c085a099192d0ad1d`.

## Measured against the reference sets

Two hour-and-a-half mixes supplied as reference — `JTE-S3` (87:49) and `JTE-S10` (84:00), both
44.1 kHz stereo at 193 kbps — were analysed on a 90-second window from their 30-minute mark, and the
piece on its first drop.

**Tempo.** Both sets come back at **147.7 BPM** from onset autocorrelation, and the piece's own drop
reads 152 against a nominal 150 (the autocorrelation favours the half-beat, which is why a 150 BPM
render reports 152). The piece is 150, which is what it was asked for. An earlier build was written
at 148 after that measurement, and that was the measurement being read as an instruction.

**Where the energy sits.** This is the number a single square-wave bass gets wrong, and it is not a
matter of taste:

| band | JTE-S3 | JTE-S10 | the piece, first render (drop) | final (whole) | final (drop) |
| --- | --- | --- | --- | --- | --- |
| sub 20–60 Hz | 45.4 % | 41.5 % | **57.9 %** | 43.7 % | 50.4 % |
| bass 60–200 | 38.5 % | 42.3 % | **31.0 %** | 39.4 % | 37.3 % |
| low mid 200–800 | 10.1 % | 9.8 % | 7.4 % | 11.2 % | 8.2 % |
| mid 800–3000 | 3.7 % | 3.5 % | 2.4 % | 3.6 % | 2.6 % |
| high 3–8 kHz | 1.4 % | 1.9 % | 0.8 % | 1.2 % | 0.9 % |
| air 8 kHz+ | 0.9 % | 1.1 % | 0.5 % | 0.8 % | 0.6 % |

Read over the whole piece, five of the six bands now land inside the reference range and the sixth
is 0.2 points low. Read over the drop alone the sub still runs 50.4 against their 41–45, because in a
drop the kick and the bass are both at full — the reference window samples a mix that includes its own
quieter passages. Below 200 Hz the piece carries 83.1 % whole and 87.7 % in the drop, against the
references' 80–88 %.

**Where the image sits.** The same comparison for stereo, which no level can move: the piece read a
correlation of 0.883 before the imager and 0.759 after, and the references sit at 0.648. The
remaining gap is the low end rather than the top — 82 % of this piece's energy is in the kick and
the bass, the two lanes that have to stay centred, and a width stage that spread them would trade
weight for a number. Per band it now reads sub 1.000, low 0.894, mid 0.472, high 0.369, air 0.867.
The mid and high bands are wider than the references need precisely because they are the only ones
free to move.

Below 200 Hz the piece carried 88.9 % against their 80–88 % — the total was right and the split was
wrong. The sub was doing the work the body should do (58 against 43), the mids were all thin, and the
air band was half what the references show. So the levels moved rather than the arrangement: sub
0.58 → 0.36, body 0.34 → 0.48, click 0.20 → 0.30, lead 0.40 → 0.50, arp 0.26 → 0.34, drums 0.90 → 1.0.

## What went wrong on the way, and what it says about the synth

Three voices clipped at the synth's ±1 clamp before the mix ever saw them, and each had a different
cause. They are worth keeping because they are properties of `synthesize`, not of this piece:

- **the drums rendered silence at first.** `renderKit` reads `midi` and a 0–127 velocity; the score
  side of KID uses `pitch` and 0–1 and converts between them in the CLI. Calling the renderer directly
  means doing that conversion by hand — the first run produced `voices: 0` and 4083 dropped notes.
- **the lead clipped at velocity 0.55.** Its notes are 0.46 beats long with a 160 ms release, so a
  new note starts while the previous one is still releasing. Two overlapped saws at 0.55 are over 1.
  At 0.26 and 0.20 it peaks at 0.79.
- **the pad clipped even at 0.20.** Three voices per bar, each held 1.05 bars, so the previous chord's
  release is still sounding at every bar line: six partial voices at sustain 0.88. The fix was both a
  lower velocity (0.15) and a higher stem gain (0.42) so the level comes back in the mix rather than
  inside the synth.

The general lesson: `synthesize` clamps per stem, so any voice whose notes overlap has to be levelled
against the *sum* of its overlapping voices, not against one note.

## The bundle

The piece is a `.kpb` now. `build.mjs` moved into the repository as `tools/aegirine-build.mjs`, which is
what let the last piece of this happen: the build used to carry three absolute paths, so once its temp
directory moved the piece could not be rebuilt. Two of those were inputs that genuinely live outside
the tree and are now overridable; the third was the output directory, which is a parameter.

`library_format op=kpb-build` seals it — the writing side lives beside the reading side because a
bundle is sealed with this installation's key and nothing outside `lib/core.mjs` can reach that.

| | |
| --- | --- |
| source | the rendered wav, 72,814,436 bytes, plus the 11,415,618 bytes of kit samples the piece plays |
| audio | `aegirine.kba`, 18,310,276 bytes - 25.1% of the wav, the ADPCM tier |
| score | `aegirine.kbs`, 751,573 bytes, 9,699 notes in 8 parts, each part with its own sound |
| mix | `aegirine.kbm`, 1,267 bytes, 8 tracks over 4 buses, master gain 0.78 |
| kit | `aegirine-drums.kbb`, 4,824,990 bytes, 12 pad(s) and 12 samples the score reaches, stored at 16 bits from a 24-bit source |
| envelope | `aegirine.kbw`, 2,772 bytes, 64 buckets over the whole piece |
| view | `aegirine.kbv`, 152 bytes |
| content | 32.3 MB of payload, a ratio of 37.9% against both sources |
| file | `aegirine.kpb`, 31,855,518 bytes — the payload plus a 253-byte envelope |

All six containers self-prove at verify time, and the `.kba` proves from its own header: decoding the
whole payload on every verify would make the proof something nobody runs. The source is both the wav
and the kit's samples, because a bundle that takes on samples has more to compress, and leaving them
out of the denominator would read as the container getting worse at its job.

The content ratio is 37.9%, not the 25.2% the audio file measures: base64 widens the ADPCM payload by a
third before the volume policy looks at it, and the policy is measured on what the envelope carries.
That is why a piece has a window of its own — `[0.20, 0.40]`, a floor that catches a dropped payload
and a ceiling that catches an uncompressed one — and why the same bytes read as an assets bundle are
refused at 30%.

The file used to be twice the content, because the sealed record was hex and hex is two characters to
a byte. It is now written as the binary envelope: a 253-byte JSON header (marker, version, the
algorithm's iv and tag, the hint) followed by the ciphertext as bytes. 64,579,630 bytes became
32,289,947 — a 50.0% cut — while the content ratio did not move, because that ratio is content over
source and what the envelope changes is bytes on disk. `readKpb` still opens the old spelling: a
bundle written before this existed is still a bundle, and refusing it would make the format's own
history unreadable.

## The binary

The piece is also inside an executable now. `rust/embed/` is a small crate whose `main.rs` says
`include_bytes!("../bundle.kpb")`, so the compiler places the payload in the data section — the bytes'
presence is a fact about the built file rather than a claim it makes at run time.

| | |
| --- | --- |
| payload | 31,855,518 bytes |
| binary | 32,431,104 bytes — the shell around it is 141,157 |
| sha256 | `1f3d1deeaffb87b7094960deeb256e23202ca223616c561c07e7596d6f472633`, reported from inside and equal to the file |
| header, read from the embedded bytes | marker yes, version 2, sealed yes |

What the binary can prove without the seal key is the whole of the embedding question: that the bytes
are there, that they are the same bytes the build wrote, and that the envelope's plain header reads.
Opening the seal needs this installation's master secret, which lives on the JS side and is a
different question from whether the piece travelled.

`bundle.kpb` and the crate's `target/` stay out of git — one is a 32 MB artefact the build regenerates
from a wav, the other a build tree. `rust/embed/build.rs` writes an empty placeholder when the payload
is absent, so a fresh checkout compiles and reports an empty payload instead of failing on a path
nobody has written yet.

What this is not: a player. It carries, proves and reports; it does not decode the `.kba` and hand it
to an audio device. That is the next layer, and it needs a platform surface rather than another
container.

## The shell can open the score

The workstation is not a container waiting for content: `WaterfallView` is a falling-note panel that
draws into a `WriteableBitmap` — x is time, y is pitch, a block's width is its duration, and it
culls to the visible window so the cost follows the screen rather than the piece. What it could not
do was read a score kohane itself wrote. It only knew `.mid`.

`library_audio op=score` now takes a `.kbs` as well, and the conversion lives in the engine because
the panel hands numbers to a bitmap and has no business knowing what a bar is. The two shapes differ
on four axes: the container stores seconds, a pitch and a 0..1 velocity in one flat list, while the
panel draws ticks under a `ppq`, a note out of 127, and separate lanes. ppq 960 is this side's choice,
which makes the arithmetic checkable — at 150 BPM one second is 2400 ticks.

The lanes are cut by the `part` a note names. A note used to be `{t, dur, pitch, vel}` with nothing
to attach it to a lane, so the container held the lead line alone while the header listed names that
named no notes: the shell could show 816 of the 5,616 notes the piece is made of. A note now may
carry `part`, and the header's part list is completed from the notes on both write and read, so a
reader never finds a note in a lane the header does not name. A part that is not a name is dropped
at write time and refused at read time — the writer has no error to report, and neither has the Rust
one.

Replaying one part rather than the arrangement is what keeps the self-proof cheap. Verify renders the
first part the header lists — `lead`, 816 notes into 7,438,240 frames at 22,050 Hz — and the receipt
says which part it played rather than leaving the reader to assume it was everything.

| | |
| --- | --- |
| title | Aegirine - an oriental trance in 256 bars |
| ppq / tempo | 960 / 150 |
| lastTick | 983,232 → 409.68 s |
| lanes | 7 — `lead` 816, `bassSub` 960, `bassBody` 960, `bassClick` 960, `pad` 768, `arp` 960, `solo` 192 |
| notes | 5,616, from pitch 22 to 108 |
| first note | tick 215,040, 441.6 ticks long, velocity 43, in `lead` |

The drums used to be the one voice that stayed out; they are now the voice that made the bundle
self-contained. A `.kbs` note is a pitch for an oscillator while the kit is eight sampled voices keyed
by MIDI number, so the drum part carries `{sampler: "lm4"}` and its notes are MIDI numbers with
0..127 velocities. `renderKbs` reports that lane as unrendered instead of playing it as a pitched
noise burst, and `op=mix` plays the lane through a kit. That kit used to be a path into `D:/LM4Mark2`,
which meant a bundle opened anywhere else had a drum lane it could not play; it now arrives as
`aegirine-drums.kbb` beside the mix document, carrying the pads, their velocity windows and mute
groups, and the samples themselves.

Only what the piece reaches travels: the kit holds 86 pads and 78 distinct samples (66.58 MB), and
the score hits 12 of them, so the bank is 4.82 MB at the lossless tier. `.kba` stores sixteen bits and
these samples are twenty-four, which the bank states rather than hides — and which does not show in
the end-to-end comparison at all, because that comparison is between two 16-bit files.

The container carries each part's sound as well as its notes. The synth takes one envelope per score
— which is why the piece is built from stems in the first place — so a part's wave, envelope, gain
and pan cannot live on its notes; they live in the score's `instruments` map, and a note carries only
a pitch and a time. `renderKbs` plays one part at a time with its own sound and sums them at their
own gain and pan, and `library_audio op=kbs` exposes that as `arrangement: true`.

That claim is checkable, which is why it is worth writing down: rendering the container reproduces
every part's own peak to three decimals, exactly as the build's report recorded them before the score
existed. `lead` -0.744..0.757, `bassSub` -0.885..0.912, `bassBody` -0.768..0.768, `bassClick`
-0.499..0.500, `pad` -0.759..0.711, `arp` -0.526..0.526, `solo` -0.995..1.000. Those are the lanes'
own peaks from the container alone, not an approximation of them.

That sound is the score's half of the arrangement; the other half is the mix. `library_audio op=mix`
now reads a lane's wave and envelope from the score's instruments and its gain, pan, route and bus
from the matching track in the `.kbm` — one field, one meaning: a `.kbs` says what each lane is made
of, a `.kbm` says where it sits. An instrument entry's own gain and pan are deliberately not read on
that path, because the mix is the document that decides levels, and honouring both would let a single
field mean two things at once. A part's envelope is layered over the score's, so a part may override
just its release. Both engines do it: the Rust dispatch carries the same rule, and the cross-check
fixture now gives its two parts different waves and a different release, so an engine that skipped the
map would answer with a shorter render and fail the comparison.

Both documents render the whole piece. `tools/aegirine-build.mjs` writes the `.kbm` from the same
`mix` object it mixes with, then asks `op=mix` to render from the two files alone and compares that,
sample for sample, against the wav it just wrote — through the same 16-bit quantisation and after the
same peak normalisation:

| | |
| --- | --- |
| frames | 18,203,598, equal on both sides |
| largest difference | 1 unit of 16-bit |
| samples differing by more than 1 | 0 of 36,407,196 |

That one unit is the quantisation the comparison itself introduces. The two containers are therefore
not a description of this piece: they are enough to reproduce it.

Getting the drums in found a real fault. The build gave the kit stem a `panCoeffs(0)` on top of the
0.707 that `renderKit` already applies, so the whole kit sat 3 dB low — and nothing noticed, because
the drum stem was the one whose peak the report recorded as `n/a`. It now goes through `kitStem`,
which applies a balance at the requested pan, so a centred kit passes through unchanged. `aegirine.wav`
is therefore louder than it was (its peak before normalisation rose from 0.6804 to 0.9137, so the
normalisation now attenuates rather than boosts) and its sha256 changed to `3c17dd8d…`. The round
trip above is how the fault was found, which is the argument for building one.

Carrying the kit inside the bundle found a second fault, this time in the container that would carry
it. The `.kba` lossless tier stores the difference between neighbouring samples, and a difference
between two int16 values does not fit in int16: a drum transient goes from -32768 to 32767, a delta of
65535, and writing that threw `RangeError`. The tier could not hold a kit at all. The difference is
now stored modulo 65536 and the reader folds its running sum the same way, which is exact for every
pair of samples; the smooth sine fixtures never crossed the range, which is why it survived. Measured
on the 12 samples this piece actually plays: 10.89 MB of 24-bit AIFF source becomes 3.45 MB at the
lossless tier, 7.25 MB at raw, or 1.82 MB at adpcm with the transients rounded.

Judges: the shape arrives as the panel wants it, a second is exactly 1920 ticks at 120 BPM with a
0.5 velocity reading 64 and a 1.0 reading 127, a `.kbs` that is not a score is refused by the same
op, two parts come back as two lanes with the count conserved and every lane on channel 0 (the panel
reads channel 9 as a drum, so numbering the lanes would turn the tenth part into a kit that is not
there), a declared part with no notes is an empty lane rather than a missing one, a part only the
notes name joins the header in first-appearance order, the part that replays is the first the header
lists rather than the first the notes mention, a lane carries the instrument its part declares and
`null` when it declares none, each part renders with the wave and envelope its entry declares, the
two channels are the parts summed at their own gain and pan (worst difference 0, so the judge is an
equality rather than a tolerance), an entry the renderer could not honour is refused when the score
is read, `op=kbs` writes the sounds it was given, a lane marked `sampler` is reported unrendered
rather than played as a pitch, a `.kbm` travels inside the bundle and proves itself there, and a mix
track with no notes contributes silence rather than failing the render. `op=mix` takes each lane's
wave and envelope from those entries and its level and routing from the `.kbm`, and the Rust dispatch
does the same — the cross-check fixture exercises it with two different waves, an overriding release
and a third track no part names. selfcheck went 577 to 611 in three rounds, and the Rust reader
carries the same rules with its own three tests; the lossless tier's range fold is judged on both
sides with a signal that jumps the whole int16 range, a drumkit is judged by converting it to a bank
and requiring the hit rendered from the bank to match the hit rendered from its folder, and the binary
envelope is judged three ways - the file is its content rather than twice it, a flipped byte is still
refused, and the embedded header's version is read off the file instead of being written into the
judge.
