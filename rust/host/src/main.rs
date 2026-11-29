// A minimal VST3 host for KID: load one plugin, describe it, render it offline to a WAV.
//
// Nothing here is realtime and no audio device is touched: the plugin is driven faster than
// realtime through process_audio and the result is written as a WAV. That is the shape an
// "explicit switch" needs - a separate process, opt-in, producing a file the caller can measure.
//
// usage: kid-plugin-host <plugin.vst3|.dll> [out.wav] [seconds]
use std::path::Path;
use vst3_host::audio::SignalSource;
use vst3_host::simple;

fn main() {
    let mut args = std::env::args().skip(1);
    let plugin_path = args
        .next()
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

    // An effect with inputs is driven with a test tone; a generator gets an empty note list.
    // Either way the result is a file the caller can measure, which is the only claim this makes.
    let in_channels = info.audio_inputs;
    let rendered = if in_channels > 0 {
        let mut src = SignalSource::sine(440.0, 0.5);
        println!("input   : sine 440 Hz at 0.5 on {in_channels} channel(s)");
        simple::render_to_wav_with_input(&mut plugin, seconds, &[], &mut src, &out_path)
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
