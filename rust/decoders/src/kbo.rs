// .kbo options - the sixth container in the kb family, and the first with no JS original.
//
// The other five were ported from deps/decoders/kb-media.mjs and are judged by byte equality
// against it. There is nothing to port here: an options document is new, and writing a JS copy
// first would create the second implementation this tree keeps retiring. The judge for this one is
// internal - a round trip, the defaults, and the refusals - and the file says so here rather than
// letting a reader assume the usual contract.
//
// What a .kbo describes is the conditions one render happens under. The rule for what may be a
// field is narrow on purpose: a field earns its place only if changing it changes the bytes a
// render writes. Parallelism and plugin search roots fail that test - they change how long a run
// takes and what it finds, never what it produces - so they stay out, where library_detect
// reports them as deployment facts instead.
//
// The file carries values, not explanations. Every field's one-line reason lives in FIELDS below
// and is only ever read back from there, so a reason cannot fall out of date in a file that was
// written last year; read_kbo merges the two and is what answers "what conditions does this tree
// render under, and why each one is what it is".
use crate::json::Json;
use crate::parsers::kbmedia::{open, seal};

/// One render condition: the name written into the document, the value this tree falls back to,
/// and why the field exists at all.
///
/// The defaults are the numbers the renderers fall back to: 44100 Hz, 16 bits, 512 frames per
/// envelope bucket over one channel, 22050 Hz for a .kbb conversion, and 30 seconds for the PC-98
/// path. Four of the six are read rather than restated - the .kbw writer takes the rate, the bucket
/// size and the channel count, and the .kbb conversion takes its rate at both of its fallbacks - so
/// changing a number here changes what a render produces, and a document stating another value moves
/// the render instead of describing a different one.
///
/// Two of the six do not move bytes today, and each for a reason worth stating rather than hiding.
/// `bitDepth` is read by `check` and by nothing else: the writers emit one depth, so this field is
/// the name of the depth this tree can produce, and the check that refuses the others asks this table
/// which that is. It becomes a switch the moment a writer emits a second depth; until then a .kbo
/// saying 24 would describe a render that cannot happen, which is why that value is refused by name.
/// `opnaSeconds` describes a renderer that lives on the JS side, so its reader is there: library_audio
/// asks for it through the `kbo` op before it hands a duration to the borrowed OPNA emulation, and the
/// default written into the tool schema has to be the same number because a schema cannot call a
/// bridge. Those two copies are the only remaining pair that a judge has to hold together by hand.
const FIELDS: [(&str, f64, &str); 6] = [
    (
        "sampleRate",
        44100.0,
        "the rate every renderer falls back to when the caller names none; another rate moves every frame count and every header field",
    ),
    (
        "bitDepth",
        16.0,
        "the only depth the WAV and FLAC writers emit; a second depth is a change to the writers, not a line in a document",
    ),
    (
        "waveBucketFrames",
        512.0,
        "the frames one envelope bucket covers when a .kbw is written without saying - not the bucket count, which the caller always supplies",
    ),
    (
        "waveChannelCount",
        1.0,
        "the channel count written into a .kbw when the caller names none",
    ),
    (
        "kbbTargetRate",
        22050.0,
        "the rate a .kbb conversion resamples to when the caller names none; the samples it writes are that rate",
    ),
    (
        "opnaSeconds",
        30.0,
        "the only render length in this tree that is a duration rather than a note table: the PC-98 path stops here",
    ),
];

pub(crate) fn default_of(key: &str) -> Option<f64> {
    FIELDS.iter().find(|(k, _, _)| *k == key).map(|(_, d, _)| *d)
}

/// The value a renderer falls back to, for a caller that knows the field name at compile time.
///
/// Panicking on an unknown name is deliberate: the names here are constants of this crate, so a miss
/// is a mistake in the source rather than something a caller can cause. `default_of` is the shape a
/// reader needs, because it asks about names a document supplied.
pub(crate) fn default(key: &str) -> f64 {
    match default_of(key) {
        Some(v) => v,
        None => unreachable!("{key} is not a render condition in this table"),
    }
}

fn note_of(key: &str) -> &'static str {
    FIELDS
        .iter()
        .find(|(k, _, _)| *k == key)
        .map(|(_, _, n)| *n)
        .unwrap_or("")
}

/// The values this installation can actually produce, not a wish list. A bit depth of 24 is
/// refused because no writer here emits one - a document claiming it would describe a render this
/// tree cannot perform, which is the one thing an options file must never do.
fn check(key: &str, value: &Json) -> Result<f64, String> {
    let n = match value {
        Json::Num(n) if n.is_finite() => *n,
        other => {
            return Err(format!(
                "not a kohane options ({key} is not a number: {})",
                other.render()
            ))
        }
    };
    match key {
        "sampleRate" => {
            if n.fract() != 0.0 || !(8000.0..=192000.0).contains(&n) {
                return Err(format!(
                    "not a kohane options (sampleRate {n} is not a whole rate between 8000 and 192000)"
                ));
            }
        }
        "bitDepth" => {
            // The bound is read from the table rather than restated: the point of this field is that
            // one number says which depths this tree can produce, and the check that refuses the
            // others has to be the same number or the two can drift apart.
            if n != default("bitDepth") {
                return Err(format!(
                    "not a kohane options (bitDepth {n} is not {} - the WAV and FLAC writers emit no other depth)",
                    default("bitDepth")
                ));
            }
        }
        "waveBucketFrames" => {
            // No upper bound worth writing: this is how many frames one bucket covers, and the
            // piece in this repository covers 288,246 of them per bucket. A limit copied from the
            // bucket COUNT would have refused the piece's own envelope.
            if n.fract() != 0.0 || n < 1.0 {
                return Err(format!(
                    "not a kohane options (waveBucketFrames {n} is not a positive whole count)"
                ));
            }
        }
        "waveChannelCount" | "kbbTargetRate" if n.fract() != 0.0 || n < 1.0 => {
            return Err(format!(
                "not a kohane options ({key} {n} is not a positive whole number)"
            ));
        }
        "opnaSeconds" => {
            if n <= 0.0 {
                return Err(format!(
                    "not a kohane options (opnaSeconds {n} is not a positive duration)"
                ));
            }
        }
        _ => {}
    }
    Ok(n)
}

/// Refuse a document carrying a name this table does not define. The other writers drop what they
/// do not recognise, which is right for a score whose `instruments` map grows; here a dropped key
/// is a misspelled condition that silently becomes its default, and the document then says a
/// render happened under conditions nobody chose.
fn unknown_key(key: &str) -> String {
    let known: Vec<&str> = FIELDS.iter().map(|(k, _, _)| *k).collect();
    format!(
        "not a kohane options ({key} is not a render condition - this container takes {})",
        known.join(", ")
    )
}

/// A .kbo with every field present: the caller's value where it named one, the default otherwise.
pub fn write_kbo(input: &Json) -> Result<Vec<u8>, String> {
    if let Json::Obj(fields) = input {
        for (key, _) in fields {
            if default_of(key).is_none() {
                return Err(unknown_key(key));
            }
        }
    }
    let mut body: Vec<(&str, Json)> = Vec::with_capacity(FIELDS.len());
    for (key, default, _) in FIELDS {
        let value = match input.get(key) {
            Some(Json::Null) | None => default,
            Some(v) => check(key, v)?,
        };
        body.push((key, Json::num(value)));
    }
    Ok(seal("kbo", body))
}

/// Read a .kbo back. Fields the document omits take their default, exactly as write_kbo fills
/// them, so a document may state only what it wants to differ from - and read_kbo reports the
/// value, the default and the reason side by side.
pub fn read_kbo(buf: &[u8]) -> Result<Json, String> {
    let text = std::str::from_utf8(buf)
        .map_err(|_| "not a kohane options (the bytes are not the container's JSON envelope)".to_string())?;
    let doc = open("kbo", text)?;
    if let Json::Obj(fields) = &doc {
        for (key, _) in fields {
            if key != "format" && key != "version" && default_of(key).is_none() {
                return Err(unknown_key(key));
            }
        }
    }
    let mut values: Vec<Json> = Vec::with_capacity(FIELDS.len());
    for (key, default, note) in FIELDS {
        let value = match doc.get(key) {
            Some(Json::Null) | None => default,
            Some(v) => check(key, v)?,
        };
        values.push(Json::obj(vec![
            ("key", Json::str(key)),
            ("value", Json::num(value)),
            ("default", Json::num(default)),
            ("changed", Json::Bool(value != default)),
            ("note", Json::str(note)),
        ]));
    }
    Ok(Json::obj(vec![
        ("format", Json::str("kohane-options")),
        ("version", Json::int(1)),
        ("fields", Json::arr(values)),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_document_writes_every_default() {
        let bytes = write_kbo(&Json::obj(Vec::<(&str, Json)>::new())).unwrap();
        let back = read_kbo(&bytes).unwrap();
        let Json::Arr(fields) = back.get("fields").unwrap() else {
            panic!("fields is not a list");
        };
        assert_eq!(fields.len(), FIELDS.len());
        for (index, (key, default, _)) in FIELDS.iter().enumerate() {
            assert_eq!(fields[index].get("key").unwrap().render(), format!("\"{key}\""));
            assert_eq!(fields[index].get("value").unwrap().render(), Json::num(*default).render());
            assert_eq!(fields[index].get("changed").unwrap().render(), "false");
        }
    }

    #[test]
    fn a_value_survives_the_round_trip_and_reports_itself_changed() {
        let bytes = write_kbo(&Json::obj(vec![("sampleRate", Json::num(48000.0))])).unwrap();
        let back = read_kbo(&bytes).unwrap();
        let Json::Arr(fields) = back.get("fields").unwrap() else {
            panic!("fields is not a list");
        };
        let rate = &fields[0];
        assert_eq!(rate.get("key").unwrap().render(), "\"sampleRate\"");
        assert_eq!(rate.get("value").unwrap().render(), "48000");
        assert_eq!(rate.get("default").unwrap().render(), "44100");
        assert_eq!(rate.get("changed").unwrap().render(), "true");
        // The reason travels with the value rather than being copied into the file.
        assert!(rate.get("note").unwrap().render().contains("every renderer falls back"));
    }

    #[test]
    fn a_misspelled_condition_is_refused_by_name_on_both_sides() {
        let misspelled = Json::obj(vec![("sampleRatee", Json::num(48000.0))]);
        let e = write_kbo(&misspelled).unwrap_err();
        assert!(e.contains("sampleRatee is not a render condition"), "{e}");
        assert!(e.contains("sampleRate"), "{e}");
        let hand = br#"{"format":"kohane-options","version":1,"bitdept":16}"#;
        let e = read_kbo(hand).unwrap_err();
        assert!(e.contains("bitdept is not a render condition"), "{e}");
    }

    #[test]
    fn a_depth_no_writer_emits_is_refused() {
        let e = write_kbo(&Json::obj(vec![("bitDepth", Json::num(24.0))])).unwrap_err();
        assert_eq!(
            e,
            "not a kohane options (bitDepth 24 is not 16 - the WAV and FLAC writers emit no other depth)"
        );
    }

    #[test]
    fn the_shapes_that_are_not_conditions_are_refused() {
        let e = write_kbo(&Json::obj(vec![("threads", Json::num(8.0))])).unwrap_err();
        assert!(e.contains("threads is not a render condition"), "{e}");
        let e = write_kbo(&Json::obj(vec![("pluginRoots", Json::arr(vec![]))])).unwrap_err();
        assert!(e.contains("pluginRoots is not a render condition"), "{e}");
    }

    #[test]
    fn a_number_out_of_range_is_refused_with_both_bounds() {
        let e = write_kbo(&Json::obj(vec![("sampleRate", Json::num(4000.0))])).unwrap_err();
        assert!(e.contains("between 8000 and 192000"), "{e}");
        let e = write_kbo(&Json::obj(vec![("opnaSeconds", Json::num(0.0))])).unwrap_err();
        assert!(e.contains("not a positive duration"), "{e}");
    }

    #[test]
    fn a_document_that_is_not_this_container_says_so() {
        let e = read_kbo(br#"{"format":"kohane-score","version":1}"#).unwrap_err();
        assert_eq!(e, "not a kohane options (missing the kohane-options marker)");
        let e = read_kbo(br#"{"format":"kohane-options","version":2}"#).unwrap_err();
        assert_eq!(e, "not a kohane options (unknown version 2)");
    }

    #[test]
    fn a_partial_document_fills_the_rest_from_this_tree() {
        let hand = br#"{"format":"kohane-options","version":1,"waveBucketFrames":256}"#;
        let back = read_kbo(hand).unwrap();
        let Json::Arr(fields) = back.get("fields").unwrap() else {
            panic!("fields is not a list");
        };
        assert_eq!(fields[2].get("key").unwrap().render(), "\"waveBucketFrames\"");
        assert_eq!(fields[2].get("value").unwrap().render(), "256");
        assert_eq!(fields[0].get("value").unwrap().render(), "44100");
        assert_eq!(fields[5].get("value").unwrap().render(), "30");
    }
}
