// op=sweep: walk a directory for PCM audio and measure every file's wave envelope.
//
// This is what peaks becomes when there is more than one file: the same envelope, the same
// rounding, spread over the machine's cores. Two things are deliberately NOT copied from the JS
// side. The extension test is `\.(wav|aif|aiff)$` rather than `.(wav|aif|aiff)$` - the JS pattern
// leaves its dot unescaped, so a file called `take1Xwav` counts as audio there, which is a bug and
// not a behaviour worth reproducing. And the rows are returned in the order the walk found them,
// which is the same order the JS side reports, but no judge compares two runtimes' directory order:
// the cross-check sorts by path, because how `read_dir` and `readdirSync` interleave is the
// filesystem's business, not this function's.
//
// The scheduling fields (threads, mode, ms, inlineMs, speedup) describe how THIS engine produced
// the answer. They are stated as such, exactly like the mix dispatch's: the rows are the answer,
// the schedule is a receipt.
use std::path::Path;
use std::time::Instant;

use crate::peaks;

/// The extensions this walker accepts, compared lowercased.
const AUDIO_EXTS: [&str; 3] = ["wav", "aif", "aiff"];

pub struct SweepRow {
    pub path: String,
    pub ok: bool,
    pub channels: Option<u32>,
    pub sample_rate: Option<u32>,
    pub bits: Option<u32>,
    pub frames: Option<u64>,
    pub buckets: usize,
    pub note: Option<String>,
}

pub struct SweepReport {
    pub files: usize,
    pub threads: usize,
    pub mode: &'static str,
    pub ms: u128,
    pub rows: Vec<SweepRow>,
}

/// True when the name ends in a dot followed by one of the accepted extensions.
pub fn has_audio_extension(name: &str) -> bool {
    match name.rfind('.') {
        Some(at) => AUDIO_EXTS.contains(&name[at + 1..].to_ascii_lowercase().as_str()),
        None => false,
    }
}

/// Depth-first, stopping once `max_files` names are collected.
///
/// Symlinks are not followed - `DirEntry::file_type` reports the link itself rather than its
/// target, which is the same thing the JS walker's `Dirent.isDirectory()` does. A directory link
/// pointing back up the tree must not turn into an endless walk.
pub fn walk(dir: &str, max_files: usize) -> Vec<String> {
    let mut found = Vec::new();
    walk_into(Path::new(dir), max_files, &mut found);
    found
}

fn walk_into(dir: &Path, max_files: usize, found: &mut Vec<String>) {
    if found.len() >= max_files {
        return;
    }
    let entries = match read_entries(dir) {
        Some(entries) => entries,
        None => return,
    };
    for entry in entries.flatten() {
        if found.len() >= max_files {
            return;
        }
        let path = entry.path();
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(_) => continue,
        };
        if kind.is_dir() {
            walk_into(&path, max_files, found);
        } else if kind.is_file() && has_audio_extension(&entry.file_name().to_string_lossy()) {
            found.push(path.to_string_lossy().to_string());
        }
    }
}

/// The entries of one directory, or None when it cannot be listed.
///
/// Walking a directory is a host's job: a wasm build has no `read_dir` to reach, so it lists
/// nothing rather than reporting every directory as empty.
#[cfg(not(target_arch = "wasm32"))]
fn read_entries(dir: &Path) -> Option<std::fs::ReadDir> {
    std::fs::read_dir(dir).ok()
}

#[cfg(target_arch = "wasm32")]
fn read_entries(_dir: &Path) -> Option<std::fs::ReadDir> {
    None
}

/// One file's row. A file this reader cannot decode is a row with a reason, not an error: the
/// sweep's job is to report on a directory, and one unreadable file must not lose the other ninety.
fn measure(path: &str, buckets: usize) -> SweepRow {
    match peaks::read_audio_peaks(path, buckets) {
        Ok(r) => SweepRow {
            path: path.to_string(),
            ok: true,
            channels: Some(r.channel_count),
            sample_rate: Some(r.sample_rate),
            bits: Some(r.bits),
            frames: Some(r.frames),
            buckets: r.peaks.len(),
            note: None,
        },
        Err(note) => SweepRow {
            path: path.to_string(),
            ok: false,
            channels: None,
            sample_rate: None,
            bits: None,
            frames: None,
            buckets: 0,
            note: Some(note),
        },
    }
}

/// Measure every file, in order, across `threads` lanes split by contiguous blocks so the rows
/// come back in the caller's order without a merge step.
pub fn sweep(files: &[String], buckets: usize, threads: usize) -> SweepReport {
    let started = Instant::now();
    if files.is_empty() {
        return SweepReport { files: 0, threads: 1, mode: "inline", ms: started.elapsed().as_millis(), rows: Vec::new() };
    }
    let lanes = threads.clamp(1, 64).min(files.len());
    if lanes <= 1 {
        let rows = files.iter().map(|f| measure(f, buckets)).collect();
        return SweepReport { files: files.len(), threads: 1, mode: "inline", ms: started.elapsed().as_millis(), rows };
    }

    let chunk = files.len().div_ceil(lanes);
    let mut parts: Vec<Vec<SweepRow>> = Vec::with_capacity(lanes);
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..lanes)
            .map(|lane| {
                // Both ends clamped: `chunk * lanes` is at least `len` and usually larger, so an
                // uneven split makes the last lanes start past the end. This was a live panic
                // waiting for a file count that did not divide evenly - the kbi batch copied the
                // same shape and found it first, on 29 files across 12 lanes.
                let from = (lane * chunk).min(files.len());
                let to = ((lane + 1) * chunk).min(files.len());
                let slice = &files[from..to];
                scope.spawn(move || slice.iter().map(|f| measure(f, buckets)).collect::<Vec<_>>())
            })
            .collect();
        for handle in handles {
            // A lane that panicked contributes nothing rather than losing the whole sweep; the
            // caller sees a shorter row list and `files` still says what was walked.
            parts.push(handle.join().unwrap_or_default());
        }
    });

    let rows: Vec<SweepRow> = parts.into_iter().flatten().collect();
    SweepReport { files: files.len(), threads: lanes, mode: "threads", ms: started.elapsed().as_millis(), rows }
}

/// The cores this engine will use by default, matching the JS side's two clamps: `KOHANE_THREADS`
/// wins when it is a whole number, and the machine's own count is capped at 32 (64 at the top end).
pub fn available_cores() -> usize {
    if let Ok(raw) = std::env::var("KOHANE_THREADS") {
        if let Ok(n) = raw.trim().parse::<i64>() {
            if n >= 0 {
                return (n.max(1) as usize).min(64);
            }
        }
    }
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).clamp(1, 32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_extension_test_ignores_a_dot_that_is_not_a_separator() {
        assert!(has_audio_extension("take.wav"));
        assert!(has_audio_extension("take.WAV"));
        assert!(has_audio_extension("take.aiff"));
        assert!(has_audio_extension("take.Aif"));
        // The JS pattern `.(wav|aif|aiff)$` accepts this one because its dot is unescaped; this
        // side refuses it on purpose.
        assert!(!has_audio_extension("takeXwav"));
        assert!(!has_audio_extension("take.wav.bak"));
        assert!(!has_audio_extension("wav"));
        assert!(!has_audio_extension("take.mp3"));
    }

    #[test]
    fn a_directory_that_is_not_there_yields_no_files_rather_than_an_error() {
        assert!(walk("D:\\no\\such\\directory\\for\\a\\sweep", 10).is_empty());
    }

    #[test]
    fn an_empty_list_sweeps_to_an_empty_report() {
        let report = sweep(&[], 512, 4);
        assert_eq!(report.files, 0);
        assert_eq!(report.threads, 1);
        assert_eq!(report.mode, "inline");
        assert!(report.rows.is_empty());
    }

    #[test]
    fn lanes_never_exceed_the_file_count() {
        // One file cannot keep four threads busy, and claiming otherwise would be a receipt that
        // describes a schedule that did not happen.
        let files = vec!["D:\\no\\such\\file.wav".to_string()];
        let report = sweep(&files, 64, 4);
        assert_eq!(report.threads, 1);
        assert_eq!(report.mode, "inline");
        assert_eq!(report.rows.len(), 1);
        assert!(!report.rows[0].ok);
        assert!(report.rows[0].note.is_some());
    }

    #[test]
    fn an_uneven_split_still_measures_every_file() {
        // 25 files across 12 lanes is a chunk of 3, so the last lanes begin past the end. The
        // block index used to be unclamped here; the kbi batch copied the same shape and found it
        // first, on a 29-file corpus across this machine's 12 lanes, as a panic that took the
        // whole batch down. Both ends are clamped now.
        let files: Vec<String> = (0..25).map(|i| format!("D:\\no\\such\\f{i:02}.wav")).collect();
        let report = sweep(&files, 512, 12);
        assert_eq!(report.rows.len(), 25, "every file is measured once, however the lanes fall");
        assert_eq!(report.threads, 12);
        assert!(report.rows.iter().all(|r| !r.ok), "none of those paths exist");
    }
}
