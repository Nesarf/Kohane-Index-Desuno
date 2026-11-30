//! A minimal host for FL Studio's own plugins.
//!
//! The Fruity plugins FL ships are not VST.  They expose one export, `CreatePlugInstance`, and
//! everything else travels through a callback the caller hands them.  This program supplies that
//! callback and nothing else, so that what the plugin asks for can be read off a trace instead of
//! guessed at.
//!
//! Shape, all of it measured from the plugin's own bytes:
//!
//!   CreatePlugInstance(rcx: ignored, rdx: host) -> *object
//!
//! The 42-byte export reads a class pointer out of its own data, overwrites rcx with it, copies
//! rdx into both r8 and r9, and calls the constructor.  So the host goes in the second slot and
//! the first one is dead weight.
//!
//! The constructor stores the host at `obj+0xA8` and a tag at `obj+0x08`, then calls
//!
//!   host->vtable[0](host, tag, msg, index, value)
//!
//! one entry, five arguments.  `msg` is an `FHD_*` id from the published FL plugin SDK; the
//! replies this program gives are the minimum a constructor needs to finish.
//!
//! Nothing here is a wrapper around FL.  A vector handler records the faulting address before the
//! process dies, because a plugin that rejects the host takes the whole process with it and the
//! address is the only thing that survives.

use std::ffi::c_void;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;

type Hmodule = *mut c_void;
type VectoredHandler = extern "system" fn(*mut c_void) -> i32;
type DispatchFn = extern "system" fn(*mut c_void, usize, i32, usize, usize) -> usize;
type CreateInstanceFn = extern "system" fn(usize, usize) -> *mut c_void;

mod waves;

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryW(path: *const u16) -> Hmodule;
    fn GetProcAddress(module: Hmodule, name: *const u8) -> *mut c_void;
    fn FreeLibrary(module: Hmodule) -> i32;
    fn AddVectoredExceptionHandler(first: u32, handler: VectoredHandler) -> *mut c_void;
}

#[link(name = "user32")]
extern "system" {
    fn GetDesktopWindow() -> usize;
}

static TRACE_PATH: OnceLock<String> = OnceLock::new();
static PROG_PATH_ANSI: OnceLock<Vec<u8>> = OnceLock::new();
static PROG_PATH_WIDE: OnceLock<Vec<u16>> = OnceLock::new();
/// The host object's address, so a message handler can hand it back.  One message needs exactly that:
/// see the 71 arm in `answer`.
static HOST_ADDR: OnceLock<usize> = OnceLock::new();
/// The block being rendered right now, so entries 36 and 37 can answer with it.  One block at a time
/// is the whole model: this host renders serially, so there is never a second one to confuse it with.
static CURRENT_IN: AtomicUsize = AtomicUsize::new(0);
static CURRENT_OUT: AtomicUsize = AtomicUsize::new(0);
static INPUT_FILLED: AtomicUsize = AtomicUsize::new(0);

/// Append one line to the trace.  A file, not a buffer: the run worth reading is the one that
/// ends the process, and a buffer dies with it.
fn trace(line: &str) {
    if let Some(path) = TRACE_PATH.get() {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{line}");
        }
    }
}

/// The single host entry point.  `msg` is an FHD_* id; everything else is the plugin's argument.
///
/// Entry and return are both traced.  A message with an entry line and no return line means the
/// plugin died inside the answer; a message with both means it died after the call came back,
/// which is a different bug in a different place.
extern "system" fn dispatch(
    host: *mut c_void,
    _tag: usize,
    msg: i32,
    index: usize,
    value: usize,
) -> usize {
    trace(&format!(
        "-> msg={msg:<3} 0x{msg:02x} host=0x{:x} index=0x{index:x} value=0x{value:x}",
        host as usize
    ));
    let answer = answer(msg, index, value);
    trace(&format!("<- msg={msg:<3} 0x{msg:02x} answer=0x{answer:x}"));
    answer
}

fn answer(msg: i32, index: usize, value: usize) -> usize {
    let _ = index;
    let _ = value;
    match msg {
        // FHD_WantIdle(13) and its relatives: a plain acknowledgement is enough.
        4 | 5 | 6 | 13 | 23 | 27 | 30 | 33 | 34 | 35 | 40 | 48 | 55 => 0,
        // FHD_LocateDataFile(14) / FHD_PackDataFile(28): echo the name that came in.
        14 | 28 => value,
        // FHD_GetProgPath(29): the engine directory, as text.  Set PROBE_NO_PROGPATH to answer
        // null instead, which is how the question "does the constructor survive a missing path"
        // gets asked without editing anything else.
        29 => {
            if std::env::var_os("PROBE_NO_PROGPATH").is_some() {
                0
            } else {
                PROG_PATH_WIDE.get().map(|s| s.as_ptr() as usize).unwrap_or(0)
            }
        }
        // FHD_GetMainFormHandle(46): a real window, so editor work has a parent.
        46 => unsafe { GetDesktopWindow() },
        // FHD_GetProjDataPath(47): the 20.7 build asks this; the 20.8 SDK no longer lists it.
        47 => PROG_PATH_ANSI.get().map(|s| s.as_ptr() as usize).unwrap_or(0),
        // Message 71, which the 20.8 SDK does not list and which nothing named until the fault was
        // read.  The answer is not stored as a number: the constructor wraps whatever comes back in a
        // small object at instance+0xe0, and later treats *(+8) of that wrapper as the host itself,
        // calling its method table entry 6.  Answering zero left the wrapper holding nothing, so
        // Soundgoodizer walked *(+8) of a null and died at the address the register capture kept
        // showing.  Answering with the host object is what the message is for.
        71 => HOST_ADDR.get().copied().unwrap_or(0),
        // FHD_GetNumInOut(50) / FHD_GetInName(51) / FHD_GetOutName(52): one in, one out.
        50 | 51 | 52 => 1,
        _ => 0,
    }
}

/// A host method that needs no answer.  Calls still arrive with their arguments; x64 has a single
/// calling convention, so an ignored argument list costs nothing and the caller pops its own frame.
/// The host's ComputeLRVol, entry 31 at +0xf8.  3x Osc calls it once per oscillator per block
/// to turn a pan and a volume into the two channel gains the renderer multiplies its samples by.
/// Answering with a no-op leaves both gains at zero - silence that looks like a plugin with
/// nothing to say.  Equal power across the pan, which is what FL's own host does.
extern "system" fn compute_lr_vol(
    _host: *mut c_void,
    left: *mut f32,
    right: *mut f32,
    pan: f32,
    volume: f32,
) -> usize {
    let angle = (pan.clamp(-1.0, 1.0) + 1.0) * 0.25 * std::f32::consts::PI;
    unsafe {
        if !left.is_null() {
            *left = angle.cos() * volume;
        }
        if !right.is_null() {
            *right = angle.sin() * volume;
        }
    }
    0
}

/// The host's entry at +0x30, which turns out to be a data-directory lookup and not anything the SDK
/// in this repository describes.  Once message 71 was answered correctly the calls arrived, and the
/// five of them name the paths the effect looks for:
///
///   Soundgoodizer\Data\             Soundgoodizer\Data\Samples\    Soundgoodizer\Data\Envelopes\
///   Soundgoodizer\Data\LFO\         Soundgoodizer\Data\Maps\
///
/// The arguments are a resource id (0x3fb), the relative path, two integers and a 1024-byte buffer, and
/// the answer is written into that buffer as well as returned.
///
/// The root was measured rather than assumed, and the value chose itself: all five relative paths exist
/// under %USERPROFILE%\Documents\Image-Line\, which is where FL keeps per-user plugin data.  Nothing was
/// tried and rejected - the five that the plugin asks for are the five that are there, including four
/// empty directories and the Data\ root itself, which is a difficult coincidence to get by guessing.
/// So the rule this host implements is that FL's search path starts at the user's Image-Line folder.
///
/// A path that is not there is answered with zero, which is the plugin's own not-found branch.  That is
/// the honest answer: inventing a path would send the effect to read something nobody put there.
extern "system" fn host_slot6(
    _host: usize,
    a: usize,
    b: usize,
    c: usize,
    d: usize,
    e: usize,
) -> usize {
    let text = unsafe {
        let bytes = b as *const u8;
        if bytes.is_null() {
            String::from("<null>")
        } else {
            let mut out = Vec::new();
            for i in 0..96usize {
                let byte = *bytes.add(i);
                if byte == 0 {
                    break;
                }
                out.push(byte);
            }
            String::from_utf8_lossy(&out).into_owned()
        }
    };
    // The user's Image-Line root.  Documents can be redirected, and on a redirected profile this
    // returns the profile path rather than the library path; that is a known limit, stated rather than
    // hidden, and it shows up in the trace as a path that does not exist rather than as a wrong answer.
    let root = std::env::var("USERPROFILE")
        .map(|home| format!("{home}\\Documents\\Image-Line\\"))
        .unwrap_or_default();
    let full = format!("{root}{text}");
    let found = !root.is_empty() && std::path::Path::new(&full).exists();
    trace(&format!(
        "host slot6: a=0x{a:x} text={text:?} c=0x{c:x} d=0x{d:x} -> {}{}",
        if found { "found " } else { "not found " },
        full
    ));
    if !found || e == 0 {
        return 0;
    }
    // The answer is a C string in a buffer the caller owns, 1024 bytes by its own local declaration.
    // Truncating is the safe failure: a path that does not fit is not a path this caller can use, and
    // writing past the end would corrupt its frame.
    if full.len() >= 1024 {
        return 0;
    }
    unsafe {
        let dst = e as *mut u8;
        std::ptr::copy_nonoverlapping(full.as_ptr(), dst, full.len());
        *dst.add(full.len()) = 0;
    }
    1
}

extern "system" fn noop() -> usize {
    0
}

/// Entries 36 and 37: where the plugin's input and output are.
///
/// TIOBuffer is `{ void *Buffer; DWORD Flags; }`, sixteen bytes once the padding is counted, and the
/// host writes into the caller's struct rather than returning a pointer - the return value is not the
/// interface.  Flags carries IO_Filled (1) on an input that holds signal, and IO_Lock/IO_Unlock (0 and
/// 1) around an output the plugin is about to add to.  This host is serial and holds no lock at all, so
/// the flag reports what is true here rather than pretending to synchronise: an input is filled when a
/// previous stage wrote one, and an output is always unlocked because nothing else can be writing.
///
/// Neither plugin measured so far asks these - an effect takes its buffers as Eff_Render arguments and
/// 3x Osc asks GetMixBuffer - so the honest statement is that this is the layer for the next plugin
/// rather than a fix for the current two.  The trace says which, every block.
unsafe fn write_io_buffer(iobuf: usize, buffer: usize, flags: u32) {
    if iobuf == 0 {
        return;
    }
    *((iobuf) as *mut usize) = buffer;
    *((iobuf + 8) as *mut u32) = flags;
}

extern "system" fn get_in_buffer(_host: usize, _tag: usize, index: usize, iobuf: usize) -> usize {
    let buffer = CURRENT_IN.load(Ordering::Relaxed);
    let filled = INPUT_FILLED.load(Ordering::Relaxed) as u32;
    trace(&format!(
        "host get_in_buffer index {index} -> 0x{buffer:x} flags {filled}"
    ));
    unsafe { write_io_buffer(iobuf, buffer, filled) };
    buffer
}

extern "system" fn get_out_buffer(_host: usize, _tag: usize, index: usize, iobuf: usize) -> usize {
    let buffer = CURRENT_OUT.load(Ordering::Relaxed);
    trace(&format!("host get_out_buffer index {index} -> 0x{buffer:x}"));
    // IO_Lock is 0, so an output that is about to be written carries no flag at all.
    unsafe { write_io_buffer(iobuf, buffer, 0) };
    buffer
}

/// A voice-based generator.  Notes arrive as voices and each voice renders its own block, which
/// is the other conversation in the goal and the reason the class table separates the two: an
/// effect implements slot 7 (Eff_Render) and leaves 8 empty, while this generator leaves both
/// empty and fills 9 through 13 - TriggerVoice, Voice_Release, Voice_Kill, Voice_ProcessEvent and
/// Voice_Render.
unsafe fn run_voice_generator(instance: *mut c_void, vmt: usize) {
    const FRAMES: usize = 4800; // 100 ms per block
    const BLOCKS: usize = 8;    // 800 ms, long enough for a release to show

    let slot = |index: usize| *((vmt + index * 8) as *const usize);
    let trigger: extern "system" fn(*mut c_void, *mut f32, usize) -> usize =
        std::mem::transmute(slot(9));
    let release: extern "system" fn(*mut c_void, usize) = std::mem::transmute(slot(10));
    let kill: extern "system" fn(*mut c_void, usize) = std::mem::transmute(slot(11));
    let render: extern "system" fn(*mut c_void, usize, *mut f32, *mut i32) -> i32 =
        std::mem::transmute(slot(13));
    let process_param: extern "system" fn(*mut c_void, i32, i32, i32) -> i32 =
        std::mem::transmute(slot(6));

    // The render loop walks three 0x24-byte records from instance+0x160.  Printing the whole
    // block says what the constructor actually left there, which is more useful than probing
    // one field at a time: 27 words, three records.
    let osc = instance as usize + 0x160;
    // Three 0x24-byte records, not one, and the parameter table says which field is which. Oscillator 1
    // has no mix level at all while oscillators 2 and 3 each own one - parameters 6 and 13, from the
    // names the plugin itself answers - so the float at +4 is a mix amount and not a phase word. It
    // reads 0x3F800000 in record 1 because oscillator 1 is always mixed at 1.0, and a record whose mix
    // is zero takes the plain phase-advance path instead of the wavetable read at +24. That reading
    // arrived from the control names rather than from guessing at the field, and it explains the older
    // observation that writing parameter 1 never moved +4: that control is the shape, which reaches
    // +24 through the host pool.
    let osc_record = |index: usize| -> (f32, usize) {
        let base = osc + index * 0x24;
        (*((base + 4) as *const f32), *((base + 24) as *const usize))
    };
    for index in 0..3usize {
        let (mix, table) = osc_record(index);
        trace(&format!("osc{} mix {mix} table 0x{table:x}", index + 1));
    }
    let mut words = Vec::new();
    for index in 0..32usize {
        let raw = *((osc + index * 4) as *const u32);
        words.push(format!("[{index}]{raw:#010x}"));
    }
    trace(&format!("osc block: {}", words.join(" ")));
    // The two fields Voice_Render branches on besides the record itself: the active oscillator
    // index and the flag that chooses the second half-block pass.
    let active = *((instance as usize + 0x1d4) as *const i32);
    let pass2 = *((instance as usize + 0x1dd) as *const u8);
    trace(&format!("active osc {active} pass2 {pass2}"));
    // The renderer takes the wavetable path whenever the record's phase word is non-zero, and
    // the pointer it reads was never filled by anything the host has sent so far.  Standing one
    // in says whether the rest of the path works: if audio comes back, the only remaining
    // question is who was supposed to write that pointer, not whether the renderer is right.
    let table: &'static mut [f32] = Box::leak(vec![0.0f32; 1 << 14].into_boxed_slice());
    for (index, value) in table.iter_mut().enumerate() {
        let phase = index as f32 / (1 << 14) as f32;
        *value = (phase * 2.0 * std::f32::consts::PI).sin();
    }
    *((osc + 24) as *mut usize) = table.as_mut_ptr() as usize;
    trace(&format!("wavetable stood in at 0x{:x}", table.as_ptr() as usize));

    let shape_before = *((osc + 4) as *const u32);
    // Which built-in shape to ask for.  Writing the shape parameter with flag 5 (apply plus the
    // create bit) is what makes ProcessParam copy the matching table out of the host pool.
    let wanted_shape: i32 = std::env::var("PROBE_SHAPE")
        .ok()
        .and_then(|text| text.parse().ok())
        .unwrap_or(0);
    let applied = process_param(instance, 0, 0, 1);
    let applied_shape = process_param(instance, 1, wanted_shape, 5);
    let shape_after = *((osc + 4) as *const u32);
    let wavetable = *((osc + 24) as *const usize);
    trace(&format!(
        "osc1 shape asked {wanted_shape}: record {shape_before:#x} -> {shape_after:#x} (applied {applied}, shape {applied_shape}) wavetable 0x{wavetable:x}"
    ));

    // Oscillators 2 and 3 now, through the two controls each one owns: a mix level to make it wanted
    // (6 and 13) and a shape to give it a table (8 and 15). The shape call is the same one oscillator 1
    // already answers, so the only new fact being tested is the parameter number - and the mix is what
    // decides whether the renderer visits the record at all, which is why it is written first and with
    // the plain apply flag rather than the create flag.
    //
    // The value scale is the open question and it is measured rather than assumed: a mix of 0 leaves
    // the record at zero and the render identical to one oscillator, and the level is then walked so
    // the output can be compared against the sum the mix says it should be.
    let env_i32 = |name: &str, fallback: i32| -> i32 {
        std::env::var(name).ok().and_then(|text| text.parse().ok()).unwrap_or(fallback)
    };
    let mix_flag = env_i32("PROBE_MIX_FLAG", 0x11);
    // What the three records actually are, measured rather than guessed:
    //
    //   +0   phase offset in cycles, added to the voice pitch
    //   +4   mix level, normalised so that the three records sum to one
    //   +8   left gain, the value ComputeLRVol produces from a pan and a volume
    //   +12  right gain, the same
    //   +24  wavetable pointer, filled out of the host pool by the shape control
    //   +32  byte, non-zero selects a fixed increment instead of the pitch one
    //
    // The mix is a complement and not a gain. With oscillator 2 at m2 and oscillator 3 at m3, record 1
    // gets (1 - m2)(1 - m3), record 2 gets m2(1 - m3) and record 3 gets m3, and the three sum to one.
    // That is why sweeping oscillator 2's mix changes nothing audible while both records still carry
    // the same table: the two channels are complementary and their sum is constant, so a correct
    // render looks exactly like no render at all. Every reading that said "oscillator 2 is not being
    // rendered" was really saying "oscillator 2 is cancelling oscillator 1".
    //
    // The second trap: +8 and +12 are computed when a voice is built, not when a control moves, so
    // reading them straight after a ProcessParam write returns the previous note's gains. They are
    // read again after TriggerVoice for exactly that reason.
    //
    // The parameter map, from the names the plugin itself answers to GetParamName:
    //   0 Osc 1 panning        7 Osc 2 panning       14 Osc 3 panning
    //   1 Osc 1 shape          8 Osc 2 shape         15 Osc 3 shape
    //   2 Osc 1 coarse pitch   9 Osc 2 coarse pitch  16 Osc 3 coarse pitch
    //   3 Osc 1 fine pitch    10 Osc 2 fine pitch    17 Osc 3 fine pitch
    //   4 Osc 1 stereo phase  11 Osc 2 stereo phase  18 Osc 3 stereo phase
    //   5 Osc 1 detune        12 Osc 2 detune        19 Osc 3 detune
    //   6 Osc 2 mix level     13 Osc 3 mix level     20 Stereo phase randomness
    //
    // Oscillator 1 has no mix level because it is what the other two are mixed against.
    for (osc_index, mix_param, shape_param, pitch_param, mix_env, shape_env, pitch_env) in [
        (1usize, 6i32, 8i32, 9i32, "PROBE_OSC2_MIX", "PROBE_OSC2_SHAPE", "PROBE_OSC2_PITCH"),
        (2, 13, 15, 16, "PROBE_OSC3_MIX", "PROBE_OSC3_SHAPE", "PROBE_OSC3_PITCH"),
    ] {
        let wanted_mix = env_i32(mix_env, 0);
        if wanted_mix == 0 {
            continue;
        }
        let wanted = env_i32(shape_env, 0);
        let wanted_pitch = env_i32(pitch_env, i32::MIN);
        let applied_mix = process_param(instance, mix_param, wanted_mix, mix_flag);
        let applied = process_param(instance, shape_param, wanted, 5);
        // The coarse pitch is the judge that separates "a second oscillator" from "the same table
        // mixed at another level": if the record is really its own voice, an octave here has to move
        // the crossing count and leave the level alone.
        if wanted_pitch != i32::MIN {
            let applied_pitch = process_param(instance, pitch_param, wanted_pitch, mix_flag);
            trace(&format!("osc{} coarse pitch asked {wanted_pitch} (applied {applied_pitch})", osc_index + 1));
        }
        let (mix, table) = osc_record(osc_index);
        trace(&format!(
            "osc{} asked mix {wanted_mix} (flag {mix_flag:#x}) shape {wanted}: record mix {mix} table 0x{table:x} (applied mix {applied_mix}, shape {applied})",
            osc_index + 1
        ));
        // Voice_Render reads four things per record: the mix at +4 decides whether the record is
        // rendered at all, the wavetable pointer at +24 is what it renders, and the two floats at +8
        // and +12 are the per-oscillator output gains - the values ComputeLRVol produces from a pan
        // and a volume. Record 1 arrives from construction with 0.70710677 in both, and records 2 and
        // 3 arrive with zero, so writing them by hand is the shortest way to find out whether the
        // zero is what silences those two. If the output moves, the renderer was always willing and
        // the missing piece is whoever fills those two words.
        if env_i32("PROBE_OSC_GAIN", 0) != 0 {
            let gain = 0.70710677f32;
            let base = osc + osc_index * 0x24;
            *((base + 8) as *mut f32) = gain;
            *((base + 12) as *mut f32) = gain;
            trace(&format!("osc{} gains written by hand {gain} {gain}", osc_index + 1));
        }
    }

    // TVoiceParams is two TLevelParams of {Pan, Vol, Pitch in cents, FCut, FRes}, all float.
    // The init and final sets are identical: nothing is being swept, the voice just plays.
    // The pitch is the judge: one octave up should double the zero-crossing rate and leave the
    // level alone, and a rate that does not move would mean the note never reached the oscillator.
    let pitch_cents: f32 = std::env::var("PROBE_PITCH")
        .ok()
        .and_then(|text| text.parse().ok())
        .unwrap_or(0.0);
    trace(&format!("voice pitch {pitch_cents} cents"));
    let mut params = [0.0f32; 10];
    params[0] = 0.0; // init pan, centred
    params[1] = 0.5; // init volume
    params[2] = pitch_cents; // init pitch, in cents off the channel's root note
    params[3] = 1.0; // init filter cutoff, open
    params[4] = 0.0; // init resonance
    params[5] = 0.0; // final pan
    params[6] = 0.5; // final volume
    params[7] = pitch_cents; // final pitch
    params[8] = 1.0; // final cutoff
    params[9] = 0.0; // final resonance

    let handle = trigger(instance, params.as_mut_ptr(), 0);
    trace(&format!("trigger_voice -> 0x{handle:x}"));
    // The per-oscillator gains again, now that a note exists. If a parameter write only stores a
    // control and the gains are computed when a voice is built, this is where they appear - and if
    // they do not appear here either, then nothing on this path computes them and the voice that
    // already sounds is sounding on a value left by the constructor.
    for index in 0..3usize {
        let base = osc + index * 0x24;
        let mix = *((base + 4) as *const f32);
        let left = *((base + 8) as *const f32);
        let right = *((base + 12) as *const f32);
        trace(&format!("after trigger: osc{} mix {mix} L {left} R {right}", index + 1));
    }
    if handle == 0 {
        trace("trigger_voice answered nothing, this generator wants a different setup");
        return;
    }

    let out: &'static mut [f32] = Box::leak(vec![0.0f32; FRAMES * 2].into_boxed_slice());
    let mut collected: Vec<f32> = Vec::with_capacity(FRAMES * 2 * BLOCKS);
    let mut peak = 0.0f32;
    let mut energy = 0.0f64;
    let mut sum = 0.0f64;
    for block in 0..BLOCKS {
        out.iter_mut().for_each(|value| *value = 0.0);
        let mut length = FRAMES as i32;
        let status = render(instance, handle, out.as_mut_ptr(), &mut length);
        // Rising zero crossings on the left channel: a frequency, not a level, so it is the one
        // reading that can tell an octave up from a louder note.  4800 frames at 48 kHz is 100 ms.
        let mut crossings = 0usize;
        let mut previous = 0.0f32;
        for frame in out.chunks_exact(2) {
            if previous <= 0.0 && frame[0] > 0.0 {
                crossings += 1;
            }
            previous = frame[0];
        }
        collected.extend_from_slice(out);
        let mut block_peak = 0.0f32;
        for value in out.iter() {
            block_peak = block_peak.max(value.abs());
            peak = peak.max(value.abs());
            energy += (*value as f64) * (*value as f64);
            sum += *value as f64;
        }
        if block == 0 || block == BLOCKS - 1 {
            // FVR_Ok is 0, FVR_NoMoreData is 1.
            trace(&format!(
                "voice_render block {block}: status {status} length {length} peak {block_peak:.6} crossings {crossings}"
            ));
        }
    }
    let rms = (energy / (FRAMES * 2 * BLOCKS) as f64).sqrt();
    let mean = sum / (FRAMES * 2 * BLOCKS) as f64;
    // Crest factor is what separates the waveforms at equal peak: a square is 1.000, a sine
    // 0.707, a saw or triangle 0.577.  The mean separates the asymmetric ones, since a
    // quarter-width pulse sits well below zero while a square averages out.
    trace(&format!(
        "voice out: peak {peak:.6} rms {rms:.6} crest {:.4} mean {mean:+.6}",
        peak as f64 / rms
    ));

    release(instance, handle);
    kill(instance, handle);
    trace("voice released and killed");

    // The render is a file when the caller asked for one: another process can then measure the
    // samples instead of trusting these numbers, which is what makes it a reference.
    if let Some(path) = std::env::var("PROBE_WAV").ok().filter(|text| !text.is_empty()) {
        write_wav(&path, &collected, 48000);
    }
}
/// first because an effect adds to its output buffer rather than replacing it, so a leftover
/// reading from a previous call would be measured as if the plugin had written it.
unsafe fn render_once(
    render: extern "system" fn(*mut c_void, *mut f32, *mut f32, i32),
    instance: *mut c_void,
    src: &[f32],
    dst: &mut [f32],
    frames: usize,
) -> (f32, f32) {
    for value in dst.iter_mut() {
        *value = 0.0;
    }
    // Published before the call and cleared after it, so a plugin that asks entries 36 and 37 during
    // its own render gets this block and nothing else.  Cleared rather than left standing: a stale
    // pointer that outlives the block is how a host hands out memory it no longer owns.
    CURRENT_IN.store(src.as_ptr() as usize, Ordering::Relaxed);
    CURRENT_OUT.store(dst.as_mut_ptr() as usize, Ordering::Relaxed);
    INPUT_FILLED.store(1, Ordering::Relaxed);
    render(instance, src.as_ptr() as *mut f32, dst.as_mut_ptr(), frames as i32);
    CURRENT_IN.store(0, Ordering::Relaxed);
    CURRENT_OUT.store(0, Ordering::Relaxed);
    INPUT_FILLED.store(0, Ordering::Relaxed);
    let mut peak = 0.0f32;
    let mut energy = 0.0f64;
    for value in dst.iter() {
        peak = peak.max(value.abs());
        energy += (*value as f64) * (*value as f64);
    }
    (peak, (energy / dst.len() as f64).sqrt() as f32)
}

/// Records where the process died.  EXCEPTION_POINTERS -> EXCEPTION_RECORD, and the faulting
/// address sits at +16 of that record (code 4, flags 4, nested record 8, address 8).
extern "system" fn on_vectored(pointers: *mut c_void) -> i32 {
    unsafe {
        let record = *(pointers as *const *const u8);
        let context = *(pointers as *const *const u8).add(1) as *const u8;
        if !record.is_null() {
            let code = *(record as *const u32);
            let address = *(record.add(16) as *const usize);
            let mut line = format!("FAULT code=0x{code:08x} address=0x{address:x}");
            if !context.is_null() {
                // Win64 CONTEXT: Rax 0x78, Rcx 0x80, Rdx 0x88, Rsp 0x98, Rip 0xF8.
                let rax = *(context.add(0x78) as *const usize);
                let rcx = *(context.add(0x80) as *const usize);
                let rdx = *(context.add(0x88) as *const usize);
                let rsp = *(context.add(0x98) as *const usize);
                let rip = *(context.add(0xF8) as *const usize);
                let ret = *(rsp as *const usize);
                line.push_str(&format!(
                    " rax=0x{rax:x} rcx=0x{rcx:x} rdx=0x{rdx:x} rsp=0x{rsp:x} rip=0x{rip:x} caller=0x{ret:x}"
                ));
            }
            trace(&line);
        }
    }
    0 // EXCEPTION_CONTINUE_SEARCH
}

/// Write an interleaved stereo buffer as a 32-bit IEEE-float WAV.  The point is that the file
/// outlives this process: a caller in another process measures the samples rather than taking
/// this host's word for what they contain.
fn write_wav(path: &str, samples: &[f32], sample_rate: u32) {
    use std::io::Write;
    let channels = 2u16;
    let bits = 32u16;
    let block_align = channels * bits / 8;
    let byte_rate = sample_rate * block_align as u32;
    let data_bytes = (samples.len() * 4) as u32;
    let mut out = Vec::with_capacity(44 + samples.len() * 4);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&3u16.to_le_bytes()); // 3 = IEEE float
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for value in samples {
        out.extend_from_slice(&value.to_le_bytes());
    }
    match std::fs::File::create(path) {
        Ok(mut file) => {
            let _ = file.write_all(&out);
            trace(&format!("wrote {path} ({} bytes)", out.len()));
        }
        Err(error) => trace(&format!("could not write {path}: {error}")),
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: kohane-fl-host <plugin.dll> <prog-path> <trace.log>");
        std::process::exit(2);
    }
    let (plugin, prog, trace_file) = (&args[1], &args[2], &args[3]);

    let _ = std::fs::remove_file(trace_file);
    let _ = TRACE_PATH.set(trace_file.clone());
    trace(&format!("plugin {plugin}"));
    trace(&format!("prog   {prog}"));

    let prog_ansi = {
        let mut v = prog.as_bytes().to_vec();
        v.push(0);
        v
    };
    let _ = PROG_PATH_ANSI.set(prog_ansi);
    let _ = PROG_PATH_WIDE.set(wide(prog));

    unsafe {
        AddVectoredExceptionHandler(1, on_vectored);

        let path = wide(plugin);
        let module = LoadLibraryW(path.as_ptr());
        if module.is_null() {
            trace("LoadLibrary failed");
            eprintln!("LoadLibrary failed: {}", std::io::Error::last_os_error());
            std::process::exit(1);
        }
        trace(&format!("loaded 0x{:x}", module as usize));

        let proc = GetProcAddress(module, b"CreatePlugInstance\0".as_ptr());
        if proc.is_null() {
            trace("no CreatePlugInstance export");
            std::process::exit(1);
        }

        // The host interface is a full Delphi method table, not one entry.  fp_plugclass.h lists
        // it in order, and the plugin's own calls confirm the numbering: building a wavetable
        // calls the host at +0x100 and +0x108, which are LockPlugin and UnlockPlugin, entries 32
        // and 33.  A two-entry table answers Dispatcher and then jumps past its end into nothing,
        // which is exactly the null call the vector handler caught.
        const VTABLE_SLOTS: usize = 128;
        let vtable: &'static mut [usize; VTABLE_SLOTS] = Box::leak(Box::new([0usize; VTABLE_SLOTS]));
        for slot in vtable.iter_mut() {
            *slot = noop as *const () as usize;
        }
        // Through a pointer, not straight from the function item: the direct cast the compiler
        // warns about does not promise a callable entry address.
        vtable[0] = dispatch as *const () as usize;   // 0 = Dispatcher(Sender, ID, Index, Value)
        // 31 = ComputeLRVol(float &LVol, float &RVol, float Pan, float Volume).  The count is
        // fixed by the two neighbours already measured on another plugin: LockPlugin and
        // UnlockPlugin answer at +0x100 and +0x108, entries 32 and 33.
        vtable[31] = compute_lr_vol as *const () as usize;
        // 6 = the entry Soundgoodizer reaches during construction.  Filled with a real function rather
        // than the no-op so the trace says whether the call arrives at all.
        vtable[6] = host_slot6 as *const () as usize;
        // 36 and 37 are GetInBuffer and GetOutBuffer, counted off the SDK's declaration order and
        // pinned by the same two neighbours that fixed 31: LockPlugin and UnlockPlugin answer at
        // entries 32 and 33, which comes out one short of GetInBuffer if a single earlier entry is
        // dropped.  They answer with the block being rendered.
        vtable[36] = get_in_buffer as *const () as usize;
        vtable[37] = get_out_buffer as *const () as usize;

        // The size that matters is not how many entries the host has methods for, it is how many
        // fields a plugin reads.  TFruityPlugHost carries a class pointer, two ints, a window handle,
        // ten wavetable pointers, four temp-buffer pointers and thirty reserved ints, which comes to
        // 0x100 bytes - and a host sized to the seven wavetables it fills is a host that hands out
        // whatever happens to sit after it.  That was the second plugin's crash: a 12-word host, read
        // past its end, produced a call to an address outside every loaded module.
        let host: &'static mut [usize; 40] = Box::leak(Box::new([0usize; 40]));
        host[0] = vtable.as_ptr() as usize;
        // *(self+0xa8) is this host object, and ProcessParam copies the wavetable for shape N
        // straight out of *(host + 0x18 + N*8).  So entries 3 through 9 are the seven waveforms
        // themselves, not a pointer to a list of them - the first attempt put a list there and
        // the plugin read the list's address as if it were a table.
        //
        // Seven is all the built-in control can reach, because ProcessParam only reads this pool
        // while the Shape value is below six.  So the seven slots get one variant from each of
        // seven families rather than six neighbours of one, and the rest of the library reaches
        // the plugin through the custom-table pointer at self+0x158, which is the branch that
        // takes over from value six onwards.
        let library: &'static mut Vec<waves::Wave> = Box::leak(Box::new(waves::build()));
        trace(&format!(
            "wave library: {} entries, {} distinct crest/mean/crossing triples",
            library.len(),
            waves::distinct_shapes(library)
        ));
        for slot in 0..7usize {
            let index = (slot * 6).min(library.len() - 1);
            host[3 + slot] = library[index].samples.as_ptr() as usize;
        }
        trace(&format!(
            "wavetables at entries 3..10: 0x{:x} 0x{:x} 0x{:x}",
            host[3], host[4], host[9]
        ));
        trace(&format!(
            "host   0x{:x} vtable 0x{:x} dispatch 0x{:x}",
            host.as_ptr() as usize,
            vtable.as_ptr() as usize,
            vtable[0]
        ));

        let create: CreateInstanceFn = std::mem::transmute(proc);
        // Both slots get the host.  The export copies rdx into r8 and r9 and overwrites rcx with
        // its own class pointer, so slot 1 should not matter - but the probe that worked handed
        // in the host twice, and matching that removes one difference from the next run.
        let host_addr = host.as_ptr() as usize;
        let _ = HOST_ADDR.set(host_addr);
        let instance = create(host_addr, host_addr);
        trace(&format!("instance 0x{:x}", instance as usize));

        if instance.is_null() {
            println!("RESULT: CreatePlugInstance answered null");
        } else {
            println!("RESULT: an instance was constructed at 0x{:x}", instance as usize);

            // The object's first word is its class table, and every entry is a method the host
            // may call.  Which entries exist and which ones land inside this module is the
            // question the next step needs answered, so it is written down rather than assumed.
            let base = module as usize;
            let limit = base + 0xA0_0000; // generous: the largest plugin here is 9.3 MB
            let vmt = *(instance as *const usize);
            trace(&format!("vmt 0x{vmt:x}"));
            let mut eff_render = 0usize;
            for slot in 0..24usize {
                let entry = *((vmt + slot * 8) as *const usize);
                if slot == 7 {
                    eff_render = entry;
                }
                let mark = if entry >= base && entry < limit { "  in-module" } else { "" };
                trace(&format!("vmt[{slot:>2}] 0x{entry:x}{mark}"));
            }

            // Slot 7 is Eff_Render(source, dest, length) - the source buffer is handed in
            // directly rather than fetched from the host, which is why an effect can be driven
            // without GetInBuffer.  A ramp of silence through it would prove nothing about the
            // plugin, so the input is a 440 Hz tone and the output is measured against it.
            const FRAMES: usize = 4800; // 100 ms at 48 kHz
            let src: &'static mut [f32] = Box::leak(vec![0.0f32; FRAMES * 2].into_boxed_slice());
            let dst: &'static mut [f32] = Box::leak(vec![0.0f32; FRAMES * 2].into_boxed_slice());
            for frame in 0..FRAMES {
                let phase = frame as f32 * 440.0 * 2.0 * std::f32::consts::PI / 48000.0;
                let value = phase.sin() * 0.5;
                src[frame * 2] = value;
                src[frame * 2 + 1] = value;
            }
            // Parameter names are read before the branch, because both conversations need them:
            // an effect to sweep, a generator to find which control builds its oscillators.
            let dispatcher: extern "system" fn(*mut c_void, usize, usize, usize) -> usize =
                std::mem::transmute(*((vmt + 8) as *const usize));
            let get_name: extern "system" fn(*mut c_void, i32, i32, i32, *mut u8) =
                std::mem::transmute(*((vmt + 4 * 8) as *const usize));
            let limit: usize = std::env::var("PROBE_PARAMS")
                .ok()
                .and_then(|text| text.parse().ok())
                .unwrap_or(4);
            let mut name = vec![0u8; 512];
            let mut param_count = 0usize;
            for index in 0..limit {
                name.iter_mut().for_each(|byte| *byte = 0);
                get_name(instance as *mut c_void, 0, index as i32, 0, name.as_mut_ptr());
                let text = String::from_utf8_lossy(&name);
                let text = text.split('\0').next().unwrap_or("");
                if text.is_empty() {
                    break;
                }
                // FL prefixes a displayed name with ^X markers for colour and emphasis.
                let mut plain = String::new();
                let mut chars = text.chars();
                while let Some(ch) = chars.next() {
                    if ch == '^' {
                        chars.next();
                    } else {
                        plain.push(ch);
                    }
                }
                let info = dispatcher(instance as *mut c_void, 26, index, 0);
                trace(&format!("param[{index}] {plain:?} raw={text:?} info=0x{info:x}"));
                param_count += 1;
            }
            trace(&format!("param count {param_count} (limit {limit})"));

            // Three messages FL sends before the first block.  Without them a plugin answers
            // every render with a passthrough, and a generator leaves its oscillators
            // unbuilt - which reads as a null wavetable rather than as a missing message.
            for (id, index, value, label) in [
                (4usize, 0usize, 48000usize, "SetSampleRate"),
                (3, 0, FRAMES, "SetBlockSize"),
                (11, 0, 1, "SetEnabled"),
            ] {
                let answer = dispatcher(instance as *mut c_void, id, index, value);
                trace(&format!("dispatcher {label}(value {value}) -> {answer}"));
            }

            let gen_render = *((vmt + 8 * 8) as *const usize);
            if eff_render != 0 && eff_render == gen_render {
                // Slots 7 and 8 hold the same address, so both are Delphi's stub: this plugin
                // renders through voices instead of through either block entry.  That is the
                // generator conversation, and it is a different one all the way down.
                trace("class table: Eff_Render and Gen_Render are one stub, this is a voice generator");
                run_voice_generator(instance as *mut c_void, vmt);
            } else if eff_render == 0 {
                trace("eff_render: slot 7 is empty, this plugin does not render");
            } else {
                let render: extern "system" fn(*mut c_void, *mut f32, *mut f32, i32) =
                    std::mem::transmute(eff_render);
                let process_param: extern "system" fn(*mut c_void, i32, i32, i32) -> i32 =
                    std::mem::transmute(*((vmt + 6 * 8) as *const usize));

                trace(&format!("eff_render 0x{eff_render:x} frames {FRAMES}"));
                // A chain, not a repeat.  Feeding the same input twice only says the plugin is
                // deterministic; copying each output back into the input says the signal a stage
                // produced is the signal the next stage consumes, which is the whole of what a mixer
                // track is and the thing this host had no way to show before.  A compressor run this
                // way has to move: each pass sees a level closer to its own target.
                let passes: usize = std::env::var("PROBE_PASSES")
                    .ok()
                    .and_then(|text| text.parse().ok())
                    .unwrap_or(3usize)
                    .max(1);
                let mut last = (0.0f32, 0.0f32);
                for pass in 0..passes {
                    let (peak, rms) = render_once(render, instance as *mut c_void, src, dst, FRAMES);
                    trace(&format!("  pass {pass}: peak {peak:.6} rms {rms:.6}"));
                    last = (peak, rms);
                    if pass + 1 < passes {
                        src.copy_from_slice(dst);
                    }
                }
                let (peak, rms) = last;
                trace(&format!(
                    "render chain: {passes} pass(es), last peak {peak:.6} rms {rms:.6}"
                ));

                // A second effect, so the signal crosses from one plugin into another rather than
                // round in a circle inside one.  The two libraries share this host, which is exactly
                // what FL does: one host object, many plugins, each with its own class table.
                //
                // The judgement needs three readings, not two.  A alone and the chain A into B can
                // look the same if B is near-identity, so B is also run alone on the same tone - and
                // then the chain reading has to sit between two readings that differ from each other,
                // which no single gain stage can fake.
                if let Ok(path) = std::env::var("PROBE_CHAIN_DLL") {
                    if !path.is_empty() {
                        for frame in 0..FRAMES {
                            let phase = frame as f32 * 440.0 * 2.0 * std::f32::consts::PI / 48000.0;
                            let value = phase.sin() * 0.5;
                            src[frame * 2] = value;
                            src[frame * 2 + 1] = value;
                        }
                        let module_b = LoadLibraryW(wide(&path).as_ptr());
                        let proc_b = if module_b.is_null() {
                            trace(&format!("chain: could not load {path}"));
                            std::ptr::null_mut()
                        } else {
                            GetProcAddress(module_b, b"CreatePlugInstance\0".as_ptr())
                        };
                        if proc_b.is_null() {
                            trace("chain: the second library has no CreatePlugInstance");
                        } else {
                            let create_b: CreateInstanceFn = std::mem::transmute(proc_b);
                            let instance_b = create_b(host_addr, host_addr);
                            trace(&format!("chain: second instance 0x{:x}", instance_b as usize));
                            if !instance_b.is_null() {
                                let vmt_b = *((instance_b as usize) as *const usize);
                                trace(&format!("chain: vmt_b 0x{vmt_b:x}"));
                                // Printed for the same reason the first plugin's table was printed: the
                                // slot number that works for one class is a measurement, not a rule, and
                                // the second class has to be read rather than assumed.
                                for slot in 0..16usize {
                                    let entry = *((vmt_b + slot * 8) as *const usize);
                                    let base = module_b as usize;
                                    let inside = entry >= base && entry < base + 0x900000;
                                    trace(&format!(
                                        "chain vmt_b[{slot}] 0x{entry:x}{}",
                                        if inside { "" } else { " outside" }
                                    ));
                                }
                                // The three messages this host sends before the first block have to
                                // reach the second plugin too.  Without SetEnabled an effect answers
                                // every render with silence that is indistinguishable from an effect
                                // with nothing to say, which is what the first chain run produced:
                                // both the second stage and the whole chain read exactly zero.
                                let dispatch_b: extern "system" fn(*mut c_void, usize, usize, usize) -> usize =
                                    std::mem::transmute(*((vmt_b + 8) as *const usize));
                                for (id, value) in [
                                    (4usize, 48000usize),
                                    (3, FRAMES),
                                    (11, 1),
                                ] {
                                    let answer = dispatch_b(instance_b as *mut c_void, id, 0, value);
                                    trace(&format!(
                                        "chain second: msg {id} value {value} -> {answer}"
                                    ));
                                }
                                // Slot 7, the same slot the first plugin's Eff_Render comes from -
                                // the first attempt used slot 6 here and called straight into a
                                // different method, which faulted inside the second library rather
                                // than anywhere in the host.
                                let eff_render_b = *((vmt_b + 7 * 8) as *const usize);
                                trace(&format!("chain: second Eff_Render 0x{eff_render_b:x}"));
                                let render_b: extern "system" fn(*mut c_void, *mut f32, *mut f32, i32) =
                                    std::mem::transmute(eff_render_b);
                                let mid: &'static mut [f32] =
                                    Box::leak(vec![0.0f32; FRAMES * 2].into_boxed_slice());
                                // The switch exists to separate two explanations that look the same
                                // from outside: a fault while the second plugin is being constructed
                                // and driven, or a fault on the second render call into the first
                                // plugin.  With the switch set and no fault, the construction is
                                // clean and the render path is the suspect.
                                if std::env::var_os("PROBE_CHAIN_SKIP_RENDER").is_some() {
                                    trace("chain: render skipped on request");
                                } else {
                                trace("chain: stage one");
                                let (a_peak, a_rms) =
                                    render_once(render, instance as *mut c_void, src, mid, FRAMES);
                                trace("chain: stage one done");
                                trace("chain: stage two");
                                let (b_peak, b_rms) = render_once(
                                    render_b,
                                    instance_b as *mut c_void,
                                    mid,
                                    dst,
                                    FRAMES,
                                );
                                trace("chain: stage two done");
                                trace("chain: second alone");
                                let (solo_peak, solo_rms) = render_once(
                                    render_b,
                                    instance_b as *mut c_void,
                                    src,
                                    dst,
                                    FRAMES,
                                );
                                trace("chain: second alone done");
                                trace(&format!(
                                    "chain first stage alone: peak {a_peak:.6} rms {a_rms:.6}"
                                ));
                                trace(&format!(
                                    "chain second stage alone: peak {solo_peak:.6} rms {solo_rms:.6}"
                                ));
                                trace(&format!(
                                    "chain through both: peak {b_peak:.6} rms {b_rms:.6}"
                                ));
                                }
                                let freed_b = FreeLibrary(module_b);
                                trace(&format!("chain: released the second library -> {freed_b}"));
                            }
                        }
                    }
                }

                // The sweep below is about the control, so it gets the original tone back rather than
                // whatever the chain ended on - otherwise a reading that moved could be the input
                // having moved rather than the parameter.
                for frame in 0..FRAMES {
                    let phase = frame as f32 * 440.0 * 2.0 * std::f32::consts::PI / 48000.0;
                    let value = phase.sin() * 0.5;
                    src[frame * 2] = value;
                    src[frame * 2 + 1] = value;
                }

                // The judgement this round is after: push a parameter to each end and require
                // the output to move.  A host that merely writes silence into a buffer also
                // produces a stable reading, so stability alone is not evidence of anything.
                for index in 0..param_count.min(4) {
                    let mut readings = Vec::new();
                    // The scale of a parameter value is the plugin's own business, so the sweep
                    // covers the two candidates rather than only the automation range: FL's
                    // 0..65535 and the coarser 0..1280 that its older controls used.  RECFlags=1
                    // marks the change as a real edit instead of a host-side refresh.
                    for value in [0i32, 128, 1280, 4096, 65535] {
                        let applied = process_param(instance as *mut c_void, index as i32, value, 1);
                        let (p, r) =
                            render_once(render, instance as *mut c_void, src, dst, FRAMES);
                        trace(&format!(
                            "  param[{index}]={value:<6} applied={applied} peak {p:.6} rms {r:.6}"
                        ));
                        readings.push(r);
                    }
                    let spread = readings
                        .iter()
                        .fold(0.0f32, |a, b| a.max(*b))
                        - readings.iter().fold(f32::MAX, |a, b| a.min(*b));
                    trace(&format!(
                        "  param[{index}] spread {spread:.6} ({})",
                        if spread > 1e-3 { "moves" } else { "no move" }
                    ));
                }
            }
        }

        // The library was never released, so it was still loaded when the process began to tear down,
        // and a plugin's DllMain runs at exactly that point - after the CRT has started taking the
        // ground out from under it.  That is what the 0xC000041D at exit was.  The evidence fits it
        // and nothing else: the fault address sat inside this module rather than in the host, the
        // object pointer was still live, and every allocation the host had made was deliberately
        // leaked, so nothing of the host's had been freed at all.  Releasing the library here runs
        // that detach while the host, its method table and the wave pool are all still valid, which is
        // the only ordering a plugin can survive.
        //
        // It goes last on purpose: every plugin call in this program has already happened by the time
        // it runs, so a library whose code is gone cannot be called into afterwards.
        //
        // The escape hatch is what separates the two explanations for the old fault.  Leaving through
        // process::exit skips Rust's own static teardown but does not skip DllMain, so a run that still
        // faults with the switch set is faulting in the plugin's detach; a run that exits cleanly is
        // faulting in the host's teardown instead, which is a different and more ordinary bug.
        //
        // Measured both ways, which is what makes this a cause rather than a story: with the switch set
        // the run still dies at 0xC000041D with six faults, without it the same run exits 0 with none,
        // and the WAV comes out byte-identical either way (sha256 238dc59304ae791d...), so nothing about
        // the audio moved and the ordering is the whole of the fix.
        if std::env::var_os("PROBE_SKIP_FREE").is_some() {
            trace("leaving through process::exit without releasing the library");
            std::process::exit(0);
        }
        let freed = FreeLibrary(module);
        trace(&format!("FreeLibrary -> {freed}"));
    }
}
