// A minimal VST2 host for KID.
//
// The existing kid-plugin-host dispatches exactly two things: FL-native DLLs that export
// CreatePlugInstance (routed to kohane-fl-host.exe) and VST3 (routed to vst3-host). A VST2
// plugin has no path through it at all, and reFX Nexus 3 is VST2.4 - a single DLL whose entry
// point hands back a struct of function pointers. This is that path.
//
// Same shape as the VST3 side, for the same reason: nothing here is realtime, no audio device
// is opened, the plugin is driven faster than realtime through processReplacing, and the result
// is written as a float32 WAV that the caller can measure independently.
//
// usage: kid-vst2-host <plugin.dll> [out.wav] [seconds] [midiNote]

#![allow(non_snake_case, non_camel_case_types)]

use std::ffi::{c_char, c_void, CStr};
use std::fs::File;
use std::io::BufWriter;
use std::io::Write;
use std::path::Path;
use std::ptr;

mod window;

// ------------------------------------------------------------------ the VST2 ABI
//
// These are transcribed from aeffect.h (VST 2.4). The layout is the contract: a plugin writes
// this struct in its own address space and the host reads fields at fixed offsets, so a field
// out of order is a crash rather than a wrong number.

type DispatchProc = unsafe extern "system" fn(*mut AEffect, i32, i32, isize, *mut c_void, f32) -> isize;
type ProcessProc = unsafe extern "system" fn(*mut AEffect, *const *const f32, *mut *mut f32, i32);
type SetParamProc = unsafe extern "system" fn(*mut AEffect, i32, f32);
type GetParamProc = unsafe extern "system" fn(*mut AEffect, i32) -> f32;
type HostCallback = unsafe extern "system" fn(*mut AEffect, i32, i32, isize, *mut c_void, f32) -> isize;
type PluginMain = unsafe extern "system" fn(HostCallback) -> *mut AEffect;

const K_EFFECT_MAGIC: i32 = 0x5673_7450; // 'VstP', little endian as a plugin writes it

#[repr(C)]
struct AEffect {
    magic: i32,
    dispatcher: Option<DispatchProc>,
    process: Option<ProcessProc>,
    set_parameter: Option<SetParamProc>,
    get_parameter: Option<GetParamProc>,
    num_programs: i32,
    num_params: i32,
    num_inputs: i32,
    num_outputs: i32,
    flags: i32,
    resvd1: isize,
    resvd2: isize,
    initial_delay: i32,
    real_qualities: i32,
    off_qualities: i32,
    io_ratio: f32,
    object: *mut c_void,
    user: *mut c_void,
    unique_id: i32,
    version: i32,
    process_replacing: Option<ProcessProc>,
    // processDoubleReplacing takes f64 pointers, so it is kept as an opaque pointer: this host
    // never calls it, only needs its slot to be the right width.
    process_double_replacing: *mut c_void,
    future: [u8; 56],
}

// Plugin -> host opcodes.
const EFF_OPEN: i32 = 0;
const EFF_CLOSE: i32 = 1;
const EFF_GET_PROGRAM: i32 = 3;
const EFF_GET_PARAM_LABEL: i32 = 6;
const EFF_GET_PARAM_DISPLAY: i32 = 7;
const EFF_GET_PARAM_NAME: i32 = 8;
const EFF_SET_SAMPLE_RATE: i32 = 10;
const EFF_SET_BLOCK_SIZE: i32 = 11;
const EFF_MAINS_CHANGED: i32 = 12;
// The editor triple. A ROMpler may keep the part that turns a preset into voices on this side of
// the ABI, so opening the editor is what makes a preset actually take effect - see window.rs.
const EFF_EDIT_OPEN: i32 = 14;
const EFF_EDIT_CLOSE: i32 = 15;
const EFF_EDIT_IDLE: i32 = 19;
const EFF_GET_CHUNK: i32 = 23;
const EFF_SET_CHUNK: i32 = 24;
const EFF_PROCESS_EVENTS: i32 = 25;
const EFF_GET_INPUT_LATENCY: i32 = 27;
const EFF_GET_OUTPUT_LATENCY: i32 = 28;
const EFF_GET_PLUG_CATEGORY: i32 = 35;
const EFF_GET_EFFECT_NAME: i32 = 45;
const EFF_GET_VENDOR_STRING: i32 = 47;
const EFF_GET_PRODUCT_STRING: i32 = 48;
const EFF_GET_VENDOR_VERSION: i32 = 49;
const EFF_CAN_DO: i32 = 51;

// Host -> plugin opcodes (what the plugin asks us during dispatcher/every block).
const AM_VERSION: i32 = 1;
const AM_IDLE: i32 = 14;
const AM_GET_SAMPLE_RATE: i32 = 17;
const AM_GET_BLOCK_SIZE: i32 = 18;
const AM_IO_CHANGED: i32 = 22;
const AM_GET_CURRENT_PROCESS_LEVEL: i32 = 23;
const AM_CAN_DO: i32 = 45;
const AM_GET_VENDOR_STRING: i32 = 47;
const AM_GET_PRODUCT_STRING: i32 = 48;
const AM_GET_VENDOR_VERSION: i32 = 49;

// The VST2 event block. The first four fields are common to every event type; after them the
// layout depends on the type, and effProcessEvents hands one pointer to the plugin which then
// casts it to the concrete struct. A MIDI event is therefore a VstMidiEvent in full:
//
//    0  type             4 bytes
//    4  byteSize        24 for a MIDI event, the size up to the end of midiData
//    8  deltaFrames
//   12  flags
//   16  noteLength
//   20  noteOffset
//   24  midiData[4]     <- status, data1, data2, 0
//   28  detune, noteOffVelocity, reserved1, reserved2
//
// Writing the MIDI bytes into a generic 16-byte tail at offset 16 puts them where the plugin
// reads noteLength instead: it then sees an event with a zeroed midiData and plays nothing.

#[repr(C)]
struct VstMidiEvent {
    kind: i32,
    byte_size: i32,
    delta_frames: i32,
    flags: i32,
    note_length: i32,
    note_offset: i32,
    midi_data: [u8; 4],
    detune: u8,
    note_off_velocity: u8,
    reserved1: u8,
    reserved2: u8,
}

#[repr(C)]
struct VstEvents {
    num_events: i32,
    reserved: isize,
    // Variable length in C; two slots is enough for a note-on and a note-off and the
    // struct is only ever handed over by pointer.
    events: [*mut VstMidiEvent; 2],
}

// The rates are process-wide because the host callback has no user pointer of its own: a VST2
// plugin passes the AEffect it got, and nothing else. Offline rendering is single threaded, so
// plain statics are the honest representation.
static mut SAMPLE_RATE: u32 = 44100;
static mut BLOCK_SIZE: i32 = 512;

unsafe extern "system" fn host_callback(
    _effect: *mut AEffect,
    opcode: i32,
    _index: i32,
    value: isize,
    ptr_arg: *mut c_void,
    _opt: f32,
) -> isize {
    match opcode {
        AM_VERSION => 2400,
        AM_GET_SAMPLE_RATE => SAMPLE_RATE as isize,
        AM_GET_BLOCK_SIZE => BLOCK_SIZE as isize,
        // kRealtime. A plugin that branches on this gets the level an offline render should
        // look like, rather than kOffline's lower priority behaviour.
        AM_GET_CURRENT_PROCESS_LEVEL => 2,
        AM_IDLE => 0,
        AM_IO_CHANGED => 0,
        AM_CAN_DO => {
            if ptr_arg.is_null() {
                return 0;
            }
            let what = CStr::from_ptr(ptr_arg as *const c_char).to_string_lossy().into_owned();
            matches!(
                what.as_str(),
                "sendVstEvents"
                    | "sendVstMidiEvent"
                    | "receiveVstEvents"
                    | "receiveVstMidiEvent"
                    | "supplyVstTimeInfo"
                    | "bypass"
            ) as isize
        }
        AM_GET_VENDOR_STRING => copy_str(ptr_arg, "kohane"),
        AM_GET_PRODUCT_STRING => copy_str(ptr_arg, "kid-vst2-host"),
        AM_GET_VENDOR_VERSION => value.max(1),
        _ => 0,
    }
}

/// Write an ASCII string into the buffer a plugin handed us. VST2 says the buffer is 64 chars.
unsafe fn copy_str(dst: *mut c_void, text: &str) -> isize {
    if dst.is_null() {
        return 0;
    }
    let bytes = text.as_bytes();
    let n = bytes.len().min(63);
    let out = dst as *mut u8;
    ptr::copy_nonoverlapping(bytes.as_ptr(), out, n);
    *out.add(n) = 0;
    1
}

// ------------------------------------------------------------------ loading

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryW(name: *const u16) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: *const u8) -> *mut c_void;
    fn FreeLibrary(module: *mut c_void) -> i32;
}

unsafe fn load_vst2(path: &str) -> Result<*mut AEffect, String> {
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let module = LoadLibraryW(wide.as_ptr());
    if module.is_null() {
        return Err(format!("LoadLibraryW failed ({})", std::io::Error::last_os_error()));
    }
    // VST 2.4 names the entry VSTPluginMain; 2.3 and earlier exported plain `main`. Both are
    // tried because a plugin's version does not appear anywhere the loader can read first.
    let raw = {
        let by_main = GetProcAddress(module, b"VSTPluginMain\0".as_ptr());
        if by_main.is_null() {
            GetProcAddress(module, b"main\0".as_ptr())
        } else {
            by_main
        }
    };
    if raw.is_null() {
        return Err("no VSTPluginMain or main export (not a VST2 plugin)".into());
    }
    let main: PluginMain = std::mem::transmute(raw);
    let effect = main(host_callback);
    if effect.is_null() {
        return Err("the entry point returned a null AEffect".into());
    }
    if (*effect).magic != K_EFFECT_MAGIC {
        return Err(format!(
            "the entry point returned something that is not an AEffect (magic {:#x})",
            (*effect).magic
        ));
    }
    Ok(effect)
}

/// Ask the plugin for one of its string fields.
unsafe fn effect_string(effect: *mut AEffect, opcode: i32) -> String {
    let Some(dispatch) = (*effect).dispatcher else {
        return String::new();
    };
    let mut buf = [0u8; 256];
    dispatch(effect, opcode, 0, 0, buf.as_mut_ptr() as *mut c_void, 0.0);
    let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).into_owned()
}

// ------------------------------------------------------------------ VST2 preset files
//
// A .fxp is the VST2 preset file: a fixed envelope around the plugin's own opaque chunk.
// Everything inside the envelope is the plugin's business - for Nexus it is a private blob
// naming the sample set - so this host never looks past the header. It reads the one number
// it needs (how long the chunk is) and hands the bytes straight to effSetChunk.
//
// The envelope is big-endian, unlike the WAV this host writes:
//
//    0  chunkMagic  'CcnK'
//    4  byteSize    u32, the chunk length, everything after these 8 bytes
//    8  fxMagic     'FxCk' (program), 'FxBk' (bank); Nexus writes its own 'FPCh'
//   12  version     u32
//   16  fxID       u32, must equal the plugin's uniqueId
//   20  fxVersion  u32
//   24  numParams  u32
//   28  name       char[28], not necessarily terminated
//    8  chunk      byteSize bytes from here

struct Fxp {
    chunk: Vec<u8>,
    fx_magic: String,
    fx_id: u32,
    name: String,
    num_params: u32,
}

fn read_fxp(path: &str) -> Result<Fxp, String> {
    let raw = std::fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    if raw.len() < 56 {
        return Err(format!("{path}: {} bytes, too short for an fxp header", raw.len()));
    }
    if &raw[0..4] != b"CcnK" {
        return Err(format!(
            "{path}: not a .fxp (magic {:?})",
            String::from_utf8_lossy(&raw[0..4])
        ));
    }
    let be = |o: usize| u32::from_be_bytes([raw[o], raw[o + 1], raw[o + 2], raw[o + 3]]);
    let size = be(4) as usize;
    if size == 0 {
        return Err(format!("{path}: the header declares a zero-length chunk"));
    }
    // Two conventions are in the wild for byteSize, and both are in this machine's plugins: Nexus
    // counts only what follows the 8-byte envelope (32324 declared, 32332 on disk), while Serum
    // counts the whole file (2054 declared, 2054 on disk). Accepting only the first read every
    // Serum preset as truncated. The envelope always ends at 8 and the chunk follows it.
    let end = if 8 + size <= raw.len() {
        8 + size
    } else if size > 8 && size <= raw.len() {
        size
    } else {
        return Err(format!(
            "{path}: header says {size} bytes but the file is only {}",
            raw.len()
        ));
    };
    let name_end = raw[28..56].iter().position(|b| *b == 0).unwrap_or(28);
    Ok(Fxp {
        chunk: raw[8..end].to_vec(),
        fx_magic: String::from_utf8_lossy(&raw[8..12]).into_owned(),
        fx_id: be(16),
        name: String::from_utf8_lossy(&raw[28..28 + name_end]).into_owned(),
        num_params: be(24),
    })
}

/// Hand a chunk to the plugin. VST2 documents index 1 as a program and index 0 as a bank, and
/// a single-preset .fxp is the former - but plugins disagree, so the caller may force one and
/// otherwise both are reported and the last one tried is the bank index. The return value is
/// printed rather than trusted: dispatcher return codes for effSetChunk are not standardised,
/// so what proves a preset took is that the next render stops being silent.
unsafe fn apply_chunk(
    effect: *mut AEffect,
    dispatch: DispatchProc,
    chunk: &[u8],
    forced: Option<i32>,
) -> (i32, isize, isize) {
    let mut buf = chunk.to_vec();
    let ptr = buf.as_mut_ptr() as *mut c_void;
    let len = buf.len() as isize;
    match forced {
        Some(index) => {
            let r = dispatch(effect, EFF_SET_CHUNK, index, len, ptr, 0.0);
            (index, r, r)
        }
        None => {
            let as_program = dispatch(effect, EFF_SET_CHUNK, 1, len, ptr, 0.0);
            let as_bank = dispatch(effect, EFF_SET_CHUNK, 0, len, ptr, 0.0);
            (0, as_program, as_bank)
        }
    }
}

/// Read the plugin's own chunk back. Sending a chunk and getting "0" for an answer proves
/// nothing - dispatcher return codes for effSetChunk are not standardised and Nexus answers 0
/// either way. The bytes it hands back are the honest record of whether it kept them.
unsafe fn read_chunk(effect: *mut AEffect, dispatch: DispatchProc, index: i32) -> Vec<u8> {
    let mut ptr: *mut c_void = ptr::null_mut();
    let len = dispatch(
        effect,
        EFF_GET_CHUNK,
        index,
        0,
        &mut ptr as *mut *mut c_void as *mut c_void,
        0.0,
    );
    if len <= 0 || ptr.is_null() {
        return Vec::new();
    }
    std::slice::from_raw_parts(ptr as *const u8, len as usize).to_vec()
}

// ------------------------------------------------------------------ a note list
//
// A render used to carry exactly one note, which is enough to prove a plugin makes sound and
// not enough to score anything. The note list is deliberately the simplest thing that can
// express an arrangement - one note per line, whitespace separated, seconds not ticks:
//
//     pitch  start  duration  [velocity]
//
// Time in seconds rather than ticks keeps this host free of tempo maps and time signatures;
// whoever produced the score already knows its own tempo. Lines starting with # are comments.

struct Note {
    pitch: u8,
    start: f64,
    dur: f64,
    velocity: u8,
}

fn read_notes(path: &str) -> Result<Vec<Note>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    let mut notes = Vec::new();
    for (number, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let at = format!("{path}:{}", number + 1);
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 3 {
            return Err(format!("{at}: expected pitch, start and duration"));
        }
        let number_at = |i: usize, what: &str| -> Result<f64, String> {
            fields[i]
                .parse::<f64>()
                .map_err(|_| format!("{at}: {what} is not a number ({:?})", fields[i]))
        };
        let pitch = number_at(0, "pitch")?;
        if !(0.0..=127.0).contains(&pitch) {
            return Err(format!("{at}: pitch {pitch} is outside 0..127"));
        }
        let velocity = match fields.get(3) {
            Some(v) => v.parse::<u8>().unwrap_or(100),
            None => 100,
        };
        notes.push(Note {
            pitch: pitch as u8,
            start: number_at(1, "start")?,
            dur: number_at(2, "duration")?,
            velocity,
        });
    }
    if notes.is_empty() {
        return Err(format!("{path}: no notes"));
    }
    Ok(notes)
}

fn notes_length(notes: &[Note]) -> f64 {
    notes.iter().fold(0.0f64, |end, n| end.max(n.start + n.dur))
}

// ------------------------------------------------------------------ parameter table
//
// A VST2 plugin exposes three unrelated things: parameters (numeric knobs), programs (a fixed
// list the host can switch), and a chunk (opaque state). Only the third is a preset for a
// ROMpler. This mode exists so the parameter list can be read before anyone assumes a knob
// called "Preset" is the way to choose a sound.

unsafe fn dump_params(effect: *mut AEffect, dispatch: DispatchProc) {
    let count = (*effect).num_params.max(0);
    println!("paramcount: {count}");
    for index in 0..count {
        let name = index_string(effect, dispatch, EFF_GET_PARAM_NAME, index);
        let display = index_string(effect, dispatch, EFF_GET_PARAM_DISPLAY, index);
        let label = index_string(effect, dispatch, EFF_GET_PARAM_LABEL, index);
        let value = match (*effect).get_parameter {
            Some(get) => get(effect, index),
            None => 0.0,
        };
        println!("  #{index:<3} {name:<30} {value:>8.4}  {display} {label}");
    }
}

unsafe fn index_string(
    effect: *mut AEffect,
    dispatch: DispatchProc,
    opcode: i32,
    index: i32,
) -> String {
    let mut buf = [0u8; 256];
    dispatch(effect, opcode, index, 0, buf.as_mut_ptr() as *mut c_void, 0.0);
    let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).trim().to_string()
}

fn head_ascii(bytes: &[u8], count: usize) -> String {
    bytes
        .iter()
        .take(count)
        .map(|b| if *b >= 32 && *b < 127 { *b as char } else { '.' })
        .collect()
}

// ------------------------------------------------------------------ rendering

unsafe fn render(
    effect: *mut AEffect,
    preset: Option<&Fxp>,
    chunk_index: Option<i32>,
    chunk_offset: usize,
    notes: &[Note],
    program: Option<u8>,
    bank: u16,
    seconds: f64,
    dump_chunk: Option<&str>,
    // Whether to give the plugin a window and pump its messages. A ROMpler may build the part that
    // turns a preset into voices only on the editor's thread, so this is a load switch and not a
    // user-interface one.
    open_editor: bool,
    editor_visible: bool,
    // Send the chunk a second time, after mainsChanged. A ROMpler that builds its voice only while
    // its engine is running ignores state that arrives before the engine starts; the first send is
    // kept because some plugins insist on it, and the second is what this flag adds.
    chunk_late: bool,
) -> Result<Vec<f32>, String> {
    let dispatch = (*effect).dispatcher.ok_or("the plugin has no dispatcher")?;
    let process = (*effect)
        .process_replacing
        .or((*effect).process)
        .ok_or("the plugin has neither processReplacing nor process")?;
    let inputs = (*effect).num_inputs.max(0) as usize;
    let outputs = (*effect).num_outputs.max(0) as usize;
    if outputs == 0 {
        return Err("the plugin declares no audio outputs".into());
    }

    dispatch(effect, EFF_SET_SAMPLE_RATE, 0, 0, ptr::null_mut(), SAMPLE_RATE as f32);
    dispatch(effect, EFF_SET_BLOCK_SIZE, 0, BLOCK_SIZE as isize, ptr::null_mut(), 0.0);

    // The chunk goes in before mainsChanged: a ROMpler builds its voice out of the preset, and
    // one told to start with no preset in place reports itself fine and renders silence.
    if let Some(fxp) = preset {
        println!(
            "preset  : {:?} ({} bytes, magic {}, fxId {:#x}, {} params)",
            fxp.name,
            fxp.chunk.len(),
            fxp.fx_magic,
            fxp.fx_id,
            fxp.num_params
        );
        let sent: &[u8] = if chunk_offset > 0 && chunk_offset < fxp.chunk.len() {
            &fxp.chunk[chunk_offset..]
        } else {
            &fxp.chunk
        };
        println!("preset  : sending {} bytes from offset {chunk_offset}", sent.len());
        let (used, as_program, as_bank) = apply_chunk(effect, dispatch, sent, chunk_index);
        println!(
            "chunk   : effSetChunk index {used} (as program answered {as_program}, as bank answered {as_bank})"
        );
        for index in [1, 0] {
            let back = read_chunk(effect, dispatch, index);
            let verdict = if back.is_empty() {
                String::from("empty")
            } else if back == fxp.chunk {
                String::from("identical to the preset")
            } else {
                format!("{} bytes, differs", back.len())
            };
            println!("readback: effGetChunk index {index} -> {verdict}");
            if !back.is_empty() {
                println!("        : head {:?}", head_ascii(&back, 32));
            }
        }
        println!("preset  : chunk head {:?}", head_ascii(&fxp.chunk, 32));
        if fxp.chunk.len() > 56 {
            println!("preset  : at +48 {:?}", head_ascii(&fxp.chunk[48..], 32));
        }
        // A GUI plugin can queue a chunk for its own thread and answer the very next call
        // before that thread has run. Sleeping is not a fix, but it separates "it ignored the
        // bytes" from "it has not looked at them yet" - the second one needs a message pump.
        std::thread::sleep(std::time::Duration::from_millis(400));
        let later = read_chunk(effect, dispatch, 0);
        println!(
            "after   : effGetChunk index 0 -> {} bytes{:?}",
            later.len(),
            if later.is_empty() {
                String::new()
            } else {
                format!(", head {:?}", head_ascii(&later, 24))
            }
        );
    }

    // --dump-chunk writes the state the plugin is holding at the moment of rendering, so a patch
    // chosen inside the plugin's own editor can be captured once and replayed later. The format is
    // whatever that plugin answers - Nexus says NEXUS3 Bank, Serum says FPCh - and no attempt is
    // made to understand it here.
    if let Some(path) = dump_chunk {
        let back = read_chunk(effect, dispatch, 0);
        let note = if back.is_empty() {
            String::new()
        } else {
            format!(", head {:?}", head_ascii(&back, 24))
        };
        match std::fs::write(path, &back) {
            Ok(()) => println!("dump    : effGetChunk index 0 -> {} bytes to {path}{note}", back.len()),
            Err(e) => println!("dump    : could not write {path} ({e})"),
        }
    }

    // A ROMpler may finish building its voices only after effEditOpen hands it a window: the state
    // that arrives through effSetChunk is inert without the thread the editor starts, which is why
    // three different .fxp files can round-trip through the plugin and render identical audio. The
    // window stays alive for the whole render because that thread runs during process calls, and it
    // is dropped (and so destroyed) only after the last block.
    let editor = if open_editor {
        match window::Window::create("KID VST2 Host", editor_visible) {
            Ok(w) => {
                dispatch(effect, EFF_EDIT_OPEN, 0, 0, w.hwnd(), 0.0);
                // The plugin builds its editor on the thread that opens it, so that thread has to be
                // given time to run: pump, ask for idle, pump again. A second is a guess, but it is a
                // guess with a printed number rather than a silent one.
                let mut pumped = 0usize;
                for _ in 0..40 {
                    pumped += w.pump(64);
                    dispatch(effect, EFF_EDIT_IDLE, 0, 0, ptr::null_mut(), 0.0);
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                println!(
                    "editor  : opened at {:?}, 40 idle rounds, {pumped} messages pumped",
                    w.hwnd()
                );
                Some(w)
            }
            Err(e) => {
                println!("editor  : could not open a window ({e}) - continuing headless");
                None
            }
        }
    } else {
        None
    };

    dispatch(effect, EFF_MAINS_CHANGED, 0, 1, ptr::null_mut(), 0.0);

    // The same bytes, sent a second time now that the engine is running. The editor is already open
    // at this point when --window is given, so the plugin has both the thread and the running state
    // that its own browser would have had when a user loads a preset by hand.
    if chunk_late {
        if let Some(fxp) = preset {
            let sent: &[u8] = if chunk_offset > 0 && chunk_offset < fxp.chunk.len() {
                &fxp.chunk[chunk_offset..]
            } else {
                &fxp.chunk
            };
            let (used, _, _) = apply_chunk(effect, dispatch, sent, chunk_index);
            if let Some(w) = &editor {
                let mut pumped = 0usize;
                for _ in 0..40 {
                    pumped += w.pump(64);
                    dispatch(effect, EFF_EDIT_IDLE, 0, 0, ptr::null_mut(), 0.0);
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                println!("late    : effSetChunk index {used} after mainsChanged, {pumped} messages pumped");
            } else {
                println!("late    : effSetChunk index {used} after mainsChanged, no editor to pump");
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
            let back = read_chunk(effect, dispatch, 0);
            println!(
                "late    : effGetChunk index 0 -> {} bytes, head {:?}",
                back.len(),
                head_ascii(&back, 24)
            );
            // The state the plugin holds after the second send is the one that matters: it is what
            // it will render from. Dumping it under a .late name keeps the earlier dump comparable.
            if let Some(path) = dump_chunk {
                let late_path = format!("{path}.late");
                match std::fs::write(&late_path, &back) {
                    Ok(()) => println!("late    : {} bytes to {late_path}", back.len()),
                    Err(e) => println!("late    : could not write {late_path} ({e})"),
                }
            }
        }
    }

    // Program change selects a patch on instruments that publish one. Bank select goes first as
    // CC0/CC32, because a program number on its own addresses only the bank already current.
    if let Some(requested) = program {
        let patch = requested & 0x7f;
        let msb = ((bank >> 7) & 0x7f) as u8;
        let lsb = (bank & 0x7f) as u8;
        send_midi(dispatch, effect, 0xb0, 0, msb, 0);
        send_midi(dispatch, effect, 0xb0, 32, lsb, 0);
        send_midi(dispatch, effect, 0xc0, patch, 0, 0);
        println!("program : bank {bank} (msb {msb} lsb {lsb}), program {patch}");
    }

    let block = BLOCK_SIZE as usize;
    let rate = SAMPLE_RATE as f64;
    let total_blocks = ((seconds * rate) / block as f64).ceil() as usize;
    println!(
        "process : processReplacing {}, process {}",
        if (*effect).process_replacing.is_some() { "set" } else { "null" },
        if (*effect).process.is_some() { "set" } else { "null" }
    );

    // The notes are bucketed by the block their on and off land in, so the block loop is a
    // table lookup rather than a scan of the whole score once per block.
    let block_seconds = block as f64 / rate;
    let mut on_at: Vec<Vec<usize>> = vec![Vec::new(); total_blocks];
    let mut off_at: Vec<Vec<usize>> = vec![Vec::new(); total_blocks];
    for (i, n) in notes.iter().enumerate() {
        let on = (n.start / block_seconds).floor();
        let off = ((n.start + n.dur) / block_seconds).floor();
        if on >= 0.0 && (on as usize) < total_blocks {
            on_at[on as usize].push(i);
        }
        if off >= 0.0 && (off as usize) < total_blocks {
            off_at[off as usize].push(i);
        }
    }

    let mut in_bufs: Vec<Vec<f32>> = (0..inputs.max(1)).map(|_| vec![0.0f32; block]).collect();
    let mut out_bufs: Vec<Vec<f32>> = (0..outputs).map(|_| vec![0.0f32; block]).collect();
    let mut in_ptrs: Vec<*const f32> = in_bufs.iter_mut().map(|b| b.as_mut_ptr() as *const f32).collect();
    let mut out_ptrs: Vec<*mut f32> = out_bufs.iter_mut().map(|b| b.as_mut_ptr()).collect();

    let mut collected: Vec<f32> = Vec::with_capacity((total_blocks * block) as usize);
    let mut non_zero_blocks = 0usize;

    for b in 0..total_blocks {
        // The editor thread produces no samples, but a ROMpler may do its voice loading there, so
        // it has to keep running while audio is produced. A bounded pump every 32 blocks is enough
        // for that and cannot starve the render.
        if b % 32 == 0 {
            if let Some(w) = &editor {
                w.pump(16);
                dispatch(effect, EFF_EDIT_IDLE, 0, 0, ptr::null_mut(), 0.0);
            }
        }
        // Offs before ons, so a note that ends exactly where the next begins does not steal
        // the new voice through a shared pitch.
        for &i in &off_at[b] {
            let n = &notes[i];
            send_midi(dispatch, effect, 0x80, n.pitch, 0, 0);
        }
        for &i in &on_at[b] {
            let n = &notes[i];
            send_midi(dispatch, effect, 0x90, n.pitch, n.velocity, 0);
        }
        // A plugin that declares no inputs is handed a null input array: passing a pointer to
        // one silent buffer is legal in the spec but some instruments read inputs[1..] anyway.
        let in_arg: *const *const f32 = if inputs == 0 {
            ptr::null()
        } else {
            in_ptrs.as_ptr()
        };
        process(effect, in_arg, out_ptrs.as_mut_ptr(), block as i32);
        if out_bufs[0].iter().any(|s| *s != 0.0) {
            non_zero_blocks += 1;
        }
        // Only the first output channel pair is collected: this host makes a stereo file and a
        // plugin that declares more than two outputs would need a channel map, which is a
        // decision the caller should make rather than one this probe makes silently.
        let left = &out_bufs[0];
        let right = if outputs > 1 { &out_bufs[1] } else { &out_bufs[0] };
        for i in 0..block {
            collected.push(left[i]);
            collected.push(right[i]);
        }
    }

    dispatch(effect, EFF_MAINS_CHANGED, 0, 0, ptr::null_mut(), 0.0);
    println!(
        "blocks  : {non_zero_blocks} of {total_blocks} blocks carried non-zero output"
    );
    Ok(collected)
}

/// Hand one MIDI message to the plugin as a VstEvent at delta 0.
unsafe fn send_midi(
    dispatch: DispatchProc,
    effect: *mut AEffect,
    status: u8,
    data1: u8,
    data2: u8,
    delta: i32,
) {
    let mut event = VstMidiEvent {
        kind: 1, // kVstMidiType - the enum starts at 1, so 0 is not "midi" but "invalid"
        byte_size: 24,
        delta_frames: delta,
        flags: 0,
        note_length: 0,
        note_offset: 0,
        midi_data: [status, data1, data2, 0],
        detune: 0,
        note_off_velocity: 64,
        reserved1: 0,
        reserved2: 0,
    };
    let mut events = VstEvents {
        num_events: 1,
        reserved: 0,
        events: [&mut event as *mut VstMidiEvent, ptr::null_mut()],
    };
    dispatch(effect, EFF_PROCESS_EVENTS, 0, 0, &mut events as *mut VstEvents as *mut c_void, 0.0);
}

// ------------------------------------------------------------------ WAV out

fn write_wav_f32(path: &str, interleaved: &[f32], rate: u32, channels: u16) -> std::io::Result<()> {
    let data_bytes = (interleaved.len() * 4) as u32;
    let mut w = BufWriter::new(File::create(path)?);
    w.write_all(b"RIFF")?;
    w.write_all(&(36 + data_bytes).to_le_bytes())?;
    w.write_all(b"WAVE")?;
    w.write_all(b"fmt ")?;
    w.write_all(&16u32.to_le_bytes())?;
    // format 3 = IEEE float. The existing project-measure mode reads exactly this shape.
    w.write_all(&3u16.to_le_bytes())?;
    w.write_all(&channels.to_le_bytes())?;
    w.write_all(&rate.to_le_bytes())?;
    let byte_rate = rate * channels as u32 * 4;
    w.write_all(&byte_rate.to_le_bytes())?;
    w.write_all(&(channels * 4).to_le_bytes())?;
    w.write_all(&32u16.to_le_bytes())?;
    w.write_all(b"data")?;
    w.write_all(&data_bytes.to_le_bytes())?;
    for s in interleaved {
        w.write_all(&s.to_le_bytes())?;
    }
    w.flush()
}

// ------------------------------------------------------------------ main

fn main() {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let mut positional: Vec<String> = Vec::new();
    let mut preset_path: Option<String> = None;
    let mut notes_path: Option<String> = None;
    let mut chunk_index: Option<i32> = None;
    let mut chunk_offset: usize = 0;
    let mut program: Option<u8> = None;
    let mut bank: u16 = 0;
    let mut list_params = false;
    let mut raw_chunk_path: Option<String> = None;
    let mut dump_chunk: Option<String> = None;
    let mut open_editor = false;
    let mut editor_visible = true;
    let mut chunk_late = false;

    let mut cursor = 0;
    while cursor < argv.len() {
        match argv[cursor].as_str() {
            "--preset" | "-p" => {
                preset_path = argv.get(cursor + 1).cloned();
                cursor += 1;
            }
            "--notes" | "-n" => {
                notes_path = argv.get(cursor + 1).cloned();
                cursor += 1;
            }
            "--chunk-index" => {
                chunk_index = argv.get(cursor + 1).and_then(|s| s.parse().ok());
                cursor += 1;
            }
            "--chunk-offset" => {
                chunk_offset = argv.get(cursor + 1).and_then(|s| s.parse().ok()).unwrap_or(0);
                cursor += 1;
            }
            // Send the chunk again after mainsChanged. Some ROMplers only build a voice while their
            // engine is running, so the same bytes that arrive too early are accepted and ignored.
            "--chunk-late" => chunk_late = true,
            // A ROMpler whose patches live behind its own browser may still answer MIDI program
            // change - Nexus records a "preset-select" preference, which is that switch. Bank
            // select goes out as CC0 and CC32 first because a program number alone addresses
            // only the current bank.
            "--program" | "-P" => {
                program = argv.get(cursor + 1).and_then(|s| s.parse().ok());
                cursor += 1;
            }
            "--bank" => {
                bank = argv.get(cursor + 1).and_then(|s| s.parse().ok()).unwrap_or(0);
                cursor += 1;
            }
            "--list-params" => list_params = true,
            // A chunk exactly as a plugin wrote it: the tail of an FL project's 213 blob, or a file
            // a previous --dump-chunk produced. No envelope is parsed, because these are not .fxp.
            "--chunk" => {
                raw_chunk_path = argv.get(cursor + 1).cloned();
                cursor += 1;
            }
            // Writes back whatever state the plugin is holding, so a patch chosen in its own editor
            // can be captured once instead of guessed at.
            "--dump-chunk" => {
                dump_chunk = argv.get(cursor + 1).cloned();
                cursor += 1;
            }
            // A ROMpler may build the part that turns a preset into voices only after effEditOpen
            // hands it a window, which is why --preset alone can round-trip the state and still
            // render the patch the plugin booted with. Off by default: a window is a side effect
            // most plugins do not need.
            "--window" => open_editor = true,
            "--window-hidden" => {
                open_editor = true;
                editor_visible = false;
            }
            other => positional.push(other.to_string()),
        }
        cursor += 1;
    }

    let Some(plugin_path) = positional.first().cloned() else {
        eprintln!(
            "usage: kid-vst2-host <plugin.dll> [out.wav] [seconds] [midiNote]\n\
             \x20      [--notes <file.txt>] [--preset <file.fxp>] [--chunk <raw.bin>]\n\
             \x20      [--chunk-index 0|1] [--chunk-offset N] [--dump-chunk <out.bin>]\n\
             \x20      [--list-params]"
        );
        std::process::exit(2);
    };
    let out_path = positional
        .get(1)
        .cloned()
        .unwrap_or_else(|| String::from(r"D:\DaShaoHuo\cache\tmp\vst2-out.wav"));
    let seconds: f64 = positional.get(2).and_then(|s| s.parse().ok()).unwrap_or(1.0);
    let single_note: u8 = positional.get(3).and_then(|s| s.parse().ok()).unwrap_or(60);

    // Three ways in, and they are different formats rather than three spellings of one: --preset
    // reads an .fxp envelope, --chunk takes bytes a plugin wrote itself (the tail of an FL project's
    // 213 blob, or a file --dump-chunk produced), and neither means the plugin's default voice.
    let preset = match (preset_path.as_deref(), raw_chunk_path.as_deref()) {
        (Some(path), _) => match read_fxp(path) {
            Ok(fxp) => Some(fxp),
            Err(e) => {
                println!("preset  : could not read ({e})");
                std::process::exit(6);
            }
        },
        (None, Some(path)) => match std::fs::read(path) {
            Ok(bytes) => {
                println!("chunk   : {} bytes read from {path}", bytes.len());
                Some(Fxp {
                    name: String::from("raw chunk"),
                    chunk: bytes,
                    fx_magic: String::from("raw"),
                    fx_id: 0,
                    num_params: 0,
                })
            }
            Err(e) => {
                println!("chunk   : could not read {path} ({e})");
                std::process::exit(6);
            }
        },
        (None, None) => None,
    };

    // With --notes the render length follows the score; without it there is one note, placed
    // a tenth of the way in so the attack is not at sample zero and released before the end so
    // the tail is inside the file rather than cut off by it.
    let (notes, render_seconds) = match notes_path.as_deref() {
        Some(path) => match read_notes(path) {
            Ok(notes) => {
                let length = notes_length(&notes);
                println!("notes   : {} notes spanning {length:.3}s of {path}", notes.len());
                (notes, length + 1.0)
            }
            Err(e) => {
                println!("notes   : could not read ({e})");
                std::process::exit(8);
            }
        },
        None => (
            vec![Note {
                pitch: single_note,
                start: seconds * 0.10,
                dur: seconds * 0.60,
                velocity: 100,
            }],
            seconds,
        ),
    };

    println!("plugin  : {plugin_path}");
    if !Path::new(&plugin_path).exists() {
        println!("status  : missing on disk");
        std::process::exit(1);
    }

    unsafe {
        let effect = match load_vst2(&plugin_path) {
            Ok(e) => e,
            Err(e) => {
                println!("load    : failed ({e})");
                std::process::exit(3);
            }
        };

        // effOpen comes before anything is asked of the plugin. Most plugins answer a name
        // query either way, but an older one (EDIROL Orchestral) faults on effGetEffectName
        // when it has not been opened, and the fault takes the whole process down.
        let dispatch = match (*effect).dispatcher {
            Some(d) => d,
            None => {
                println!("load    : the plugin has no dispatcher");
                std::process::exit(7);
            }
        };
        dispatch(effect, EFF_OPEN, 0, 0, ptr::null_mut(), 0.0);

        let name = effect_string(effect, EFF_GET_EFFECT_NAME);
        let vendor = effect_string(effect, EFF_GET_VENDOR_STRING);
        let product = effect_string(effect, EFF_GET_PRODUCT_STRING);
        let category = effect_string(effect, EFF_GET_PLUG_CATEGORY);
        println!("name    : {}{}", name, if product.is_empty() { String::new() } else { format!(" / {product}") });
        println!("vendor  : {vendor}");
        println!(
            "io      : {} in / {} out, {} programs, {} params, uniqueId {:#x}, version {}",
            (*effect).num_inputs,
            (*effect).num_outputs,
            (*effect).num_programs,
            (*effect).num_params,
            (*effect).unique_id,
            (*effect).version
        );
        if !category.is_empty() {
            println!("category: {category}");
        }

        if list_params {
            dump_params(effect, dispatch);
        }
        if preset.is_none() {
            println!("preset  : none given - a ROMpler left without one renders silence");
        }

        match render(
            effect,
            preset.as_ref(),
            chunk_index,
            chunk_offset,
            &notes,
            program,
            bank,
            render_seconds,
            dump_chunk.as_deref(),
            open_editor,
            editor_visible,
            chunk_late,
        ) {
            Ok(samples) => {
                if let Err(e) = write_wav_f32(&out_path, &samples, SAMPLE_RATE, 2) {
                    println!("render  : could not write {out_path} ({e})");
                    std::process::exit(4);
                }
                let peak = samples.iter().fold(0.0f32, |m, s| m.max(s.abs()));
                let energy: f64 = samples.iter().map(|s| (*s as f64) * (*s as f64)).sum();
                let rms = if samples.is_empty() {
                    0.0
                } else {
                    (energy / samples.len() as f64).sqrt()
                };
                println!(
                    "render  : wrote {out_path} ({} float32 frames at {SAMPLE_RATE} Hz, {render_seconds:.3}s, peak {peak:.6}, rms {rms:.6})",
                    samples.len() / 2
                );
                if peak == 0.0 {
                    println!("measure : silence - the plugin produced no signal");
                }
            }
            Err(e) => {
                println!("render  : failed ({e})");
                std::process::exit(5);
            }
        }

        dispatch(effect, EFF_CLOSE, 0, 0, ptr::null_mut(), 0.0);
    }
}
