//! Parity with pipeline.create_generation and pipeline.clean_replacement (step S07a), from the vectors
//! rust/golden/record.py writes to rust/golden/pipeline.json. Key order is compared too.

use serde_json::Value;
use std::path::PathBuf;
use taketwo_core::library::Doc;
use taketwo_core::pipeline::{self, Fail, NewNarration};

fn golden() -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../rust/golden/pipeline.json");
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap()
}

fn doc(v: &Value) -> Doc {
    v.as_object().cloned().unwrap_or_default()
}

/// The Rust result against `{"result": ...}` or `{"error": "ValueError", "message": ...}`.
fn check(bad: &mut Vec<String>, what: &str, want: &Value, got: Result<Value, Fail>) {
    let ok = match (&got, want.get("result")) {
        (Ok(g), Some(w)) => g.to_string() == w.to_string(),
        (Err(Fail::Value(m)), None) => want["error"] == "ValueError" && want["message"] == m.as_str(),
        // any other exception: Python's `{type}: {str(e)}`
        (Err(Fail::Other(m)), None) => want["error"] != "ValueError" && format!("{}: {}", want["error"].as_str().unwrap_or(""), want["message"].as_str().unwrap_or("")) == *m,
        _ => false,
    };
    if !ok {
        bad.push(format!("{what}\n  python {want}\n  rust   {got:?}"));
    }
}

#[test]
fn create_generation_matches_python() {
    let g = golden();
    let (start, step) = (g["create_clock_start"].as_f64().unwrap(), g["clock_step"].as_f64().unwrap());
    let cases = g["create"].as_array().unwrap();
    assert_eq!(cases.len(), 31, "case count");
    let mut bad = Vec::new();
    let mut ticks = 0.0;
    for (n, c) in cases.iter().enumerate() {
        let (profile, s, vs) = (doc(&c["profile"]), doc(&c["s"]), c["voice_settings"].as_object().cloned());
        let req = NewNarration {
            profile: &profile,
            text: c["text"].as_str().unwrap(),
            engine: c["engine"].as_str().unwrap(),
            language: c["language"].clone(),
            params: c["params"].clone(),
            speed: c["speed"].as_f64(),
            voice_settings: vs.as_ref(),
            title: c["title"].as_str(),
            source: c["source"].as_str().unwrap(),
            direction: c["direction"].as_str().unwrap(),
        };
        let mut want = c["out"].clone();
        // db.put_generation stamps the saved document (setdefault created, then updated: two clock readings);
        // the port leaves the save, and so the stamps, to its caller.
        if let Some(w) = want.get_mut("result").and_then(Value::as_object_mut) {
            for k in ["created", "updated"] {
                ticks += 1.0;
                assert_eq!(w.shift_remove(k).and_then(|v| v.as_f64()), Some(start + ticks * step), "case {n}: {k} stamp");
            }
        }
        let got = pipeline::create_generation("GID", &req, &s).map(Value::Object);
        check(&mut bad, &format!("create case {n}"), &want, got);
    }
    assert!(bad.is_empty(), "{} mismatches:\n{}", bad.len(), bad.join("\n"));
}

#[test]
fn clean_replacement_matches_python() {
    let g = golden();
    let cases = g["replacement"].as_array().unwrap();
    assert_eq!(cases.len(), 13, "case count");
    let mut bad = Vec::new();
    for (n, c) in cases.iter().enumerate() {
        let got = pipeline::clean_replacement(c["text"].as_str().unwrap(), &doc(&c["gen"]), &doc(&c["s"])).map(Value::from);
        check(&mut bad, &format!("replacement case {n}"), &c["out"], got);
    }
    assert!(bad.is_empty(), "{} mismatches:\n{}", bad.len(), bad.join("\n"));
}

/// direction.py: mark (warnings), has_tags, clean, unmark and plan (parts, joins, directions) on the recorded
/// scripts, each with and without a direction line; marker characters themselves are never compared (Python's
/// descriptive list is process-wide and depends on what was marked before).
#[test]
fn direction_matches_python() {
    use taketwo_core::{direction, text};
    let g = golden();
    let cases = g["direction"]["plans"].as_array().unwrap();
    assert_eq!(cases.len(), 52, "case count");
    let mut bad = Vec::new();
    for c in cases {
        let t = c["text"].as_str().unwrap();
        let (marked, warnings) = direction::mark(t);
        let chunks = direction::plan(
            text::chunk_text(&text::clean_text(&marked, &[], true), c["max_chars"].as_u64().unwrap() as usize),
            c["line"].as_str().unwrap(),
        );
        let got = serde_json::json!({
            "warnings": warnings, "has_tags": direction::has_tags(t), "clean": direction::clean(t, &[], true),
            "unmarked": direction::unmark(&marked),
            "chunks": chunks.iter().map(|k| serde_json::json!({"text": k.text, "pause_after": k.pause_after, "direction": k.direction, "pause_ms": k.pause_ms})).collect::<Vec<_>>(),
        });
        for k in ["warnings", "has_tags", "clean", "unmarked", "chunks"] {
            if got[k] != c[k] {
                bad.push(format!("{t:?} line {:?}: {k}\n  python {}\n  rust   {}", c["line"], c[k], got[k]));
            }
        }
    }
    let un = g["direction"]["unrespell"].as_array().unwrap();
    assert_eq!(un.len(), 6, "unrespell case count");
    for c in un {
        let pron: Vec<text::Pronunciation> = c["pronunciations"].as_array().unwrap().iter()
            .map(|p| text::Pronunciation { from: p["from"].as_str().unwrap().into(), to: p["to"].as_str().unwrap().into() })
            .collect();
        let got = text::unrespell(c["text"].as_str().unwrap(), &pron);
        if got != c["output"].as_str().unwrap() {
            bad.push(format!("unrespell {}: python {} rust {got:?}", c["text"], c["output"]));
        }
    }
    assert!(bad.is_empty(), "{} mismatches:\n{}", bad.len(), bad.join("\n"));
}

#[test]
fn languages_catalog_matches_python() {
    let g = golden();
    assert_eq!(g["languages"].as_array().unwrap().len(), 30);
    assert_eq!(taketwo_core::languages::catalog(), g["languages"]);
}

/// tools.new_transcript and run_transcription (decoding and Whisper scripted): the first and the finished document,
/// key order included (`id` and `created` left out).
#[test]
fn transcripts_match_python() {
    use taketwo_core::transcripts;
    let g = golden();
    let cases = g["transcripts"].as_array().unwrap();
    assert_eq!(cases.len(), 4, "case count");
    for c in cases {
        let filename = match c["filename"].as_str().unwrap() {
            "" => "audio.wav",
            f => f,
        };
        // Path(filename).suffix.lower() or ".wav" (the engine's upload_ext also refuses odd extensions)
        let ext = std::path::Path::new(filename).extension().map_or(".wav".to_string(), |e| format!(".{}", e.to_string_lossy().to_lowercase()));
        let mut doc = transcripts::new_doc("T", filename, &ext, 1.0);
        let strip = |d: &Doc| -> Value {
            let mut d = d.clone();
            d.shift_remove("id");
            d.shift_remove("created");
            Value::Object(d)
        };
        assert_eq!(strip(&doc), c["new"], "{filename}: new");
        let tr: taketwo_core::transcript::Transcript = serde_json::from_value(c["transcript"].clone()).unwrap();
        doc.insert("status".into(), "running".into());
        transcripts::finish(&mut doc, &tr, c["samples"].as_u64().unwrap() as usize, 16000).unwrap();
        assert_eq!(strip(&doc).to_string(), c["done"].to_string(), "{filename}: done");
    }
}
