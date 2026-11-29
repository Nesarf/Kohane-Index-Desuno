# Two FL Studio demo projects, read by KID

Two projects from FL Studio's own demo songs, kept for study and never modified. They are the third
and fourth FLP samples this project has read (the first two are the Alice and Yu studies in
`research/notes/2026-11-22-flp-study-alice-and-yu.md`), and they matter here for one reason beyond
their arrangement: reading them found a real fault in `lib/flp.mjs`.

## The fault they found

Every text event was decoded as UTF-16LE. FL Studio 12 and later do write these as UTF-16LE, but 11
and earlier wrote single-byte Latin-1 into the same event ids, and the FLP header does not say
which. Both files here are 10 and 11, so every name came out as unreadable characters: `44 52 55 4D
53` is "DRUMS" in Latin-1 and "剄䵕S" read as UTF-16.

No judge noticed, because none of the judges looked at whether a name could be **read** - they
checked byte-exact round trips and event counts. That is the shape of the gap: a reader can be
correct about every byte and still unable to tell you what is in the file.

The decoder now asks three questions in order (`textOf` in `lib/flp.mjs`): is the second byte zero
(UTF-16LE), does the Latin-1 reading come out printable (Latin-1, which also settles `"VOX\0"` - four
bytes, even length, one high byte zero, which a byte-count rule called UTF-16 and rendered "佖X"),
and otherwise UTF-16LE. The case it cannot settle is a one-character non-ASCII name, and the comment
says so rather than pretending the rule is total.

## AuraQualic - DATA (FL Studio Remix)

| | |
| --- | --- |
| container | FL 10.0.0, ppq 96, 2,739 events, 515,359 bytes |
| tempo | **not read** - see below |
| channels / mixer tracks / plugin blobs | 43 / 105 / 61 |
| patterns | 20 |
| mixer tracks named | 27 |
| samples referenced | 17 |

Names worth knowing: patterns `Main Bass`, `Sidechain Kick`, `Sidechain Noise Kick`, `Harmless PAD`,
`Virus PAD 01`, `Pink Noise`, `Low Drone`, `Solo Lead`, `FL-chan Dance`; tracks `Kick`, `Loops`,
`Clap`, `Sidechain`, `Main Vocal`, `PAD FX +FO`, `LD SID BIATCH`, `Signal Lost FX`.

Its samples come from three places - the project's own folder, `Packs\Legacy\Dance`, and
`Packs\Vintage` - and one of them is `Miku Hatsune Vocal_s.wav`. The plugin names are the stock
ones: Fruity Flanger, Fruity Compressor.

This is a remix of a vocal-led track: a sidechained kick pair, a pad layer over it, and the vocal
carried as a sample rather than sung through a synth. For an arrangement reference that is the
useful part - the whole low end is one kick plus one bass, and everything else is above it.

## RadioactiveSandwich - Homunculus

| | |
| --- | --- |
| container | FL 11.0.2, ppq 96, tempo 100, 6,364 events, 1,560,044 bytes |
| channels / mixer tracks / plugin blobs | 124 / 105 / 158 |
| patterns | 45 |
| mixer tracks named | 61 |
| samples referenced | 72 |

The mixer is organised in named groups before the individual tracks: `DRUMS`, `PERCUSSION`, `BASS`,
`LEADS`, `SYNTHS`, `PADS`, `FX`, `VOCALS`. Under them the tracks are specific - `Kick`, `hi hats`,
`Snare`, `Darbukas`, `Wood Tamb`, `Timbales`, `Vibraslap`, `Sub Bass`, `Sytrus Stabs`, `Rhodes`,
`Flute`, `Laurie Webb Ahh C`, `Formant mutation`, `Alpine Horn`, `Tuba Staccato`, `VOX SLICES`.

It is three times the event count of DATA across three times the channels, and most of that is
percussion: 23 of the 61 named tracks are drums or hand percussion, and the sample list is dominated
by single hits (`Kick_3-023`, `Snare_3-048`, `woodtambhitshake`, `Timbales`, `Vibraslap`).

The arrangement lesson is the opposite of DATA's: many thin, individually named layers rather than
few wide ones, with the vocal chopped into slices and treated as an instrument.

## What is still not read

**DATA's tempo comes back null.** The reader looks for event 156 and divides its payload by 1000;
Homunculus answers 100 from it, so the id is right for FL 11. FL 10 either writes the tempo
somewhere else or writes the event with a different width, and nothing else in the reader depends on
it - which is why it went unnoticed. Worth chasing only if a FL 10 project is ever the subject of
something rather than a sample.

**`op=events` used to give up partway through a real project.** An earlier draft of this note said
it "did not enumerate as expected", which was too soft: asking for more than about 40 records threw
`Attempt to access memory outside buffer bounds` at the two-hundredth record of Homunculus and
answered nothing at all, so the records before it became unreachable too. The cause was
`flpEventText` reading a payload that was shorter than its id requires - a fact about the file - and
letting the exception escape. It answers `known: false` for that record now, and both projects
enumerate: DATA 2,739 records of which 1,003 render, Homunculus 6,364.

The event histogram, once it could be taken, says what each project is made of. DATA's most common
ids are 218 (215), then 27, 147, 154, 235 and 236 at 105 each - 235 is the mixer-track counter, so
105 mixer tracks is the same number the summary reports. Homunculus is 218 (600), 228 (240), then
120 each of 0, 20, 21, 22, 64 and 69-71, with 64 the channel-block counter matching its 124 channels.
