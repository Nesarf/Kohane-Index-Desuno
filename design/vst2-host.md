# A VST2 host, and the gap that kept KID on oscillator timbres

## The gap

`library_audio op=mix` renders a score through exactly two track kinds: an oscillator
(`synth` - four waves plus filter, pitch ramp, arp and glide) and a sampled kit
(`sampler` - a `.kbb` bank keyed by MIDI number). Every arrangement built so far therefore
carried only synth timbres, and that is a real limit rather than a preference: a saw wave
cannot play a bowed-string sample, a ROMpler preset, or anything a plugin synthesises.

`rust/host` (`kid-plugin-host`) already dispatched two things - FL-native DLLs exporting
`CreatePlugInstance` (routed to `kohane-fl-host.exe`) and VST3 (through `vst3-host` 0.11.1).
A VST2 plugin had no branch at all, and reFX Nexus 3 - the ROMpler actually installed on
this machine - is VST2.4. So the path was missing, and the score renderer kept synthesising
because there was nothing else for it to do.

## What `rust/vst2-host` is

A dependency-free VST2.4 host. No crate: the ABI is a struct of function pointers a plugin
hands back, so the only requirements are the exact layout and `LoadLibraryW`.

- `AEffect` transcribed from `aeffect.h`, with the field order treated as the contract - a
  field out of order is a crash, not a wrong number.
- Entry point: `VSTPluginMain`, falling back to `main` (VST 2.3 and earlier).
- The magic is checked against `kFxMagic` (`0x56737450`) before the struct is trusted.
- Host callback answers `audioMasterVersion` (2400), sample rate, block size, process level
  (kRealtime), `audioMasterCanDo` for the MIDI and time-info strings, and the vendor and
  product strings. Everything else returns 0.
- Lifecycle: `effOpen` → `effSetSampleRate` → `effSetBlockSize` → (optional
  `effSetChunk`) → `effMainsChanged(1)`, then note-on and note-off as `VstMidiEvent`s
  through `effProcessEvents`, a block loop through `processReplacing` (falling back to
  `process`), then `effMainsChanged(0)` and `effClose`.
- Output: float32 stereo WAV, the same shape the existing `--measure` mode already reads.

```
usage: kid-vst2-host <plugin.dll> [out.wav] [seconds] [midiNote]
         [--notes <file.txt>] [--preset <file.fxp>] [--chunk <raw.bin>]
         [--chunk-offset N] [--list-params]
```

`--notes` takes a score: one note per line, `pitch start duration [velocity]`, times in
seconds. Seconds rather than ticks keeps the host free of tempo maps - whoever produced the
score already knows its tempo. Notes are bucketed by the block their on and off fall in, so
the block loop is a table lookup instead of a scan, and the render length follows the score.
Without it the host plays a single note, which is enough to prove sound and not enough to
score anything.

## The two bugs that kept every plugin silent

The host loaded plugins, described them correctly, wrote a WAV of the right length and
always reported `peak 0.000000`. I read that as "the plugin needs a preset", which was
wrong, and it cost a long detour through Nexus's preset files. The real causes were both in
the event struct, and a plain synthesiser - not a ROMpler - is what exposed them: Serum's
init patch needs no preset at all, so its silence could not be blamed on one.

**One: `kVstMidiType` is 1, not 0.** The `VstEventTypes` enum starts at 1, so a `type` of 0
is not "midi" but "invalid", and the plugin discarded every event without complaint. With
that one constant corrected, Serum went from 0 of 87 blocks to 57 of 87, peak 0.3317.

**Two: the MIDI bytes sit at offset 24, not 16.** The generic `VstEvent` has a 16-byte tail
after four `VstInt32`s, which makes offset 16 look like the payload. A `VstMidiEvent` is
longer than the generic event and puts its fields differently:

```
   0  type           4  byteSize (24 for midi)   8  deltaFrames   12  flags
  16  noteLength    20  noteOffset              24  midiData[4]   28  detune,
                                                                      noteOffVelocity,
                                                                      reserved1, reserved2
```

Writing the three MIDI bytes at offset 16 lands them where the plugin reads `noteLength`,
so even a correctly typed event carries a zeroed `midiData`. The struct in `main.rs` is now
`VstMidiEvent`, with the layout spelled out above it so the next reader does not repeat it.

Both bugs were invisible from the outside: a plugin given an invalid event or a malformed
one does not error, it renders silence, which is also what a ROMpler with no patch does.
That is why the measurement has to be per-block rather than only a final peak - `blocks : N
of M carried non-zero output` is the line that separates "no event arrived" from "the voice
did not sound".

## Measured on this machine

`--list-params` prints the parameter table, which is how the 45 Nexus parameters were read
and how it was established that none of them selects a patch:

```
params  : main filter, main cutoff, main resonance, delay mix/modulation/feedback/low-cut/
          high-cut, reverb mix/modulation/decay/low-cut/high-cut, output, flt-mod envelope,
          flt-mod cutoff/resonance/attack/decay/sustain/release, amp-mod pan/spike/spread/
          attack/decay/sustain/release, automation source 1..8, macro 1..4,
          flt-mod velocity, amp-mod drive, pitchbend wheel, mod wheel, aftertouch
```

| plugin | kind | result |
| --- | --- | --- |
| `Serum_x64.dll` | Xfer Records, 316 params | 57/87 blocks, peak 0.3317 |
| `Nexus3.4.4.dll` | reFX ROMpler, 45 params | 79/87 blocks, peak 0.4203 |
| `Augmented PERSIA.dll` | Arturia, 2896 params | 76/130 blocks, peak 0.0302 |
| `Orchestral.dll` | EDIROL, 32-bit | loads in the i686 build; faults inside its own `effOpen` |
| `Flash.dll` | Wavesfactory, 2 in / 2 out | an effect, not an instrument |
| `Heavier7Strings(64).dll` | TBTECH, 6 in / 6 out | silent; needs a patch and a channel map |

A 14-note melody renders through both Serum and Nexus, so the host tracks a score rather
than a single event:

```
notes   : 14 notes spanning 7.900s
Serum   : 681 of 767 blocks non-zero, peak 0.331738, rms 0.120081
Nexus   : 767 of 767 blocks non-zero, peak 0.514853, rms 0.122819
```

Nexus renders a sound with no preset at all, so its earlier "silent" verdict was the bug
above rather than the ROMpler.

## What the presets actually are

Nexus's content library is installed: `settings.json` names `F:\Nexus Content`, which holds
24,618 presets and 27,470 samples (about 185 GB). A preset is a standard `.fxp`:

```
   0  'CcnK'      4  byteSize (big endian)     8  fxMagic = 'FPCh'    12  version
  16  fxID ('NEXU')  20  fxVersion            24  numParams           28  name[28]
  56  the Nexus payload, which begins 'NEXUS2.5 Preset'
```

`effGetChunk` answers a different format: 1752 bytes headed `NEXUS3 Preset` (and 1936 bytes
headed `NEXUS3 Bank` for index 0), with an encrypted or compressed body from offset 16 on.
Sending the `.fxp` payload - at offset 0, 48 or 50 of the chunk - leaves both readbacks
byte-identical, so Nexus **rejects the 2.5 format outright** rather than deferring it; a
400 ms wait does not change that, so it is not an async queue either. The 2.5 payload is
itself not plain text either (401 sampled bytes carry 193 distinct values).

So preset loading needs either a `NEXUS3` chunk produced by Nexus itself (which needs its
editor) or a transcription of its private encoder. Neither is done, and the honest position
is that the host cannot select a Nexus patch yet - while a Nexus patch is no longer required
for it to make a sound, because it has a default voice.

**Serum writes the same `FPCh` envelope as Nexus**, with a different `byteSize` convention: it
counts the whole file (2054 declared, 2054 on disk) where Nexus counts only what follows the
8-byte envelope (32324 declared, 32332 on disk). A reader that accepted one convention read every
Serum preset as truncated - which is what happened here first, and the fix is `8 + size` falling
back to `size`. Serum and Nexus share the magic because `FPCh` names "a private chunk", not a
product.

Serum ignores what is sent through it. Four Serum presets from four different packs - bass, lead,
pad and pluck - delivered as `effSetChunk` at index 1 and again at index 0, render to peak
0.331738 / rms 0.103123 every time, which is exactly what the same note renders with no preset at
all. `effGetChunk` answers 6276 bytes whatever went in. So a Serum patch cannot be chosen this
way, and that is a property of Serum rather than of this host.

## The chunk Nexus does accept

Nexus refuses the same envelope and accepts something else: the chunk a project already carries.
A project's 213 event is itself a wrapper - a marker, a fixed 56-byte FL header, FL's description
area holding the plugin's dll path and preset name, and only then the plugin's own state.
`research/fl-studio/notes/flp-event-map.md` records that boundary and
`research/fl-studio/tools/flp-harvest.mjs` cuts it out for a whole project, one `.bin` per plugin
instance. On this machine that is five projects and 114 Nexus instances.

Handing that tail to `--chunk` loads the patch. Three of the blobs out of BBCC, same note and the
same two seconds, against the default voice:

| preset | peak | rms |
|---|---|---|
| none (default voice) | 0.420281 | 0.098190 |
| Accordion | 0.341067 | 0.067409 |
| Guitar | 0.467250 | 0.079212 |
| Guitar 2 | 0.567871 | 0.137371 |

`effGetChunk index 0` answers `identical to the preset` after each one, and `--dump-chunk` writes
back the same 2284 bytes that were handed in. A patch is therefore selected by the bytes Nexus
itself wrote, and the envelope problem above is about `.fxp` files only.

The cut point matters and is easy to get wrong: the chunk starts at `NEXUS3` (offset 148 in a
2932-byte blob), not at the `UXEN9` marker that begins the wrapper. `UXEN9` is FL's own envelope
and Nexus never sees it - feeding the wrapper whole is what left every earlier attempt silent.

## What IG5 found in Nexus

`ig5_open` takes the DLL apart (17,552 functions, x64) and reports `VSTPluginMain` at
`0x1800eed50`, but the image is packed: two of its segments are named `qpjzapsa` and `caupluxq`,
the function table is built of one-to-seven-byte stubs, and the entry address is not inside a
function. Static decompilation therefore does not reach the dispatcher, so the "which opcode
checks what" question is not answered by reading the binary - a dump taken at runtime, or the
plugin's own editor, would answer it.

## 32-bit plugins

A 32-bit plugin cannot be loaded from an x64 process at all: `LoadLibraryW` answers
`os error 193`. `Orchestral.dll` (`C:\Program Files\Steinberg\VstPlugins\EDIROL\`) is one,
so a second build exists. `i686-pc-windows-gnu` came from
`rustup target add i686-pc-windows-gnu`, and it is fed the 32-bit linker at
`D:\msys64\mingw32\bin\gcc.exe` (`i686-w64-mingw32`, gcc 16.2.0) through
`.cargo/config.toml`.

One trap: that gcc's own `bin` directory must be on `PATH` while building, or it starts, fails
to find its runtime, and hands cargo an empty linker error - which reads as a linker failure
with no cause in it.

```
$env:PATH = 'D:\msys64\mingw32\bin;' + $env:PATH
cargo build --release --target i686-pc-windows-gnu
```

The product is `target\i686-pc-windows-gnu\release\kid-vst2-host.exe` (1,399,362 bytes). It
loads Orchestral; the plugin prints its own drum map (242 lines) and then faults with
`0xC0000005` inside `effOpen`. So the size mismatch is solved and what remains is that
plugin's own initialisation, which presumably wants its data directory through a host
service this probe does not answer.

## A vst2 track in a mix

A mix document may now name a plugin per track:

```json
{ "name": "lead", "gain": 1, "pan": 0, "route": "master", "effects": [],
  "vst2": { "plugin": "C:/Program Files/VSTPlugIns/Nexus 3/Nexus3.4.4.dll",
            "chunk": "chunks/lead.chunk" } }
```

`plugin` is the whole of the reference - a host process loads it, so there is nothing for this
side to interpret. Two optional fields choose the sound, and they are different formats rather
than two spellings of one: `preset` is a `.fxp` envelope beside the mix, and `chunk` is the
plugin's own bytes - the tail of an FL project's 213 blob, or whatever `--dump-chunk` wrote. A
chunk is applied after a preset when both are given. For Nexus the chunk is the only one that
works: the `.fxp` payload it writes is a `NEXUS2.5` the plugin itself rejects.

Three things had to change for that to render:

- `deps/decoders/kb-media.mjs` `readKbm` kept only `sampler` and dropped everything else, so a
  track's `vst2` never reached the mixer. Same in `rust/decoders/src/parsers/kbmedia.rs`, and
  that one mattered more: `vst2_track_of` reads the parsed document, so a parser that dropped
  the field made the dispatch rule unreachable.
- `dispatch.rs` answers `handled: false` for a mix carrying a `vst2` track, exactly as it does
  for a sampler one. Both are things this dispatch cannot produce, and reading their notes as
  oscillator events would render a plausible arrangement of the wrong instrument.
- `library_audio.mjs` grew `readFloat32Wav` (the mixer wants two channels of samples, and the
  riff reader deliberately answers metadata only) and `runVst2Host` (spawn, not load).

A fourth change arrived when the chunk path reached the mixer. `readKbm` in both languages kept
`plugin` and `preset` and dropped `chunk`, so a track that named a patch rendered with the
plugin's default voice while still looking configured - the same class of silence this document
opened with, arriving by a different route. Both parsers keep the field now, and `library_audio`
passes it as `--chunk`. Five chunks rendered against one note on this machine give peak 0.399139
/ 0.827071 / 0.826192 / 1.007531 / 0.858789 and rms 0.107982 / 0.068054 / 0.141633 / 0.160508 /
0.170050: one note, five instruments.

The host writes to a temp file and the stem is read straight back; the plugin never enters the
renderer's address space. A measured end to end run: an eight-note score, one `lead` track, no
preset, Serum - 238,592 frames, 5.41 s, peak around 0.18 on the exported 16-bit WAV.

The host binary is looked for beside the package first and inside it second, because the
repository keeps `rust/vst2-host` next to the package rather than in it and a package published
alone would not carry it at all. A miss names every path that was tried.

## Where the "no VST" line ends

The earlier position was that KID would not load third-party binaries at all. That was
recorded as a red line and then defended past the point where it helped: the consequence was
a DAW that could only ever sound like four oscillators. The line is retired here. What
replaces it is the same shape `kid-plugin-host` already uses for VST3 and FL-native plugins -
a separate process, opt-in, producing a file the caller can measure, with the mixer never
importing the plugin into the renderer's own address space.

The audio it produces is still subject to the project's own rule for rendered material: a
render is judged by the file it produced, so the number that counts is measured from the
samples on disk rather than quoted by the host that wrote them.

## Not done yet

- Preset loading for Nexus through `.fxp`. The 2.5 payload is rejected and the 3 format is not
  transcribed; patches arrive as chunks instead, which is a different route and a narrower one -
  it copies whatever state the plugin held, not a value that can be built from a name.
- EDIROL Orchestral: it loads in the i686 build and then faults in its own `effOpen`.
- Stereo only: a plugin declaring more than two outputs needs a channel map, which is a
  decision the caller should make rather than one the probe makes silently.
- `Spire-1.5.dll` crashes inside `--list-params` after printing the count; not investigated.
