//! A two-tier waveform library for the FL host.
//!
//! FL's synthesis plugins publish far more than the handful of classic shapes a naive host
//! supplies, and the Shape control indexes into whatever the host offers, so the size of the
//! library is the host's half of the bargain.  This module builds it in two tiers.
//!
//! Tier one is 48 base waveforms: nine families whose variant counts differ because an axis stops
//! being audible where it stops changing - a square's high fraction below about 0.18 is the same
//! thin click every time, while a saw's turning point stays useful out to 0.97.
//!
//! Tier two is 325 derived waveforms, made from those bases with eight modulation operators:
//! 48 times 8 is 384 candidates and the first 325 are kept, filled in rounds so that every base gets
//! several derivations rather than the budget running out inside the first family.
//!
//! Every table is exactly `LEN` floats, because `fp_def.h` fixes the published wavetable at
//! `1 << 14`.  Each is centred (its mean removed) and scaled so its peak is exactly 1, which
//! is what makes the crest factor of a table a property of its shape alone and not of how
//! loud it happens to be.
//!
//! This is the host side of the same catalogue the KID library describes in
//! `kohane-index-desuno/deps/decoders/wavetable.mjs`. The families, their axis values and the
//! operators are the same list in both places on purpose: that module is what KID can search and
//! describe, and this one is what a plugin can be fed. A family added on one side has to be added on
//! the other, and `tools/selfcheck.mjs` asserts the two counts agree.

pub const LEN: usize = 1 << 14;
pub const TIER1: usize = 48;
pub const TIER2: usize = 325;
const TAU: f32 = std::f32::consts::TAU;
const PI: f32 = std::f32::consts::PI;

/// One waveform plus the coordinates that produced it, so a library can be described rather
/// than only dumped.
pub struct Wave {
    pub tier: u8,
    pub family: u8,
    pub variant: u8,
    pub samples: Vec<f32>,
}

impl Wave {
    /// peak / rms.  A square answers 1, a sine root two, a saw or triangle root three.
    pub fn crest(&self) -> f64 {
        let mut peak = 0.0f32;
        let mut energy = 0.0f64;
        for value in &self.samples {
            peak = peak.max(value.abs());
            energy += (*value as f64) * (*value as f64);
        }
        let rms = (energy / self.samples.len() as f64).sqrt();
        if rms > 0.0 {
            peak as f64 / rms
        } else {
            0.0
        }
    }

    /// The mean is zero for every symmetric shape and non-zero for the asymmetric ones, which
    /// is the second axis needed because a quarter-width pulse and a square share a crest.
    pub fn mean(&self) -> f64 {
        let sum: f64 = self.samples.iter().map(|v| *v as f64).sum();
        sum / self.samples.len() as f64
    }

    /// Rising zero crossings over the whole table: one per cycle for any periodic shape, so it
    /// separates a single-cycle table from one that repeats inside its length.
    pub fn crossings(&self) -> usize {
        let mut count = 0usize;
        let mut previous = 0.0f32;
        for value in &self.samples {
            if previous <= 0.0 && *value > 0.0 {
                count += 1;
            }
            previous = *value;
        }
        count
    }

    /// Amplitude of one harmonic, by a single-bin DFT over one cycle. Four of these separate shapes
    /// that crest, mean and crossings cannot: a saw and a triangle share a crest and both average
    /// near zero, and their harmonic weights are what tells them apart.
    pub fn harmonic(&self, order: usize) -> f64 {
        let n = self.samples.len() as f64;
        let mut re = 0.0f64;
        let mut im = 0.0f64;
        for (i, value) in self.samples.iter().enumerate() {
            let angle = std::f64::consts::TAU * order as f64 * i as f64 / n;
            re += (*value as f64) * angle.cos();
            im -= (*value as f64) * angle.sin();
        }
        2.0 * (re * re + im * im).sqrt() / n
    }
}

/// Nine families, each with the axis its variants walk along. The variant counts differ on purpose.
const FAMILIES: [(&str, &[f32]); 9] = [
    ("saw", &[0.5, 0.62, 0.72, 0.82, 0.91, 0.97]),
    ("square", &[0.5, 0.42, 0.34, 0.26, 0.18]),
    ("triangle", &[0.5, 0.4, 0.3, 0.22, 0.14]),
    ("sine", &[0.0, 0.12, 0.24, 0.36, 0.48, 0.6]),
    ("pulse", &[0.36, 0.25, 0.17, 0.11, 0.06]),
    ("organ", &[0.0, 1.0, 2.0, 3.0, 4.0]),
    ("formant", &[2.0, 3.0, 5.0, 7.0, 9.0]),
    ("metallic", &[0.15, 0.35, 0.55, 0.75, 0.95]),
    ("hollow", &[0.2, 0.5, 0.9, 1.3, 1.7, 2.1]),
];

/// The five drawbar settings the organ family walks. Partials 1, 2, 3, 4, 6 and 8, in that order.
const DRAWBARS: [[f32; 6]; 5] = [
    [1.0, 1.0, 0.7, 0.5, 0.35, 0.2],
    [1.0, 0.6, 0.5, 0.3, 0.2, 0.1],
    [0.6, 1.0, 0.4, 0.6, 0.3, 0.5],
    [1.0, 0.4, 0.9, 0.2, 0.6, 0.15],
    [0.8, 0.7, 0.9, 1.0, 0.4, 0.6],
];

/// A saw whose rising segment takes `width` of the cycle.
fn skewed_saw(t: f32, width: f32) -> f32 {
    let width = width.clamp(0.01, 0.99);
    if t < width {
        t / width * 2.0 - 1.0
    } else {
        1.0 - (t - width) / (1.0 - width) * 2.0
    }
}

/// A triangle whose apex sits at `width`.
fn skewed_triangle(t: f32, width: f32) -> f32 {
    skewed_saw(t, width)
}

/// A rectangle that is high for the first `duty` of the cycle.
fn rectangle(t: f32, duty: f32) -> f32 {
    if t < duty {
        1.0
    } else {
        -1.0
    }
}

/// The odd harmonics 1, 3, 5, ... at 1/k^slope, which is what makes a hollow chime rather than a saw.
fn odd_series(phase: f32, slope: f32) -> f32 {
    let mut acc = 0.0f32;
    let mut order = 1;
    while order <= 31 {
        acc += (phase * order as f32).sin() / (order as f32).powf(slope);
        order += 2;
    }
    acc
}

/// Four partials whose spacing is not integer: 1, 1+2.5s, 1+6s, 1+10s. The first is always there.
fn metallic_series(phase: f32, spread: f32) -> f32 {
    let partials = [1.0f32, 1.0 + spread * 2.5, 1.0 + spread * 6.0, 1.0 + spread * 10.0];
    let mut acc = 0.0f32;
    for (i, partial) in partials.iter().enumerate() {
        acc += (phase * partial).sin() / (i as f32 + 1.0);
    }
    acc
}

/// A gaussian band of harmonics around `centre`, so the ear reads a vowel colour rather than a pitch.
fn formant_series(phase: f32, centre: f32) -> f32 {
    let top = (centre * 4.0).round().max(4.0) as usize;
    let mut acc = 0.0f32;
    for order in 1..=top {
        let d = (order as f32 - centre) / (centre * 0.35);
        acc += (-d * d).exp() / (order as f32).sqrt() * (phase * order as f32).sin();
    }
    acc
}

/// The drawbar partials only, which is what makes an organ sound like stops rather than a saw.
fn drawbar_series(phase: f32, setting: usize) -> f32 {
    const PARTIALS: [f32; 6] = [1.0, 2.0, 3.0, 4.0, 6.0, 8.0];
    let weights = DRAWBARS[setting.min(DRAWBARS.len() - 1)];
    let mut acc = 0.0f32;
    for (i, partial) in PARTIALS.iter().enumerate() {
        let weight = if *partial == 1.0 { weights[i] } else { weights[i] / partial.sqrt() };
        acc += weight * (phase * partial).sin();
    }
    acc
}

fn base(family: usize, variant: usize) -> Vec<f32> {
    let value = FAMILIES[family].1[variant];
    let mut out = Vec::with_capacity(LEN);
    for index in 0..LEN {
        let t = index as f32 / LEN as f32;
        let phase = t * TAU;
        let sample = match family {
            // A saw whose turning point walks from symmetric to nearly vertical.
            0 => skewed_saw(t, value),
            // A rectangle whose high fraction narrows.
            1 => rectangle(t, value),
            // A triangle whose apex moves off centre.
            2 => skewed_triangle(t, value),
            // The second harmonic enters at `value` while the fundamental leaves at the same rate,
            // so the axis runs from a pure sine to a shape whose octave is as loud as its root.
            3 => phase.sin() * (1.0 - value) + (phase * 2.0).sin() * value,
            // Narrow pulses, well below where the square family goes.
            4 => rectangle(t, value),
            // The drawbar settings, indexed rather than interpolated.
            5 => drawbar_series(phase, variant),
            // A gaussian band of harmonics around a moving centre.
            6 => formant_series(phase, value),
            // Non-integer partials spreading apart.
            7 => metallic_series(phase, value),
            // Odd harmonics falling as 1/k^(0.8 + tilt).
            _ => odd_series(phase, 0.8 + value),
        };
        out.push(sample);
    }
    normalise(out)
}

/// The eight operators, in the order the JS side lists them. None of them is a phase rotation or a
/// sign flip: those leave crest, mean, crossings and harmonics untouched, so a library carrying them
/// collapses to a fraction of its stated size.
fn derive(source: &[f32], op: u8) -> Vec<f32> {
    let len = source.len();
    let mut out = Vec::with_capacity(len);
    let gap = (len as f32 * 0.25) as usize;
    let shift = (len as f32 * 0.125) as usize;
    if op == 5 {
        // One-pole slew: two passes so the seam at phase zero is filtered by a settled state and the
        // cycle closes. This is the operator that moves a full-scale square, which amplitude-domain
        // shaping cannot do.
        let alpha = 0.35f32;
        let mut y = source[0];
        let mut pass_one = vec![0.0f32; len];
        for index in 0..len {
            y += alpha * (source[index] - y);
            pass_one[index] = y;
        }
        for index in 0..len {
            y += alpha * (pass_one[index] - y);
            out.push(y);
        }
        return normalise(out);
    }
    for index in 0..len {
        let x = source[index];
        let value = match op {
            0 => (x * 1.8).tanh(),
            1 => (x * PI * 2.4).sin(),
            2 => {
                if x > 0.0 {
                    x
                } else {
                    0.0
                }
            }
            3 => x - source[(index + gap) % len],
            4 => (x + source[(index + shift) % len]) * 0.5,
            6 => (x * 8.0).round() / 8.0,
            _ => x.abs() * 2.0 - 1.0,
        };
        out.push(value);
    }
    normalise(out)
}

/// Remove the mean and scale the peak to exactly 1.  Without this a crest factor would depend
/// on how the generator happened to be tuned rather than on the shape.
///
/// The mean is accumulated in f64 rather than f32: 16384 f32 additions carry an error large enough
/// to leave a residual offset that shows up as a mean of about 1e-4 of full scale, which is exactly
/// the bias this function exists to remove.
fn normalise(samples: Vec<f32>) -> Vec<f32> {
    let mean = (samples.iter().map(|v| *v as f64).sum::<f64>() / samples.len() as f64) as f32;
    let mut peak = 0.0f32;
    let mut centred = Vec::with_capacity(samples.len());
    for value in samples {
        let centred_value = value - mean;
        peak = peak.max(centred_value.abs());
        centred.push(centred_value);
    }
    if peak > 0.0 {
        for value in centred.iter_mut() {
            *value /= peak;
        }
    }
    centred
}

/// Build the whole library: 48 base waveforms followed by 325 derived ones.
///
/// The derived tier is filled in rounds rather than base by base, so a budget that runs out takes
/// one operator away from every base instead of every operator away from the last families.
pub fn build() -> Vec<Wave> {
    let mut library: Vec<Wave> = Vec::with_capacity(TIER1 + TIER2);
    // Each base keeps the family and variant that produced it, so the derived tier can carry the
    // coordinates rather than re-deriving them from an index.
    let mut bases: Vec<(u8, Vec<f32>)> = Vec::with_capacity(TIER1);
    for (family, entry) in FAMILIES.iter().enumerate() {
        for variant in 0..entry.1.len() {
            let samples = base(family, variant);
            library.push(Wave {
                tier: 1,
                family: family as u8,
                variant: variant as u8,
                samples: samples.clone(),
            });
            bases.push((family as u8, samples));
        }
    }
    let mut round = 0u8;
    'outer: while round < 8 {
        for (family, source) in bases.iter() {
            if library.len() >= TIER1 + TIER2 {
                break 'outer;
            }
            library.push(Wave {
                tier: 2,
                family: *family,
                variant: round,
                samples: derive(source, round),
            });
        }
        round += 1;
    }
    library
}

/// How many distinct shapes the library holds, keyed on everything that distinguishes a waveform:
/// crest, mean, crossings and the first four harmonic amplitudes. That is the honest measure of a
/// library's size - several hundred tables that all measure the same are one table repeated.
pub fn distinct_shapes(library: &[Wave]) -> usize {
    let mut seen = std::collections::BTreeSet::new();
    for wave in library {
        let crest = (wave.crest() * 10000.0).round() as i64;
        let mean = (wave.mean() * 10000.0).round() as i64;
        let cross = wave.crossings() as i64;
        let harmonics: Vec<i64> = (1..=4)
            .map(|order| (wave.harmonic(order) * 10000.0).round() as i64)
            .collect();
        seen.insert((crest, mean, cross, harmonics));
    }
    seen.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_library_holds_its_two_tiers() {
        let library = build();
        assert_eq!(library.len(), TIER1 + TIER2);
        assert_eq!(library.iter().filter(|w| w.tier == 1).count(), TIER1);
        assert_eq!(library.iter().filter(|w| w.tier == 2).count(), TIER2);
    }

    #[test]
    fn every_family_is_represented_in_the_derived_tier() {
        let library = build();
        for (index, entry) in FAMILIES.iter().enumerate() {
            let derived = library
                .iter()
                .filter(|w| w.tier == 2 && w.family == index as u8)
                .count();
            // The derived tier is filled in rounds, so the last round is the only partial one and
            // every base still gets at least six operators before the budget runs out.
            assert!(derived >= 6, "family {} has only {} derivations", entry.0, derived);
        }
    }

    #[test]
    fn every_table_is_a_centred_unit_peak() {
        for wave in build() {
            assert_eq!(wave.samples.len(), LEN);
            let peak = wave.samples.iter().fold(0.0f32, |m, v| m.max(v.abs()));
            assert!((peak - 1.0).abs() < 1e-6, "peak {} is not 1", peak);
            assert!(wave.mean().abs() < 1e-6, "mean {} is not 0", wave.mean());
        }
    }

    #[test]
    fn most_of_the_library_is_a_distinct_shape() {
        let library = build();
        let distinct = distinct_shapes(&library);
        // A full-scale square pushed through a soft clip normalises straight back to a square, so
        // some collapse is arithmetic rather than a bug; the bar is a ratio, not an equality.
        assert!(
            distinct * 100 >= library.len() * 80,
            "{} distinct of {}",
            distinct,
            library.len()
        );
    }

    #[test]
    fn a_sine_base_is_the_plain_sine_and_its_crest_is_root_two() {
        let library = build();
        // Family 3 (sine) variant 0 is a pure sine, so its crest is sqrt(2) and it has one cycle.
        let plain = library
            .iter()
            .find(|w| w.tier == 1 && w.family == 3 && w.variant == 0)
            .expect("the sine family starts with a pure sine");
        assert!((plain.crest() - std::f64::consts::SQRT_2).abs() < 1e-3, "crest {}", plain.crest());
        assert_eq!(plain.crossings(), 1);
    }
}
