// Unity asset files, read natively.
//
// Ported from deps/decoders/unity-asset.mjs. A Unity project keeps its scenes, prefabs and assets as
// YAML: a stream of documents, each headed by `--- !u!<classId> &<fileId>`, that reference each other
// by GUID. What an index wants is how many objects a file holds, of which classes, what names they
// carry, and which GUIDs it depends on - without launching the editor.
//
// This is the one reader of the four that is not a binary parser, and the port shows it: the JS side
// uses five regular expressions, and this crate carries no regex dependency, so each pattern is
// written out as the parse it actually is. That is not a loss here - every one of those patterns
// anchors at the start of a line and reads one field, which is a prefix strip rather than a match.
//
// Two rules carried over, both about not inventing data. A quote is stripped from each end at most
// once, which is what the JS replace does, so a value wrapped in two quotes keeps one. And a GUID is
// thirty-two lowercase hex digits; an uppercase one is a different string and is not collected.
use crate::json::Json;

const DEFAULT_LIMIT: usize = 200_000;
const MAX_NAMES: usize = 40;

/// Unity's class ids, the handful an index actually reports by name.
fn class_name(id: u32) -> Option<&'static str> {
    Some(match id {
        1 => "GameObject",
        4 => "Transform",
        20 => "Camera",
        21 => "Material",
        23 => "MeshRenderer",
        33 => "MeshFilter",
        43 => "Mesh",
        48 => "Shader",
        54 => "Rigidbody",
        65 => "BoxCollider",
        74 => "AnimationClip",
        82 => "AudioSource",
        95 => "Animator",
        104 => "RenderSettings",
        108 => "Light",
        111 => "Animation",
        114 => "MonoBehaviour",
        115 => "MonoScript",
        128 => "Font",
        137 => "SkinnedMeshRenderer",
        143 => "CharacterController",
        157 => "LightmapSettings",
        196 => "NavMeshSettings",
        212 => "SpriteRenderer",
        213 => "Sprite",
        222 => "CanvasRenderer",
        223 => "Canvas",
        224 => "RectTransform",
        225 => "CanvasGroup",
        1001 => "PrefabInstance",
        1002 => "PrefabAsset",
        1003 => "PrefabAsset",
        1004 => "PrefabInstance",
        _ => return None,
    })
}

fn is_hex32_lower(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// `--- !u!<classId> &<fileId>`: the class id decimal, an ampersand, the file id decimal. The JS
/// pattern does not anchor at the end, so anything after the file id is ignored.
fn parse_doc_head(line: &str) -> Option<(u32, String)> {
    let rest = line.strip_prefix("--- !u!")?;
    let class_len = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
    if class_len == 0 {
        return None;
    }
    let class_id: u32 = rest[..class_len].parse().ok()?;
    let after = rest[class_len..].strip_prefix(" &")?;
    let file_len = after.bytes().take_while(|b| b.is_ascii_digit()).count();
    if file_len == 0 {
        return None;
    }
    Some((class_id, after[..file_len].to_string()))
}

/// `guid: <32 lowercase hex>` filling the whole trimmed line - a .meta file's own id.
fn parse_meta_guid(line: &str) -> Option<String> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix("guid:")?;
    let value = rest.trim();
    if is_hex32_lower(value) {
        Some(value.to_string())
    } else {
        None
    }
}

/// Every `guid: <32 hex>` anywhere in the line, which is how a serialised reference is written.
fn find_guids(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(pos) = line[from..].find("guid:") {
        let after_colon = from + pos + 5;
        let mut j = after_colon;
        let bytes = line.as_bytes();
        while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
            j += 1;
        }
        match line.get(j..j + 32) {
            Some(candidate) if is_hex32_lower(candidate) => {
                out.push(candidate.to_string());
                from = j + 32;
            }
            _ => from = after_colon,
        }
    }
    out
}

/// `^  \w+:\s*$` on a line that also mentions Importer - the indented form.
fn matches_importer_indented(line: &str) -> bool {
    if !line.contains("Importer:") {
        return false;
    }
    let Some(rest) = line.strip_prefix("  ") else {
        return false;
    };
    let word_len = rest.bytes().take_while(|b| is_word_byte(*b)).count();
    if word_len == 0 {
        return false;
    }
    let after = &rest[word_len..];
    after.starts_with(':') && after[1..].trim().is_empty()
}

/// `^\w+Importer:` on the trimmed line - the unindented form. The JS pattern's `\w+` is greedy and
/// backtracks, so what it really says is: some word characters, then the literal `Importer:`. Taking
/// the longest word prefix and looking at what follows does not work here - it consumes the whole of
/// "TextureImporter" and then finds only the colon, which is how this function first returned false
/// for every real importer line.
fn matches_importer_leading(line: &str) -> bool {
    let trimmed = line.trim();
    match trimmed.find("Importer:") {
        Some(at) => at >= 1 && trimmed[..at].bytes().all(is_word_byte),
        None => false,
    }
}

fn importer_value(line: &str) -> String {
    let trimmed = line.trim();
    trimmed.strip_suffix(':').unwrap_or(trimmed).to_string()
}

/// `^\s+m_Name:\s*(.+)$`: leading whitespace (at least one), then the key, then a value that must be
/// non-empty after trimming. The JS side strips one quote from each end, not all of them.
fn parse_name(line: &str) -> Option<String> {
    let trimmed_start = line.trim_start();
    if trimmed_start.len() == line.len() {
        return None; // the pattern requires at least one leading whitespace character
    }
    let rest = trimmed_start.strip_prefix("m_Name:")?;
    let value = rest.trim();
    if value.is_empty() {
        return None;
    }
    let mut v = value;
    if v.starts_with('"') || v.starts_with('\'') {
        v = &v[1..];
    }
    if v.ends_with('"') || v.ends_with('\'') {
        v = &v[..v.len() - 1];
    }
    if v.is_empty() {
        None
    } else {
        Some(v.to_string())
    }
}

pub fn read_unity_asset(buf: &[u8], limit: Option<usize>) -> Result<Json, String> {
    let limit = limit.unwrap_or(DEFAULT_LIMIT);
    // Unity writes a UTF-8 BOM on Windows; stripping it is the difference between reading the first
    // document and dropping it.
    let text = String::from_utf8_lossy(buf);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);

    let mut documents = 0u32;
    let mut classes: Vec<(String, i64)> = Vec::new();
    let mut class_names: Vec<(String, String)> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    let mut script_guids: Vec<String> = Vec::new();
    let mut guid_order: Vec<String> = Vec::new();
    let mut has_prefab_instance = false;
    let mut meta_guid: Option<String> = None;
    let mut importer: Option<String> = None;
    let mut current: Option<u32> = None;

    for (index, line) in text.split('\n').enumerate() {
        if index >= limit {
            break;
        }
        // split('\n') leaves the carriage on a CRLF line; the JS side splits on /\r?\n/, so it does
        // not. Trimming the one trailing \r is what makes a CRLF file and an LF file read alike.
        let line = line.strip_suffix('\r').unwrap_or(line);

        if let Some((class_id, _file_id)) = parse_doc_head(line) {
            documents += 1;
            current = Some(class_id);
            let key = class_id.to_string();
            match classes.iter_mut().find(|(k, _)| *k == key) {
                Some(entry) => entry.1 += 1,
                None => classes.push((key.clone(), 1)),
            }
            let name = class_name(class_id)
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Class{}", key));
            if !class_names.iter().any(|(k, _)| *k == key) {
                class_names.push((key, name));
            }
            if class_id == 1001 || class_id == 1004 {
                has_prefab_instance = true;
            }
            continue;
        }

        if let Some(g) = parse_meta_guid(line) {
            meta_guid = Some(g);
        }
        if matches_importer_indented(line) || matches_importer_leading(line) {
            importer = Some(importer_value(line));
        }
        if names.len() < MAX_NAMES {
            if let Some(n) = parse_name(line) {
                names.push(n);
            }
        }
        for g in find_guids(line) {
            if !guid_order.iter().any(|seen| *seen == g) {
                guid_order.push(g);
            }
        }
        if current.is_some() && line.contains("m_Script:") {
            if let Some(g) = find_guids(line).into_iter().next() {
                if !script_guids.iter().any(|seen| *seen == g) {
                    script_guids.push(g);
                }
            }
        }
    }

    // A .meta's own guid goes first when present, and the order of the rest is the order the walk met
    // them, which is what makes the two lists comparable rather than merely equal as sets.
    let mut guids: Vec<String> = Vec::new();
    if let Some(meta) = &meta_guid {
        guids.push(meta.clone());
    }
    for g in guid_order {
        if !guids.iter().any(|seen| *seen == g) {
            guids.push(g);
        }
    }

    let class_json: Vec<(&str, Json)> = classes
        .iter()
        .map(|(k, v)| (k.as_str(), Json::int(*v)))
        .collect();
    let class_name_json: Vec<(&str, Json)> = class_names
        .iter()
        .map(|(k, v)| (k.as_str(), Json::str(v.clone())))
        .collect();

    Ok(Json::obj(vec![
        ("kind", Json::str("unity-asset")),
        ("documents", Json::int(documents as i64)),
        ("classes", Json::obj(class_json)),
        ("classNames", Json::obj(class_name_json)),
        ("guids", Json::arr(guids.iter().map(|g| Json::str(g.clone())).collect())),
        ("guidCount", Json::int(guids.len() as i64)),
        ("names", Json::arr(names.into_iter().map(Json::str).collect())),
        ("scriptGuids", Json::arr(script_guids.into_iter().map(Json::str).collect())),
        ("hasPrefabInstance", Json::Bool(has_prefab_instance)),
        (
            "metaGuid",
            match meta_guid {
                Some(g) => Json::str(g),
                None => Json::Null,
            },
        ),
        (
            "importer",
            match importer {
                Some(i) => Json::str(i),
                None => Json::Null,
            },
        ),
        (
            "pending",
            Json::str("components are counted, not interpreted: no serialised object is reconstructed"),
        ),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GUID_A: &str = "0123456789abcdef0123456789abcdef";
    const GUID_B: &str = "fedcba9876543210fedcba9876543210";

    fn scene() -> String {
        format!(
            "%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n\
             --- !u!1 &100\n\
             GameObject:\n  m_ObjectHideFlags: 0\n  m_Name: Main Camera\n\
             --- !u!4 &101\n\
             Transform:\n  m_Name: \"Quoted Name\"\n\
             --- !u!114 &102\n\
             MonoBehaviour:\n  m_Script: {{fileID: 11500000, guid: {}, type: 3}}\n\
             --- !u!1004 &103\n\
             PrefabInstance:\n  m_Name: Instance\n",
            GUID_A
        )
    }

    #[test]
    fn a_scene_answers_with_its_documents_classes_and_names() {
        let out = read_unity_asset(scene().as_bytes(), None).expect("a scene is text");
        let json = out.render();
        assert!(json.contains("\"documents\":4"), "documents: {json}");
        assert!(json.contains("\"classNames\":{\"1\":\"GameObject\""), "class names: {json}");
        assert!(json.contains("\"4\":\"Transform\""), "transform: {json}");
        assert!(json.contains("\"114\":\"MonoBehaviour\""), "monobehaviour: {json}");
        assert!(json.contains("\"1004\":\"PrefabInstance\""), "prefab instance: {json}");
        assert!(json.contains("\"hasPrefabInstance\":true"), "prefab flag: {json}");
        assert!(json.contains("\"Main Camera\""), "name: {json}");
        assert!(json.contains("\"Quoted Name\""), "quotes stripped: {json}");
        assert!(json.contains("\"guidCount\":1"), "guid count: {json}");
    }

    #[test]
    fn a_meta_file_answers_with_its_guid_and_importer() {
        let meta = format!(
            "fileFormatVersion: 2\nguid: {}\nTextureImporter:\n  externalObjects: {{}}\n",
            GUID_B
        );
        let out = read_unity_asset(meta.as_bytes(), None).expect("a meta is text");
        let json = out.render();
        assert!(json.contains(&format!("\"metaGuid\":\"{}\"", GUID_B)), "meta guid: {json}");
        assert!(json.contains("\"importer\":\"TextureImporter\""), "importer: {json}");
        // The meta guid is counted once, at the front, even though the line also matches the
        // general reference scan.
        assert!(json.contains("\"guidCount\":1"), "guid count: {json}");
    }

    #[test]
    fn a_bom_does_not_swallow_the_first_document() {
        let mut bytes = vec![0xef, 0xbb, 0xbf];
        bytes.extend_from_slice(scene().as_bytes());
        let out = read_unity_asset(&bytes, None).expect("a BOM is legal");
        let json = out.render();
        assert!(json.contains("\"documents\":4"), "documents through the BOM: {json}");
    }

    #[test]
    fn an_uppercase_guid_is_a_different_string_and_is_not_collected() {
        let text = format!("--- !u!1 &1\nGameObject:\n  m_Name: X\n  m_Script: {{guid: {}, type: 3}}\n", "0123456789ABCDEF0123456789ABCDEF");
        let out = read_unity_asset(text.as_bytes(), None).expect("text");
        let json = out.render();
        assert!(json.contains("\"guidCount\":0"), "uppercase hex is not a guid: {json}");
    }

    #[test]
    fn a_crlf_file_reads_the_same_as_an_lf_one() {
        let lf = scene();
        let crlf = lf.replace('\n', "\r\n");
        let a = read_unity_asset(lf.as_bytes(), None).unwrap().render();
        let b = read_unity_asset(crlf.as_bytes(), None).unwrap().render();
        assert_eq!(a, b);
    }
}
