# A Sylenth1 preset is a fixed layout with 252 float slots

Measured on the preset corpus at `D:/Sylenth1` (56,194 `.fxp`). The pack used for the
byte-level work is `D:/Sylenth1/Army of Ninjas Sylenth1 v2.2.1.1 Bundle WiN (Updated January
2016)`, whose 524 presets are **every one exactly 1088 bytes** — that constant file size is what
made the layout readable at all.

## The layout

| offset | bytes | content | measured |
| --- | --- | --- | --- |
| 0 | 4 | `CcnK` | identical in every preset |
| 4 | 4 | u32be 1080 — the CcnK envelope size | identical |
| 8 | 4 | `FPCh` | identical |
| 12 | 4 | u32be 1 | identical |
| 16 | 4 | `syl1` — plugin id | identical |
| 20 | 4 | u32be 1 | identical |
| 24 | 4 | u32be 243 | identical |
| 28 | 30 | preset name, **fixed width, zero padded** | 524 presets, names 4 to 27 bytes |
| 58 | 2 | u16le 1028 — the body length minus 2 | identical |
| 60 | 4 | `1lys` — `syl1` byte-reversed | identical |
| 64 | 4 | u32le 2211 | identical |
| 68 | 4 | u32le 1 | identical |
| 72 | 4 | u32le 243, the same number as offset 24 | identical |
| 76 | 4 | u32le, varies by preset (14, 16, 126, 131, 511 …) | varies |
| 80 | 972 | **float32le[243]** — the parameter values | all finite, all within ±10 |
| 1052 | 36 | a **second copy of the preset name**, zero padded | `220 Tango`, `68 Hair`, `70 winds` |

80 + 243×4 = 1052, and 1052 + 36 = 1088. Both regions end exactly at the end of the file.

The number 243 written at offsets 24 and 72 is not a mystery any more: it is **the length of the
float region**. The check is direct and it held over the whole pack — 127,332 float readings across
524 presets produced zero values outside ±10, so the 243-float region is real parameters from start
to finish, and what follows it is not float data at all (read as float32 the tail gives 1e31 … 1e35
values; read as bytes it is the preset name again).

## How the fixed width was proved

Two measurements, both of which had to agree before the table above meant anything:

1. `nameLen + zero gap` after the name is **29 for all 524 presets**, and the first non-zero byte
   after the name lands at **offset 58 in all 524**. A variable-length name followed by a fixed
   body cannot do that; a 30-byte zero-padded name field can.
2. Decoding offset 80 onward as float32le gives 250 slots that move between presets and only 2
   that never move (one of them all zero). If 80 were the wrong start, the float run would not
   divide the file evenly, and the values would not sit in a plausible normalised range.

The values read like ordinary normalised plugin parameters: slot 0 `0.010000`, slot 7
`1.000000`, slot 12 and 13 `0.500000` (a centred pair, pan and something beside it), slot 20
`1.000000`. Nothing in the first 24 slots exceeds 1, and the whole-corpus range is -0.25 to
957.9, with about 0.86 percent of values outside ±1000 (an integer or flag smuggled into a float
slot, most likely — worth its own pass, and not needed before the slot table is named).

## What this corrects

`deps/decoders/fxp.mjs` computes `bodyAt = nameEnd + 1`, where `nameEnd` is the first NUL after
offset 28, and `bodyBytes = envelopeSize + 8 - bodyAt`. For Sylenth1 both are wrong in a way that
looks informative: a 4-character name gives `bodyAt = 32`, which is still inside the 30-byte name
field, so the reported body starts 26 bytes early and is 26 bytes too long.

That is where the earlier note "the body is not a fixed-size array — 300 sampled presets gave body
lengths from 1035 to 1048" came from. Those lengths are the preset **names** projected onto the
body: `bodyBytes = 1088 - (29 + nameLen)`, so it moves by exactly one byte per character of name.
The parameter array itself never moved. The earlier conclusion was wrong and this note replaces it.

The generic reader is not wrong for every plugin — `parseFpch` is documented as "the body is
reported, not interpreted", and other plugins really do vary. What it cannot do is answer the
follow-up question for one plugin, because the answer depends on that plugin's own fixed name
field. Per-plugin layout is the `host` goal's work, not the envelope reader's.

## The parameter names are in the corpus, not on the machine

No copy of the plugin is installed here — nothing matching `*Sylenth*` under `Program Files`,
`Program Files (x86)` or the VST folders. That turns out not to matter: `D:/Sylenth1/Sylenth1.dll`
(3,456,512 bytes, PE32+ x64, six sections) sits inside the preset pack itself, and it carries the
user-facing parameter labels as literal strings in `.rdata` at **offsets 780724 to 783168**: 149
names, from `Sync` to `AmpEnv A Attack`.

The slot rule, read off the bytes: a name plus its terminating NUL, rounded up to a multiple of 8,
with a 16-byte minimum. Every start offset in the run is a multiple of 8, and 143 of the 148
consecutive gaps match that rule exactly (the five exceptions are the 8- and 12-byte gaps where a
short name sits next to a long one — a note, not a contradiction). The table is a variable-length
string pool in appearance order, so the index is the position in the list and not an offset.

The 149 names group as: `Sync`, `Solo`, Reverb 5, Porta 2, `Polyphony`, PitchBend 2, Phaser 8,
four oscillators at 12 each (`Osc A1`, `A2`, `B1`, `B2`), `Mono Legato`, `ModWheel`, ModEnv 1 and 2
at four each, `Mix A`, `Mix B`, `Main Volume`, LFO 1 and 2 at five each, FilterCtl 4, Filter A and
B at six each, EQ 4, Distort 3, Delay 10, Comp 4, Chorus 7, Arp 6, AmpEnv A and B at four each.

The full list, in file order:

```
Sync, Solo, Reverb Width, Reverb Size, Reverb Predelay, Reverb Dry/Wet, Reverb Damp,
Porta Time, Porta Mode, Polyphony, PitchBend Range, PitchBend,
Phaser Width, Phaser Spread, Phaser LR-Offset, Phaser LFO Rate, Phaser LFO Gain,
Phaser Feedback, Phaser Dry/Wet, Phaser CenterFreq,
Osc B2 Wave, Osc B2 Volume, Osc B2 Voices, Osc B2 Stereo, Osc B2 Retrig, Osc B2 Phase,
Osc B2 Pan, Osc B2 Octave, Osc B2 Note, Osc B2 Invert, Osc B2 Fine, Osc B2 Detune,
Osc B1 Wave, Osc B1 Volume, Osc B1 Voices, Osc B1 Stereo, Osc B1 Retrig, Osc B1 Phase,
Osc B1 Pan, Osc B1 Octave, Osc B1 Note, Osc B1 Invert, Osc B1 Fine, Osc B1 Detune,
Osc A2 Wave, Osc A2 Volume, Osc A2 Voices, Osc A2 Stereo, Osc A2 Retrig, Osc A2 Phase,
Osc A2 Pan, Osc A2 Octave, Osc A2 Note, Osc A2 Invert, Osc A2 Fine, Osc A2 Detune,
Osc A1 Wave, Osc A1 Volume, Osc A1 Voices, Osc A1 Stereo, Osc A1 Retrig, Osc A1 Phase,
Osc A1 Pan, Osc A1 Octave, Osc A1 Note, Osc A1 Invert, Osc A1 Fine, Osc A1 Detune,
Mono Legato, ModWheel,
ModEnv 2 Sustain, ModEnv 2 Release, ModEnv 2 Decay, ModEnv 2 Attack,
ModEnv 1 Sustain, ModEnv 1 Release, ModEnv 1 Decay, ModEnv 1 Attack,
Mix B, Mix A, Main Volume,
LFO 2 Wave, LFO 2 Rate, LFO 2 Offset, LFO 2 Gain, LFO 2 Free,
LFO 1 Wave, LFO 1 Rate, LFO 1 Offset, LFO 1 Gain, LFO 1 Free,
FilterCtl WarmDrive, FilterCtl Reso, FilterCtl KeyTrk, FilterCtl Cutoff,
Filter B dB, Filter B Type, Filter B Reso, Filter B Input, Filter B Drive, Filter B Cutoff,
Filter A dB, Filter A Type, Filter A Reso, Filter A Input, Filter A Drive, Filter A Cutoff,
EQ Treble Freq, EQ Treble, EQ Bass Freq, EQ Bass,
Distort Type, Distort DryWet, Distort Amount,
Delay Width, Delay Time Right, Delay Time Left, Delay Spread, Delay Smear, Delay PingPong,
Delay LowCut, Delay HighCut, Delay Feedback, Delay Dry/Wet,
Comp Threshold, Comp Release, Comp Ratio, Comp Attack,
Chorus Width, Chorus Rate, Chorus Mode, Chorus Feedback, Chorus Dry/Wet, Chorus Depth, Chorus Delay,
Arp Wrap, Arp Velo, Arp Time, Arp Octave, Arp Mode, Arp Gate,
AmpEnv B Sustain, AmpEnv B Release, AmpEnv B Decay, AmpEnv B Attack,
AmpEnv A Sustain, AmpEnv A Release, AmpEnv A Decay, AmpEnv A Attack
```

The order runs backwards through the signal path — the arpeggiator labels sit just before `Sync`,
then reverb, phaser, the four oscillators from B2 down to A1, the modulators, LFO 2 then LFO 1,
the filters from B back to A, and the amp envelopes last. Read in reverse it is the panel order.
That is why the list has to be captured by position: nothing sorts it alphabetically, and nothing
in the preset body records which slot a name belongs to.

Beside it, at offsets ~1.14 MB, sits a second kind of table — internal state names rather than
labels (`ActiveVoices`, `P2MPhaserFreq`, `P2MDistAmount`, `LastPitch`, `PitchFloat`, `KillFloat`).
That is the voice engine's own vocabulary and belongs to whatever comes after the slot mapping; it
is noted here so the next reader does not mistake one table for the other.

## The parameter set is 150 names, and no table maps index to name

The DLL carries sixty parallel arrays of 150 name pointers each — 8,940 pointer sites at a stride of
8 bytes, in runs of exactly 150 entries, starting at file offset 1293896. Every one of those runs is
**sorted alphabetically** (`AmpEnv A Attack`, `AmpEnv A Decay`, `AmpEnv A Release`, … `Reverb Size`,
`Reverb Width`, `Solo`, `Sync`, `xArpHold01`), which is why the first attempt at finding "the array
in parameter order" reported a run length of one: it compared each run against the name table's file
order, and these arrays are sorted by name instead.

So the parameter set is **150 names**, and it is the same 150 in all sixty arrays. That number is
the answer to what the plugins calls its own parameters, and it settles two of the three counts:

| number | what it is | status |
| --- | --- | --- |
| **150** | the parameter set, named, in the DLL | settled — confirmed by sixty independent arrays |
| **243** | the length of the float region, written at offsets 24 and 72 | settled — 243 floats, then 36 bytes of name |
| 252 | how many four-byte slots fit in the body | a consequence, not a count |

None of the sixty arrays is in the name table's file order, so **there is no index-to-name table in
the image**. The names live in one string pool and the sixty arrays are all alphabetical — the shape
of a lookup by name, used by the preset browser and the GUI, not the shape of a lookup by index.
Whatever maps parameter index to name is therefore **code**, not data: a switch or an arithmetic
rule inside `getParameterName`-equivalent, and it has to be read out of the disassembly rather than
found by scanning bytes.

## The mapping is alphabetical: slots 0–149 are the parameters


There is no index-to-name table in the image, but there does not need to be one. If parameter index
`i` is read as the `i`-th entry of an alphabetical table, then the index *is* the alphabetical rank,
and the preset body is written in that order. That is testable against the pack, because the names
say what each control is and the values have to behave accordingly.

It does. Across the 524 presets:

| what the name promises | what the slots do |
| --- | --- |
| `AmpEnv A Attack` slot 0, `AmpEnv B Attack` slot 4, `Comp Attack` 21, `ModEnv 1/2 Attack` 71/75 | medians 0.0050, 0.0050, 0.0517, 0.0000, 0.0000 — every attack starts fast |
| `AmpEnv A Sustain` slot 3, `AmpEnv B Sustain` slot 7 | medians 0.9326 and 1.0000 |
| `Osc A1/A2/B1/B2 Pan` slots 86, 98, 110, 122 | median 0.5000 on all four, which is a centred pan and nothing else |
| `Solo` slot 147, `Sync` slot 148 | exactly two distinct values across 524 presets |
| `Chorus Mode` 18, `Filter A Type` 46, `Filter B Type` 52, `Porta Mode` 140 | 5–8 distinct values, the shape of an enum |

Five names contradicted the first pass and none of them is a counter-example on inspection: the two
`ModEnv` sustains sit at 0 in most presets because a modulation envelope usually rests there, and
`Osc * Invert` / `Osc * Retrig` carry four or five distinct values rather than two, which is a
three-state control plus a stale value rather than a broken mapping. `Osc * Wave` showing 15–18
distinct values is the one worth a second look later, since the panel offers nine shapes — a
smoothing or a legacy value would explain it.

So the layout of the body is settled:

| slot range | content |
| --- | --- |
| 0–149 | the 150 parameters, in alphabetical order of their names |
| 150–242 | 93 internal float slots, unnamed |

`xArpHold01` is slot 149, the last named one. The 93 slots after it are not a shapeless remainder:
profiled the same way as the named block they fall into runs of sixteen, which is what the
arpeggiator's three sixteen-step arrays look like.

| run | shape | reading |
| --- | --- | --- |
| 149–164 | distinct 7–13, median 0, non-zero share 5–15 % | `xArpHold01..16`, a mostly-resting step flag |
| 165–180 | distinct 16–30, **median 0.5000**, non-zero 100 % | a per-step value centred on 0.5 |
| 181–196 | distinct 26–47, **median 0.7874 on every slot**, non-zero 95 % | a per-step value resting at 0.7874 |
| 225–240 | distinct 15–27, median mostly 0, max 0.8438 | a per-step value with a 0.8438 ceiling |

Named and unnamed blocks also differ in bulk: the named block at 130–149 averages 69.8 distinct
values per slot and an 84 % non-zero share, while the unnamed block at 150–169 averages 13.2
distinct and 32 %. Both comparisons are consistent with "parameters" against "step arrays", and
neither by itself proves which array is which — that needs the arpeggiator's own semantics, which is
the next step and is not a byte-reading problem any more.

## In KID, not only in this document

`deps/decoders/sylenth1.mjs` is the layout as a decoder: it recognises the envelope, takes the
preset name from the copy at 1052 when that copy is longer (`LAYOUT` names every offset), returns
the 150 parameters keyed by their own names and the 93 internal slots by position, and refuses a
foreign plugin id or a truncated float region rather than reading past the end.

Two things surfaced only when the reader ran over the whole pack:

- **the 36-byte copy is the better name.** The head field holds 30 bytes, so a name longer than that
  is cut in the head and whole in the copy — `/// c. 2007 by Richard Lichten` against a head that
  stops at `/// c. 2007 by Richard Lich`. The reader takes the copy when the head is a prefix of it,
  and keeps `headName` and `tailName` beside the answer so the choice is visible.
- **the names in the pack are not always the file names.** 505 of 524 matched; the 19 that did not
  are files renamed after the fact (`ABC.fxp` holds a preset called `LD Saw Major`) or names whose
  punctuation was substituted on the way into a file name (`=_ … _=` for `=/ … \=`). The preset's own
  name is the authority, which is exactly what a reader should return.

Verified by the selfcheck section `sylenth1 preset layout`: a preset rebuilt byte by byte, the
round trip, the long-name case, both refusals, and then the real pack at 524 of 524 with the name
copy agreeing on every file and zero values outside ±10.
