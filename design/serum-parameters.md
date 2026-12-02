# A Serum preset inflates to a fixed 20,704-byte block

Measured on the preset corpus at `E:/DaShaoHuo/Moved/Xfer/Serum Presets/Presets` — 9,762 `.fxp`
files, of which 9,661 carry a `CcnK` envelope, 9,597 of those are `XfsX` and 64 are `z3ta`. The
corpus exists on this machine only because the Serum data directory
`C:/Users/Administrator/Documents/Xfer` is a junction to that drive.

## The envelope

| offset | bytes | content | measured |
| --- | --- | --- | --- |
| 0 | 4 | `CcnK` | every preset |
| 4 | 4 | u32be — **the whole file length** | 9,597 of 9,661 |
| 8 | 4 | `FPCh` | every preset |
| 12 | 4 | u32be 1 | every preset |
| 16 | 4 | `XfsX` | every preset but the 64 `z3ta` ones |
| 20 | 4 | u32be 1 | every preset |
| 24 | 4 | u32be 1 | every preset |
| 28 | n | preset name, NUL terminated, **variable width** | 1 to 28 bytes |
| 28+n | 1 | the NUL | every preset |
| 29+n | 31−n | padding | not read |
| 60 | rest | the zlib stream | every `XfsX` preset |

The size field at offset 4 is the one field whose meaning differs between producers: `fileLen`
for Serum, `fileLen - 8` for Sylenth1. It travels through `.kbi` as `fileBytes` rather than being
recomputed, which is why a Serum preset converted to `.kbi` and back keeps its own number. The
measurement agrees: `fileLen` is written at offset 4 in 9,597 of the 9,661 `CcnK` presets, and
**the 64 that disagree are exactly the 64 `z3ta` presets** — a second producer in the same corpus
with the other convention, not a corrupt file.

## The stream sits at a fixed file offset

Every one of the 9,597 `XfsX` presets in the corpus has a zlib header at **offset 60**, with no
exception. The padding line in the table above is what makes that work: the body starts at
`28 + n + 1`, the stream starts at 60, and the gap between them is `31 - n`.

Measured relative to the body, the landing point looks like it moves — it is 16 in 662 presets,
17 in 658, 14 in 621, 15 in 592, 18 in 587, 20 in 569, 25 in 562 — because it is `31 - nameLen`
and the name length is what varies. `nameLen + landingPoint` is 31 in every case. Nobody wrote a
variable-width header; a fixed header leaves the padding to absorb the name.

So a reader should read offset 60 rather than scan for a zlib header. Scanning works, and it is
what the earlier version of this note recommended, but it is the slower and weaker statement: the
scan only finds the stream if it starts inside whatever window was chosen, and a window of 64
bytes was picked precisely because the landing points were seen to stray up to 26.

A preset with a name longer than 28 bytes would break the identity by pushing the stream past 60.
The corpus tops out at 28 bytes, and whether the format allows more is not known from here.

## The inflated block

Every decompressible preset in the corpus inflates to **exactly 20,704 bytes**, which is
**5,176 float32le values**. Eight presets spanning 2,010 bytes to 1,384,727 bytes of body were
checked against that claim and all eight landed on the same length:

```
BA - Acid BP AZ            body    2010   zlibAt  16   inflated 20704
BA - Complextro AZ         body    4524   zlibAt  13   inflated 20704
PD - Ghost In The Machine  body 1384727   zlibAt   3   inflated 20704
LD PanPad                  body    9726   zlibAt  22   inflated 20704
```

`zlibAt` in that listing is the offset of the stream **inside the body**, and it moves from 3 to
22; the file offset does not move at all. See the section above.

What follows the zlib stream is extra data, and it is what makes the file large: sample material
and wavetable data. 804 presets in the corpus have bodies above 1 MB.

## The layout of the 5,176 floats

Classified over a 60-preset sample. A slot is a **sentinel** when it is NaN, infinite, or larger
than 1e7 in magnitude — a real parameter in this format stays far below that (the largest physical
quantity the corpus shows is a sample count in the low hundreds of thousands). A sentinel is
excluded from comparison rather than counted as a value, because the same slot holds a sentinel
in some presets and a real value in others.

| class | count | what it means |
| --- | --- | --- |
| constant | 4,383 | identical in all 60 presets after sentinel removal |
| constant plus noise | 25 | identical once sentinels are dropped; the differing readings were sentinels |
| parameter | 571 | still differs after sentinel removal |
| suspect | 197 | fewer than half the presets hold a value inside the bounds |

4,383 + 25 + 571 + 197 = 5,176.

The 571 parameter slots fall into three kinds, and the kinds overlap because 32 of the `0..1`
slots are whole numbers:

- 379 stay inside `0..1`, and **32 of those take only the values 0 and 1** — switches;
- 192 leave `0..1` — frequencies, durations, gains in dB;
- by how many distinct values each slot shows across the 60 presets: **257 slots have only two or
  three**, 147 have four to ten, 141 have eleven to thirty, 26 have more than thirty.

That 257 is the number to plan against: half the parameter surface is enumerations, not
continuous controls, and each enumeration needs a name table rather than a range.

## The layout is not one array

The 571 parameter slots cluster into 202 runs, and grouping runs separated by less than 40
constant slots gives 20 regions. Three of them have a structure of their own.

**Positions 0–159 are 32 records of five floats.** Taken over the first 180 positions:

```
i%5 == 0 : 33/36 are parameter slots   (92%)
i%5 == 1 : 33/36 are parameter slots   (92%)
i%5 == 2 :  5/36                       (14%)
i%5 == 3 :  1/36                        (3%)
i%5 == 4 :  0/36                        (0%)
```

Printing the first 36 groups makes the shape plain: `PP...` thirty times, `PPP..` at groups 3,
7, 14 and 15, then the pattern breaks at group 32 (`161,163`), group 33 (`165`), group 34
(empty), group 35 (`177`). So the five-float record covers 32 groups and ends at 160.

This is where the earlier report of "garbage values at offsets 4, 9, 14, 19, 24, 29, 34, 39, 44,
49, 54, 59" came from. Those offsets are all `i%5 == 4`: the last slot of each record. They are
not a stride-5 anomaly in the values, they are a stride-5 structure in the layout whose tail slot
is simply never written.

**Positions 291–2,017 are 13 small regions at a spacing of about 130.** The starts are
`291, 429, 555, 682, 812, 943, 1072, 1202, 1333, 1463, 1593, 1720, 2017` — twelve consecutive
gaps of 138, 126, 127, 130, 131, 129, 130, 131, 130, 130, 127, 297. Each region holds between 2
and 27 parameter slots. A spacing that regular over a thousand slots means a repeating record,
not a list of unrelated parameters.

**Positions 3,352–3,849 are dense and contiguous.** 312 of the 1,000 slots in 3,300–3,900 are
parameters (52%), and the `i%5` distribution there is flat (63, 65, 61, 62, 61) — the five-float
record does not apply. Runs of consecutive parameter slots reach 22, and the 22 appears twice,
separated by 26 slots. The largest single region is 3,352–3,597 with 192 parameter slots inside
246 positions.

Position 4,698–4,791 is a fourth shape: 39 parameter slots in 94 positions, 32 of them physical
quantities with more than thirty distinct readings. That is the most "analogue" region in the
block.

Everything outside those regions is constant: positions 256–3,351 have almost no parameters at
all except the thirteen small regions above.

## The 197 suspect slots are not a module's parameters

They looked like one at first. 60 presets, and exactly 11 of them hold a value in the slot
(131 of the 197 slots show precisely that count). The values they hold are zeros.

The tempting reading — "this region belongs to the FX presets" — is wrong. 59 of the 60 presets
hold at least one of these slots, and the prefix distribution of the holders is BA 45, FX 9,
LD 5. Every preset writes a different subset.

The positions come in pairs at a stride of ten (`3–4`, `13–14`, `23–24`, `33–34`, …), and the
values that are not zeros are not one thing: `-2.595e38`, `-3.69e19`, `1.5e16`, `5.96e29`, and
denormals down to `4.7e-39`. A field that was meant to carry a number would not have a value
range spanning 67 orders of magnitude across files.

The working conclusion is that these slots hold **uninitialised memory** that survives into the
saved file. It is not proved — proving it needs the same preset saved twice by the same build,
which needs a running Serum. What is proved is that the slots cannot be read as parameters: they
are not consistent enough for a name, and 49 presets leaving them untouched means a KID writer
must copy them verbatim rather than synthesise them.

## What this means for KID

The fixed inflated length is the useful fact. It means a Serum preset is a **fixed-layout
document**: read the 5,176 floats, and the same position means the same thing in every preset
(the 197 suspect slots aside, whose meaning is "whatever the producer left there").

It also means the naming problem is bounded and does not have to be solved to ship. Reading a
Serum preset into a `.kbi` and writing it back byte-identically needs no parameter name at all —
that path is already implemented and covered by the byte-exact judges on two real presets. Only
the interface needs names, and the interface needs ten or twenty of them, not 571.

Naming the rest would need one controlled comparison per slot: change one control in Serum, save,
diff the floats. The corpus can rank the slots (this document's job) but it cannot name them,
because a corpus of finished presets contains no label. Do not start that work until something
asks for the names.

## Reproducing the numbers

The census is `tools/serum-layout-census.mjs`, run as
`node tools/serum-layout-census.mjs "<corpus>" [--want N] [--emit <path>]`. It reports the
envelope survey, the inflate check, the four-way slot classification, the run and region
structure and the `i%5` test; `--emit` writes the per-slot table so a later pass does not have to
re-inflate 60 presets to look at the numbers again. The tool reads offset 60 first and falls back
to a scan, printing how many presets each path accounted for — a fallback count above zero means
the fixed offset is not holding and the note above needs revisiting.

## Open questions

- Are the suspect slots really uninitialised memory? Needs one preset re-saved by the same build.
- What are the denormal readings inside the first 32 records (`1.4e-45`, `9.2e-41`)? They read
  like small integers viewed as float32, which would make those slots a packed integer field
  rather than a parameter.
- Why does the second slot of the five-float record become a parameter in 5 of 32 groups and not
  the other 27? A per-record flag, or five records of a different kind among the 32.
- What does the data after the zlib stream look like, and can a wavetable-bearing preset round
  trip without decoding it? The wavetable side is separate work and already has a writer.
