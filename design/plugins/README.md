# A real plugin's render, kept as evidence

`serum-a4-2048.wav` is 2,048 frames of float32 at 44,100 Hz, cut from a render that a third-party
instrument actually produced. It is here because the rest of the compile path is judged against
KID's own synth, and "a plugin's buffer compiles too" was a sentence with nothing behind it.

| | |
| --- | --- |
| plugin | Serum 1.3.6.8, Xfer Records — `C:\Program Files\Common Files\VST3\Serum.vst3` |
| category reported by its own header | `Instrument|Synth`, 0 audio inputs, 1 output, MIDI input yes, 2,397 parameters |
| driven with | note on, MIDI 69 (A4, 440 Hz), velocity 100 — and no note off, so the steady state is what was recorded |
| render | 2.0 s, 88,200 frames stereo at 44,100 Hz — the host was told 2 seconds and wrote 88,200 frames |
| measured | peak 0.329016, rms 0.131348, crest 2.5049, 881 rising crossings over 2 s, so 440.5 Hz |
| cut | left channel, from frame 22,050 (0.5 s in), 2,048 frames: peak 0.328561, rms 0.134904 |
| sha256 | `5fc0826ae957fc6874adcb85ba90119fbe1c9c9c8faadd55b78686c22622a6fe` |

The crest factor is the part worth keeping: 2.50 is not the square root of two, so this is not a
sine that an effect passed through. It is a synthesizer's default patch with harmonics in it, which
is the shape a real instrument hands you.

## How to make it again

    cargo build --release --manifest-path rust/host/Cargo.toml
    KID_NOTE=69 KID_VELOCITY=100 rust/host/target/release/kid-plugin-host.exe \
        "C:\Program Files\Common Files\VST3\Serum.vst3" <out.wav> 2

The two variables are read by `rust/host/src/main.rs`: a plugin with audio inputs is fed a 440 Hz
sine, and a plugin with MIDI input and no inputs is fed that note. A generator handed an empty note
list renders silence, which is what the host measured the first time it was pointed at this one.

## What the file proves, and what it does not

It proves that a buffer a third-party instrument produced goes through `compileFrame` and comes
back as one cycle: with the pitch supplied, the 2,048 points loop - the jump from the last point
back to the first is 12.7% of the largest step inside the frame - and the frame crosses zero upward
exactly once. `tools/selfcheck.mjs` holds both.

It does not prove that a CI runner can load a plugin. Loading this one needs the VST3 binary and
Serum's own install, and no runner has either. That is why the evidence is a file: the section that
reads it needs nothing installed, and what it re-measures is the plugin's output rather than the
plugin.
