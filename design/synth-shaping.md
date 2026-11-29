# The three shaping dimensions of the synth

`deps/decoders/synth.mjs` started as four oscillator shapes and one amplitude envelope. That is
enough to write a melody and not enough to write a bass: an oscillator with no filter has the same
timbre at every velocity and every pitch, and a drum needs a frequency that moves. This note records
what was added, why each choice was made, and the contract that keeps the JS and the Rust renderers
in step.

The three additions are independent of each other and of everything that was there:

| dimension | what it does | where it sits in the chain |
| --- | --- | --- |
| `filter` | a state-variable filter per voice, one stage or two (12 or 24 dB/octave), cutoff carried by its own ADSR envelope, optional `1/sqrt(q)` resonance compensation | after the oscillator, before the amplifier |
| `pitchEnv` | a linear ramp on the note's frequency | inside the oscillator, on its phase step |
| `table` | a wavetable voice: single-cycle frames read at a morph position | in place of the oscillator |

## Why the arithmetic is only additions and multiplications

The Rust mirror in `rust/decoders/src/synth.rs` renders the same score and the selfcheck compares the
two digests byte for byte (law 9, `rust-parity.md`). The one existing exception is the sine
oscillator, which needs `sin` by definition; it is judged within a tolerance and the tolerance is
stated in the judge itself.

A new dimension that called a transcendental would add a second exception, and a table of exceptions
is not a contract. So every new path was designed against one rule: additions, subtractions,
multiplications and divisions - plus one square root, which is not an exception to it. IEEE-754
requires `sqrt` to be correctly rounded, so it yields the same double on both sides; the sine does
not, which is why the sine is the only thing judged within a tolerance. Two places where the rule
forced a decision:

**The filter needs `tan(pi * fc / fs)`, and it does not call one.** A topology-preserving
state-variable filter (Zavalishin's TPT form) is parameterised by `g = tan(pi * fc / fs)`. This
implementation carries `g` as the [3/2] Pade approximant instead:

```
tan(x) ~= x * (15 - x*x) / (15 - 6*x*x)
```

Four operations, so both sides compute the same double. It agrees with `tan` to 0.01 percent up to
`x = pi/4` (a cutoff of `fs/8`) and to 0.6 percent at `x = 1.2` (a cutoff of `0.38 fs`). The cutoff is
clamped below `0.45 fs`, which keeps the argument clear of the approximant's pole at `pi/2`. The
`tan_approx` test pins the error over the range the filter actually uses.

**The cutoff envelope moves in multiples, not in semitones.** A cutoff that sweeps in semitones needs
`2^(x/12)`, which is a `pow`. A cutoff that sweeps as a multiple of its resting value needs nothing:
`cutoff * (1 + amount * env)`. `amount` is therefore a relative change at full envelope - `9` sweeps
a 400 Hz resting cutoff up to 4 kHz at the attack - and the clamp at 20 Hz keeps a negative amount
from driving the filter to a stop.

## The filter

One filter per voice, not one per score: two notes of the same pitch are two filters with their own
state, which is what makes a stacked bass sound like two strings rather than one.

```
g  = tanApprox(pi * cutoff / fs)
k  = 1 / q                      (q defaults to 1/sqrt(2), a Butterworth response)
a1 = 1 / (1 + g*(g + k))
a2 = g * a1
a3 = g * a2

v3 = x  - ic2
v1 = a1 * ic1 + a2 * v3
v2 = ic2 + a2 * ic1 + a3 * v3
ic1 = 2 * v1 - ic1
ic2 = 2 * v2 - ic2

lowpass  = v2
bandpass = v1
highpass = x - k * v1 - v2
```

The TPT form was chosen over a direct-form biquad for one reason that matters here: the cutoff moves
every frame under its envelope, and a TPT filter stays stable while its coefficients change, where a
direct-form biquad can ring or blow up when its poles move faster than its state settles.

The coefficient block is recomputed every frame rather than every N frames. A coefficient that lags
its own envelope is the difference between a plucked bass and a smeared one, and the recomputation is
a handful of multiplications.

The filter's envelope is its own shape:

```
filter: { type: "lowpass" | "highpass" | "bandpass", cutoff, q?, env?: { amount, a, d, s, r } }
```

It does not inherit the amplitude envelope. A plucked bass wants the amplitude to hold while the
cutoff falls; inheriting the amp's release would move both at once. The default shape is
`a 0.001 / d 0.15 / s 0 / r 0.05` - fast open, slow close, nothing left to hold.

### One stage or two, and the compensation

```
filter: { type, cutoff, q?, slope?: 12 | 24, comp?: true, env?: { amount, a, d, s, r } }
```

`slope` is an order of a filter, not a number to interpolate, so a value in between is refused where
it was written: `unknown filter slope 18 (12, 24)`. `24` runs the same stage a second time - the same
coefficients, a second pair of integrators (`ic1b`, `ic2b`). Two identical stages in series is what
24 dB/octave means here.

The Q is **split, not shared.** A fourth-order Butterworth ladder puts `1/(2 cos(3 pi/8))` and
`1/(2 cos(pi/8))` - 0.5412 and 1.3066 - in its two stages, and those two numbers multiply to
`1/sqrt(2)` to the last bit. That product is what lets `q` keep one meaning at both slopes: both
stages are scaled by `q/(1/sqrt(2))`, so a `q` of `1/sqrt(2)` is exactly the Butterworth response and
a larger q raises the pair's resonance without changing its shape. The two constants are written out
as literals because `cos` would be a libm call on the render path.

Sharing one `k` instead, which is what this did first, makes the resonance add: two stages of the
same Q peak where a single stage was flat, so 24 dB read -6 dB at its own cutoff instead of -3 dB, and
at `q = 0.9` it came out *louder* than the one-stage filter - rms 0.11027 against 0.10691 on a 110 Hz
saw.

`comp` scales the input by `1/sqrt(q)` once, before the first stage. It is the middle of three
answers: doing nothing lets a `q` of 4 drive a peak four times the passband into the output clamp,
and dividing by `q` would flatten the peak while leaving the passband quieter than the peak it was
meant to sit above. `1/sqrt(q)` takes half, so the peak becomes `sqrt(q)`. Measured: at `q = 4` the
peak goes 0.44659 to 0.22330, a ratio of exactly 0.5, and the ratio of the `q=4` peak to the `q=1`
peak halves from about 4 to about 2.

`sqrt` is the one operation outside addition, subtraction, multiplication and division in this path,
and it does not weaken the bit-identical contract: IEEE-754 requires it to be correctly rounded, so
the JS side and the Rust mirror compute the same double. A two-stage compensated score digests
`ed66a30354d4c6313f78a1fa9eaaaaa1` on both sides - a different render from the `b479c663` one that
shared a single damping - and with both fields absent the older digests
(`1a0f077cbb06a8ea36fa141062042df6`, `01280922e36e9e18549512c521e9f0f1`) are unchanged, which is
what says the second stage went in without moving the first one.

**A measurement that went the wrong way first.** The obvious judge for "24 dB is darker" compares the
root mean square of a filtered saw, and it came out backwards twice. At `q = 0.9` the two-stage filter
was louder; at `q = 1/sqrt(2)` with a 300 Hz cutoff it was quieter by only four percent, because a
110 Hz saw keeps almost all of its energy below 300 Hz, where both filters pass. The cutoff has to go
under the fundamental for the measurement to be about the stopband: at 60 Hz the same comparison reads
0.01047 against 0.02631.

## The pitch envelope

```
pitchEnv: { amount, time }
```

The note's own pitch is the frequency at the moment of the attack, and `amount` is where the ramp
takes it. `-0.75` ends at a quarter of the start, two octaves down; `0` turns the ramp off. A kick is
a sine with `pitch: 69, pitchEnv: { amount: -0.75, time: 0.06 }` from a starting note two octaves
below that.

The ramp is linear in frequency, not in pitch. Over 60 ms the two are audibly different: a linear
frequency fall sounds like a drum machine, a linear pitch (log frequency) fall sounds like a synth
slide. Linear in frequency is also the one that needs no `pow`, which is why it was the shape chosen
rather than the shape that happened to be easiest.

The ramp is applied to the oscillator's phase step, not to its phase, so the waveform stays continuous
across the sweep and the note does not click when the frequency jumps at the start.

## The wavetable voice

```
score.tables = { [name]: { frameSize, layers, frames: [{ morph, layers: [Float32Array] }] } }
note.table  = name            // resolved before wave, after sample
note.morph  = 0..1            // position across the frames; default 0
note.layer  = integer         // harmonic layer; left out, it is chosen so the note does not alias
```

A note may name a `wave`, a `sample` or a `table`. The precedence is `sample`, then `table`, then
`wave`, because a caller that attached a payload meant it.

The layer is chosen by the same rule the table builder documents: the richest layer whose top partial
(`(frameSize >> 2) >> layer` times the note's frequency) still fits under Nyquist. The selfcheck
checks the two implementations agree by rendering a note once with the layer left out and once with
the layer named, and comparing digests.

The reader is duplicated rather than imported. `synth.mjs` does not import `wavetable.mjs`: keeping
the synth free of the table builder is what lets it be mirrored in another language without dragging
the builder along. The duplication is one 20-line interpolation, and it is held by a selfcheck line
that compares the two functions over 4000 points of phase, morph and layer and requires a worst
difference of zero.

## What the Rust side does with these

The filter and the ramp are ported operation for operation, and the contract is bit identity: the
selfcheck renders a three-note score - one swept lowpass, one highpass, one bandpass - and requires
the same md5 on both sides (`1a0f077cbb06a8ea36fa141062042df6`).

The sampled and wavetable voices are refused by name on the Rust side:

```
a sampled voice needs the score's sample table, which a json score cannot carry
a wavetable voice needs the score's frame data, which a json score cannot carry
```

That is a difference in what a JSON score can carry, not in the arithmetic: the JS side holds those
tables in memory, and a decoded PCM table or 2048 frames of single-cycle data is not something a score
file transports. Refusing by name is the honest version of that difference; the earlier behaviour was
to ignore the field and render the fallback wave, which is an audible lie.

## The refusals

Six sentences, each naming the thing that was wrong:

```
a filter needs { type, cutoff, q?, env? }
unknown filter "notch" (lowpass, highpass, bandpass)
a filter needs a positive cutoff (got 0)
a pitch envelope needs { amount, time }
a pitch envelope needs a numeric amount
a pitch envelope needs a positive time
```

plus, on the JS side, `unknown table "x" (the score declares ...)` and the shape refusals from
`resolveTables`: a table with no frames, a frame with no layers, frames whose layer counts disagree,
and a layer whose length is not the declared frame size. A cutoff envelope takes only finite numbers
in both readers, so a string in a numeric slot is ignored on both sides rather than being carried
into a comparison.

## What was measured

The selfcheck grew from 505 to 527 items. The ones that are measurements rather than shape checks:

- the pitch ramp: the exported `pitchEnvAt` at four points, and the rendered fundamental by
  autocorrelation ending at 110 Hz for an A4 note with `amount: -0.75`
- the filter family: brightness (the rms of the first difference) for the three types on one saw,
  and for one lowpass at 300 Hz against 6000 Hz
- the cutoff envelope: brightness at the attack against brightness after the envelope has closed
- the table reader: 4000 points, worst difference zero against `wavetable.mjs`
- the morph axis: two positions of one table differ by up to 0.97 in a single sample
- the layer: automatic equals named
- the identity: a score rendered bare, with null fields, and with a filter gives two equal digests and
  one different one
- both sides: the filtered and swept score, bit identical

## Automation

A note carries one value per parameter, which is enough for a plucked bass and too little for anything
that moves: a filter that opens over four bars, a table whose morph position walks through a section.
The score therefore carries a second layer - named lanes of breakpoints, in the same second-based time
as the notes:

```json
"automation": [
  { "param": "cutoff", "points": [{ "t": 0, "value": 4200 }, { "t": 0.12, "value": 800 }, { "t": 0.3, "value": 260 }] },
  { "param": "morph",  "points": [{ "t": 0, "value": 0 }, { "t": 0.3, "value": 1 }] }
]
```

**Two parameters, and they are the two the shaping dimensions already have.** `cutoff` is an absolute
frequency in Hz; `morph` is a table position in 0..1. `gain` and `pan` were left alone: those belong to
the mixer, which has its own automation and reads it per clip.

**A lane replaces the resting value rather than adding to it.** The filter's own envelope still
multiplies whatever arrives, so a sweep and a pluck compose: the lane says where the cutoff sits at
this instant, and the envelope says how far above that it opens at the attack.

**The read is one multiply-add.** Between two points `a` and `b` the value is
`a.value + (b.value - a.value) * ((t - a.t) / (b.t - a.t))`; before the first point it holds the first
value, after the last point it holds the last. No `pow`, no interpolation table, so the bit-identical
contract with the Rust mirror still holds. The digest of a score with both lanes filled is
`01280922e36e9e18549512c521e9f0f1` on both sides, and taking the lanes out moves it to
`8993b77e604fe56c530dd81055aaafa7`.

**Points must already be in time order.** Sorting them silently would hide a lane that reads backwards,
and a curve whose shape depends on whether somebody remembered to sort is a trap for the next reader.
The refusal names the two times: `automation lane "cutoff" has points out of time order (t 0.5 then 0.2)`.

**The Rust side parks the morph lane.** A json score cannot carry table frames, so that side has no
table for a morph position to move; it parses the lane and lets it change nothing. Accepting and parking
is what keeps one score rendering the same on both sides instead of one of them refusing it.

## The project layer carries them

`daw.mjs` passes all three through. An instrument may carry `filter`, `pitchEnv` and a `table` naming
an entry in the set handed to the renderer, and a note may override any of them for itself, so one
track can hold a plucked bass and a held note without splitting in two. Three properties are worth
naming because each is a place this could have gone wrong quietly:

**The fields are spread only when the note names them.** `expandClip` builds each note by spreading
the keys the note actually has. Spreading `filter: undefined` unconditionally would overwrite the
track's filter with nothing and turn a plucked bass into a bare saw, with no error anywhere.

**The table set rides in `deps`, not in the document.** A table is 2048 samples a frame; a container
of bars and notes should not carry that, and a table can be rebuilt from its recipe at any time. The
project stores the NAME, and a track that names a table the renderer was not handed is refused with
both names in the sentence rather than rendered with the fallback oscillator.

**The oscillator name is checked when the project is read.** A project that asks for an oscillator
nobody has now hears about it where it was written, instead of being defaulted to a square by the
renderer.

`projectBars` was also wrong, and the piece is what found it: a clip's notes carry seconds and its
`atBar` carries bars, and the function added them. It reported a 32-bar piece as 55 bars long, which
nothing in the audio could reveal. The selfcheck now pins the conversion: a one-bar note at bar 1
makes a project two bars long.

### A clip can carry a lane too, and the curve is still one

A curve drawn on a clip belongs to that clip: copying the clip copies the curve, and two clips on one
track no longer have to sweep together. What it does not become is a second lane. A stem is rendered
by one `synthesize` call, and that call follows one lane per parameter, so `automationScore` folds the
clip points into the track's curve rather than handing over two:

```
track lane points  ─┐
                    ├─  sort by bar, clip wins a shared bar  ─→  one lane, in seconds
clip lane points   ─┘
```

**Both are on the absolute bar axis,** which is what makes folding a merge instead of a re-timing.
A clip's point says "bar 1.2", not "0.2 into this clip", so moving the clip does not move the curve
and the document keeps one axis for time.

**A bar two sources both state keeps the clip's point.** Keeping both would put two points on one bar,
and the reader divides by the span between them - a zero, hence a NaN cutoff, which is a silent
dropout rather than a louder note. The clip wins because it is the more specific statement.

**Two clips carrying the same parameter's lane may not overlap.** With one curve to hold, one of the
two would have to be dropped without saying so. The refusal names both: `track "lead" clips 0 and 1
overlap and both carry a cutoff lane, and one stem follows one cutoff curve`.

**`gain` and `pan` stay track-only.** They are sampled once per stem because the mixer multiplies one
of each; a per-clip gain needs the stem cut per clip, which is a separate layer. The refusal says
that: `a clip on "lead" carries a gain lane, and the mixer multiplies one gain and one pan per stem
rather than a curve per clip`.

Measured rather than asserted: two clips on one track at 120 BPM, one sweeping 4000 Hz down to 400
across its own bars and the other sweeping back up, fold to four points at t = 0, 0.4, 2 and 2.4 s,
and the stem differs from the same project with the lanes taken out.

## The piece that uses them

`D:/DaShaoHuo/cache/tmp/shaped/` - a 32-bar piece at 140 BPM in D minor, rendered from a `.kbd`
project through this layer. Five tracks: a kick with a two-octave ramp and a lowpass, a sine sub, a
sixteenth-note bass through a lowpass whose cutoff closes between the notes, an arp on the pulse table
whose morph position walks across the whole table from bar 8 to the end, and an organ-table pad.

| | |
| --- | --- |
| audio | 55.046 s, 2,427,516 frames, 9,710,108 bytes, peak 0.8831 (normalised to -1 dBFS) |
| project | 58,459 bytes of `.kbd` |
| render | 1.1 s for five stems and a mix |

The acceptance is in `analyze.mjs` next to it, and it reads the file rather than trusting the receipt.
Each track is re-rendered on its own from the project and measured at a frequency only it should own:

| track | frequency | its own stem | next-loudest stem | ratio |
| --- | --- | --- | --- | --- |
| kick | 48.0 Hz | 0.00405 | sub 0.00009 | 45.6 |
| sub | 73.4 Hz | 0.12384 | kick 0.00009 | 1376.9 |
| bass | 116.5 Hz | 0.00519 | kick 0.00257 | 2.0 |
| arp | 440.0 Hz | 0.00093 | bass 0.00005 | 18.4 |
| pad | 220.0 Hz | 0.02857 | kick 0.00039 | 73.5 |

and the four section changes the markers promise all show up in the mix: the arp at 440 Hz rises 12.8
times when it enters at bar 8, the pad at 220 Hz rises 96 times at bar 16, the arp's octave at 880 Hz
rises 20.5 times at bar 24, and 48 Hz falls 26 times when the kick stops at bar 28. The kick's own
first hit starts at A3 (0.11053 in the first 20 ms) and ends at 48 Hz (0.14034 from 80 to 200 ms).

The bass ratio of 2.0 is the honest number to keep an eye on. It is a sixteenth note with a closing
filter against a kick that leaks a swept sine through everything, and a coherent measure over four bars
favours the longer note; the bass owns its frequency, but by the least margin of the five, which is
what a mix with the bass at 0.62 gain through a 340 Hz cutoff sounds like.

## Still not done

- The two stages of a 24 dB filter share one `q`, so the pair's resonance is the square of a single
  stage's rather than the distribution a Butterworth ladder uses. Splitting the Q between the stages
  is the next refinement; the honest label today is "two identical stages", which is what it is.
- A table set can come from a file now: `library_audio op=synth` takes `tablesFile`, a JSON object of
  name to wav path, and reads each one back through `readTable`. The round trip is float32 rather than
  exact — `buildTable` produces doubles, the table wav stores 32-bit floats, so a built table read back
  from disk lands within 2^-24 of itself (measured at 6e-8 on the first attempt, which is that eps and
  nothing else). What is still missing is a PROJECT carrying the set: `.kbd` stores a table name and
  the tables ride in `deps`, so a project that wants a custom table needs the wav beside it and no
  field in the document says where.
- ADSR is still the track's. A clip may carry `wave`, `table`, `filter` and `pitchEnv` — they are laid
  under that clip's notes as defaults, and a note that names one wins — but `synthesize` takes one
  envelope per stem, so a per-clip ADSR needs the stem cut per clip. That is per-clip stems, and it is
  also what a per-clip `gain` would need.
- Automation is linear only. An eased curve - the shape most filter sweeps actually want - needs a
  fourth operation per point or a curve type, and neither is in yet.

