//! Speech to text, ported from backend/app/tools.py (`transcript_doc` to `new_transcript`): the documents under
//! `transcripts/<id>/doc.json` and what a finished transcription stores. Whisper itself is the caller's.

use crate::captions::MAX_CAPTION_CHARS;
use crate::checks::py_round;
use crate::library::{Doc, is_plain_name};
use crate::text::py;
use crate::transcript::Transcript;
use serde_json::{Value, json};
use std::path::Path;

pub const INTERRUPTED: &str = "Transcription was interrupted. Press Retry.";

/// `transcript_doc(tid)`: the stored document, or None when there is none. `tid` must be a plain name.
pub fn read(root: &Path, tid: &str) -> Result<Option<Doc>, String> {
    if !is_plain_name(tid) {
        return Ok(None);
    }
    let f = root.join(tid).join("doc.json");
    match std::fs::read_to_string(&f) {
        Ok(t) => match serde_json::from_str::<Value>(&t) {
            Ok(Value::Object(d)) => Ok(Some(d)),
            Ok(_) => Err(format!("{}: not an object", f.display())),
            Err(e) => Err(format!("{}: {e}", f.display())),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", f.display())),
    }
}

/// `save_transcript_doc(doc)`; written to a temporary file and renamed, so a reader never sees half a file.
pub fn save(root: &Path, doc: &Doc) -> Result<(), String> {
    let id = doc.get("id").map(py::display).unwrap_or_default();
    if !is_plain_name(&id) {
        return Err(format!("bad transcript id {id:?}"));
    }
    let dir = root.join(&id);
    let tmp = dir.join("doc.json.tmp");
    let body = serde_json::to_string(doc).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, body).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, dir.join("doc.json")).map_err(|e| format!("{}: {e}", dir.display()))
}

/// `list_transcripts()`: every document without its segments and captions, newest first.
pub fn list(root: &Path) -> Result<Vec<Doc>, String> {
    let mut out: Vec<Doc> = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else { return Ok(out) };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !e.path().is_dir() {
            continue;
        }
        if let Some(mut d) = read(root, &name)? {
            d.shift_remove("segments");
            d.shift_remove("captions");
            out.push(d);
        }
    }
    let created = |d: &Doc| d.get("created").and_then(Value::as_f64).unwrap_or(0.0);
    out.sort_by(|a, b| created(b).total_cmp(&created(a))); // sorted(key=-created), stable
    Ok(out)
}

/// `new_transcript(filename)` without the folder: the first document of an upload.
pub fn new_doc(tid: &str, filename: &str, ext: &str, created: f64) -> Doc {
    let stem = Path::new(filename).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    match json!({"id": tid, "name": stem, "file": format!("original{ext}"), "status": "queued", "created": created}) {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

/// The caption grouping of `run_transcription`: words in order, a caption closed at 80 % of the caption length
/// or at a sentence end, within each segment.
pub fn captions(tr: &Transcript) -> Vec<Doc> {
    let mut caps = Vec::new();
    let mut push = |buf: &[&crate::transcript::Word], text: String| {
        if let (Some(a), Some(b)) = (buf.first(), buf.last())
            && let Value::Object(m) = json!({"start": a.start, "end": b.end, "text": text})
        {
            caps.push(m);
        }
    };
    for seg in &tr.segments {
        let mut buf = Vec::new();
        for w in &seg.words {
            buf.push(w);
            let txt = py::strip(&buf.iter().map(|x| x.word.as_str()).collect::<String>()).to_string();
            if py::len(&txt) as f64 >= MAX_CAPTION_CHARS as f64 * 0.8 || txt.ends_with(['.', '?', '!']) {
                push(&buf, txt);
                buf.clear();
            }
        }
        if !buf.is_empty() {
            let txt = py::strip(&buf.iter().map(|x| x.word.as_str()).collect::<String>()).to_string();
            push(&buf, txt);
        }
    }
    caps
}

/// What `run_transcription` stores when Whisper is done: text, language, duration, segments (without words),
/// captions and the word count.
pub fn finish(doc: &mut Doc, tr: &Transcript, samples: usize, sr: u32) -> Result<(), String> {
    let segments = tr
        .segments
        .iter()
        .map(|s| {
            let mut v = serde_json::to_value(s).map_err(|e| e.to_string())?;
            if let Some(o) = v.as_object_mut() {
                o.shift_remove("words");
            }
            Ok(v)
        })
        .collect::<Result<Vec<_>, String>>()?;
    let words: usize = tr.segments.iter().map(|s| s.words.len()).sum();
    doc.insert("status".into(), "done".into());
    doc.insert("text".into(), tr.text.clone().into());
    doc.insert("language".into(), tr.language.clone().into());
    doc.insert("duration".into(), py_round(samples as f64 / sr as f64, 2).into());
    doc.insert("segments".into(), segments.into());
    doc.insert("captions".into(), captions(tr).into_iter().map(Value::Object).collect::<Vec<_>>().into());
    doc.insert("words".into(), words.into());
    Ok(())
}

/// main.py's start-up repair: a transcription that was queued or running when the engine stopped is an error.
pub fn repair(root: &Path) -> Result<(), String> {
    let Ok(entries) = std::fs::read_dir(root) else { return Ok(()) };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !e.path().is_dir() {
            continue;
        }
        if let Some(mut d) = read(root, &name)?
            && matches!(d.get("status").and_then(Value::as_str), Some("queued" | "running"))
        {
            d.insert("status".into(), "error".into());
            d.insert("error".into(), INTERRUPTED.into());
            save(root, &d)?;
        }
    }
    Ok(())
}
