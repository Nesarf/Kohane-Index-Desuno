// A minimal VST3 host for KID: load one plugin, describe it, render it offline to a WAV.
//
// Nothing here is realtime and no audio device is touched: the plugin is driven faster than
// realtime through process_audio and the result is written as a WAV. That is the shape an
// "explicit switch" needs - a separate process, opt-in, producing a file the caller can measure.
//
// usage: kid-plugin-host <plugin.vst3|.dll> [out.wav] [seconds]
use std::path::Path;
use vst3_host::audio::SignalSource;
use vst3_host::midi::{MidiChannel, MidiEvent};
use vst3_host::simple;

/// Does this DLL export FL's private plugin entry?  Loading the module is the only honest test:
/// the export table of a Delphi plugin is not something a filename or a header flag can tell us.
#[cfg(windows)]
fn exports_create_plug_instance(path: &str) -> bool {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
        fn FreeLibrary(module: *mut c_void) -> i32;
    }
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let module = LoadLibraryW(wide.as_ptr());
        if module.is_null() {
            return false;
        }
        let found = !GetProcAddress(module, b"CreatePlugInstance\0".as_ptr()).is_null();
        FreeLibrary(module);
        found
    }
}

#[cfg(not(windows))]
fn exports_create_plug_instance(_path: &str) -> bool {
    false
}

/// Read a 32-bit float WAV and measure it here, in this process.  The number that matters is
/// computed from the samples on disk rather than quoted by the host that wrote them.
fn measure_wav(path: &str) -> Option<(f32, f64, usize, usize, u32)> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
    let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let bits = u16::from_le_bytes([bytes[34], bytes[35]]);
    let format = u16::from_le_bytes([bytes[20], bytes[21]]);
    if format != 3 || bits != 32 || channels == 0 {
        return None;
    }
    let data = &bytes[44..];
    let total = data.len() / 4;
    let mut peak = 0.0f32;
    let mut energy = 0.0f64;
    for index in 0..total {
        let sample = f32::from_le_bytes([
            data[index * 4],
            data[index * 4 + 1],
            data[index * 4 + 2],
            data[index * 4 + 3],
        ]);
        peak = peak.max(sample.abs());
        energy += (sample as f64) * (sample as f64);
    }
    // Rising zero crossings on the left channel: the pitch, not the level.
    let mut crossings = 0usize;
    let mut previous = 0.0f32;
    for frame in data.chunks_exact(4 * channels as usize) {
        let left = f32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]);
        if previous <= 0.0 && left > 0.0 {
            crossings += 1;
        }
        previous = left;
    }
    let rms = if total > 0 {
        (energy / total as f64).sqrt()
    } else {
        0.0
    };
    // Frames, not samples: a crossing count over a duration is a frequency only if the
    // denominator is time, and two channels double the sample count without doubling the time.
    Some((peak, rms, crossings, total / channels as usize, rate))
}

fn main() {
    let mut args = std::env::args().skip(1);
    // A mode that takes no plugin at all. The goal's own rule is that a render is judged by the file
    // it produced rather than by the host that produced it, and that rule is only worth something if
    // the measurement can run without a plugin beside it - which is also the only half of this
    // program a suite without FL's DLLs could ever hold.
    let first = args.next();
    if first.as_deref() == Some("--measure") {
        let Some(wav) = args.next() else {
            eprintln!("usage: kohane-plugin-host --measure <wav>");
            std::process::exit(2);
        };
        let Some((peak, rms, crossings, frames, rate)) = measure_wav(&wav) else {
            eprintln!("no readable float32 WAV at {wav}");
            std::process::exit(4);
        };
        let seconds = if rate > 0 { frames as f64 / rate as f64 } else { 0.0 };
        let crest = if rms > 0.0 { peak as f64 / rms } else { 0.0 };
        let hz = if seconds > 0.0 { crossings as f64 / seconds } else { 0.0 };
        println!(
            "{{\"peak\":{peak:.9},\"rms\":{rms:.9},\"crest\":{crest:.9},\"crossings\":{crossings},\"frames\":{frames},\"sampleRate\":{rate},\"seconds\":{seconds:.9},\"hz\":{hz:.6}}}"
        );
        return;
    }
    let plugin_path = first
        .unwrap_or_else(|| r"C:\Program Files\Common Files\VST3\TDR Nova.vst3".to_string());
    let out_path = args
        .next()
        .unwrap_or_else(|| r"D:\DaShaoHuo\cache\tmp\plugin-out.wav".to_string());
    let seconds: f64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(1.0);

    println!("plugin  : {plugin_path}");
    if !Path::new(&plugin_path).exists() {
        println!("status  : missing on disk");
        std::process::exit(1);
    }

    // FL's own plugins are not VST3: they export exactly one entry, CreatePlugInstance, and take
    // a private host object.  That host lives in its own binary because a fault in the plugin
    // must not reach this process - the same isolation the VST3 path gets from its feature flag.
    if plugin_path.to_lowercase().ends_with(".dll") && exports_create_plug_instance(&plugin_path) {
        println!("format  : FL native (CreatePlugInstance)");
        let host_exe = std::env::var("KID_FL_HOST").unwrap_or_else(|_| {
            String::from(r"rust\kohane-fl-host\target\release\kohane-fl-host.exe")
        });
        let prog_path = std::env::var("KID_FL_PROGPATH")
            .unwrap_or_else(|_| String::from(r"C:\Program Files\Image-Line"));
        let log_path = std::env::temp_dir().join("kid-fruity-trace.log");
        let mut command = std::process::Command::new(&host_exe);
        command
            .arg(&plugin_path)
            .arg(&prog_path)
            .arg(&log_path)
            .env("PROBE_WAV", &out_path)
            .env("PROBE_PARAMS", "6");
        // The shape and the pitch are the two things a caller might want to vary, so they pass
        // through instead of being fixed here.
        if let Ok(shape) = std::env::var("KID_FL_SHAPE") {
            command.env("PROBE_SHAPE", shape);
        }
        if let Ok(pitch) = std::env::var("KID_FL_PITCH") {
            command.env("PROBE_PITCH", pitch);
        }
        let status = command.status();
        match status {
            Ok(code) => println!("host    : {host_exe} exited {code}"),
            Err(error) => {
                println!("host    : could not run {host_exe} ({error})");
                std::process::exit(3);
            }
        }
        match measure_wav(&out_path) {
            Some((peak, rms, crossings, frames, rate)) => {
                println!(
                    "render  : {out_path} ({frames} frames, {rate} Hz, peak {peak:.6}, rms {rms:.6}, crest {:.4})",
                    if rms > 0.0 { peak as f64 / rms } else { 0.0 }
                );
                // The count is over the whole file, so dividing by its duration in seconds gives
                // a frequency.  A caller can hold that against the pitch it asked for.
                let seconds = frames as f64 / rate as f64;
                let hz = if seconds > 0.0 {
                    crossings as f64 / seconds
                } else {
                    0.0
                };
                println!("measure : {crossings} rising crossings over {seconds:.3}s ({hz:.1} Hz if a tone)");
            }
            None => {
                println!("render  : no readable float WAV at {out_path}");
                std::process::exit(4);
            }
        }
        return;
    }

    match simple::get_plugin_info(&plugin_path) {
        Ok(info) => println!("info    : {info:#?}"),
        Err(e) => {
            println!("info    : failed ({e})");
            std::process::exit(2);
        }
    }

    let mut plugin = match simple::load_plugin(&plugin_path) {
        Ok(p) => p,
        Err(e) => {
            println!("load    : failed ({e})");
            std::process::exit(3);
        }
    };

    let info = plugin.info();
    println!(
        "io      : {} in / {} out, {} Hz, block {}, latency {} samples",
        info.audio_inputs,
        info.audio_outputs,
        plugin.sample_rate(),
        plugin.block_size(),
        plugin.latency_samples()
    );
    let param_count = plugin.get_parameters().map(|p| p.len()).unwrap_or(0);
    println!("params  : {param_count}");

    // An effect with inputs is driven with a test tone; a generator is driven with a note, because a
    // generator handed an empty note list renders silence - which is what this program measured the
    // first time it was pointed at a real instrument. The pitch is a variable so a caller can hold
    // the measured frequency against the note it asked for, and the note it asked for is stated.
    let in_channels = info.audio_inputs;
    let note_number: u8 = std::env::var("KID_NOTE")
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(60);
    let velocity: u8 = std::env::var("KID_VELOCITY")
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(100);
    let rendered = if in_channels > 0 {
        let mut src = SignalSource::sine(440.0, 0.5);
        println!("input   : sine 440 Hz at 0.5 on {in_channels} channel(s)");
        simple::render_to_wav_with_input(&mut plugin, seconds, &[], &mut src, &out_path)
    } else if info.has_midi_input {
        // Note on and no note off: what is wanted here is the steady state of one voice, which is
        // the same part of a render compileFrame needs to be handed.
        let hz = 440.0 * 2f64.powf((note_number as f64 - 69.0) / 12.0);
        println!("input   : note {note_number} at velocity {velocity} ({hz:.2} Hz if equal-tempered)");
        let note = MidiEvent::NoteOn {
            channel: MidiChannel::Ch1,
            note: note_number,
            velocity,
        };
        simple::render_to_wav(&mut plugin, seconds, &[note], &out_path)
    } else {
        simple::render_to_wav(&mut plugin, seconds, &[], &out_path)
    };

    match rendered {
        Ok(()) => {
            let bytes = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            println!("render  : wrote {out_path} ({bytes} bytes, {seconds}s)");
        }
        Err(e) => {
            println!("render  : failed ({e})");
            std::process::exit(4);
        }
    }
}
