//! Speech to text, ported from backend/app/main.py (`create_transcript` to `delete_transcript`) and
//! tools.py `run_transcription`. Whisper is the renderer's (`voice_tools`); without a renderer the two routes that
//! start a job answer 501, as the voice routes do.

use super::*;
use super::profiles::{missing, read_form, upload_ext};
use std::sync::atomic::Ordering;
use taketwo_core::transcripts;

const TRANSCRIBING: &str = "Transcribing";

fn root(st: &AppState) -> PathBuf {
    st.lib.transcripts_dir()
}

/// tools.py `run_transcription(tid, language, progress)` as a job.
fn submit(st: &Arc<AppState>, r: Arc<dyn Renderer>, tid: &str, language: Option<String>) -> Value {
    let (st2, tid2) = (st.clone(), tid.to_string());
    let work: worker::Work = Box::new(move |cancel| {
        let fail = |e: String| JobError::new("RuntimeError", e);
        let dir = root(&st2);
        let Some(mut doc) = transcripts::read(&dir, &tid2).map_err(fail)? else {
            return Err(JobError::new("TypeError", "'NoneType' object does not support item assignment"));
        };
        doc.insert("status".into(), "running".into());
        transcripts::save(&dir, &doc).map_err(fail)?;
        let d = dir.join(&tid2);
        let w = &st2.worker;
        let mut run = || -> Result<(), JobError> {
            w.progress(0.1, "Decoding");
            let file = doc.get("file").map(py::display).unwrap_or_default();
            taketwo_core::audio::ffmpeg::decode_to_wav(&d.join(file), &d.join("audio.wav"), 16000, None).map_err(fail)?;
            let (a, sr) = taketwo_core::audio::load(&d.join("audio.wav"), None).map_err(fail)?;
            w.progress(0.25, "Transcribing (Whisper large-v3-turbo)");
            let mut heard = None;
            r.voice_tools(cancel, &mut |m| {
                let tr = m.transcriber.transcribe(&a, language.as_deref().filter(|l| !l.is_empty()), true, m.cancel);
                heard = Some(tr.map_err(|e| {
                    if m.cancel.load(Ordering::SeqCst) { RenderError::Cancelled } else { RenderError::Other(e) }
                }));
                Ok(())
            })?;
            match heard {
                Some(Ok(tr)) => transcripts::finish(&mut doc, &tr, a.len(), sr).map_err(fail),
                Some(Err(RenderError::Cancelled)) | None => Err(fail("The transcription was stopped.".into())),
                Some(Err(e)) => Err(fail(match e {
                    RenderError::Value(m) | RenderError::Other(m) => m,
                    RenderError::Cancelled => unreachable!(),
                })),
            }
        };
        let res = run();
        if let Err(e) = &res {
            doc.insert("status".into(), "error".into());
            doc.insert("error".into(), e.message.as_str().into());
        }
        transcripts::save(&dir, &doc).map_err(fail)?;
        res
    });
    st.worker.submit("transcribe", work, Some(tid), TRANSCRIBING, None, "unknown")
}

/// `POST /api/transcripts` (multipart: language = "", file).
pub(super) async fn create(State(st): St, req: Request) -> Response {
    let (fields, upload) = match read_form(&st, req, root(&st)).await {
        Ok(x) => x,
        Err(r) => return r,
    };
    let Some((filename, part)) = upload else { return invalid(vec![missing("file")]) };
    let Some(r) = st.renderer.clone() else {
        let _ = std::fs::remove_file(&part);
        return not_yet(); // nothing is written without a renderer
    };
    let run = || -> Result<Response, String> {
        let tid: String = st.worker.new_id().chars().take(12).collect();
        let dir = root(&st).join(&tid);
        std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        let filename = if filename.is_empty() { "audio.wav".to_string() } else { filename.clone() };
        let mut doc = transcripts::new_doc(&tid, &filename, &upload_ext(&filename), worker::wall_clock());
        let file = dir.join(doc["file"].as_str().unwrap_or("original.wav"));
        std::fs::rename(&part, &file).map_err(|e| format!("{}: {e}", file.display()))?;
        let language = fields.get("language").cloned();
        doc.insert("language_hint".into(), language.clone().map_or(Value::Null, Value::from));
        transcripts::save(&root(&st), &doc)?;
        submit(&st, r.clone(), &tid, language);
        Ok(ok_json(Value::Object(doc)))
    };
    run().unwrap_or_else(|e| {
        let _ = std::fs::remove_file(&part);
        ise(e)
    })
}

/// `POST /api/transcripts/{tid}/retry`.
pub(super) async fn retry(State(st): St, Path(tid): Path<String>) -> Response {
    let mut d = match transcripts::read(&root(&st), &tid) {
        Ok(Some(d)) => d,
        Ok(None) => return detail(404, "Not found"),
        Err(e) => return ise(e),
    };
    if st.worker.active_for(&tid).is_some() {
        return detail(409, "Already running");
    }
    if d.get("status").and_then(Value::as_str) != Some("error") {
        return detail(400, "Nothing to retry.");
    }
    let file = d.get("file").map(py::display).unwrap_or_default();
    if !root(&st).join(&tid).join(file).exists() {
        return detail(400, "The uploaded file is no longer there. Upload it again.");
    }
    let Some(r) = st.renderer.clone() else { return not_yet() };
    let language = d.get("language_hint").filter(|l| py::truthy(l)).map(py::display);
    d.insert("status".into(), "queued".into());
    d.insert("error".into(), Value::Null);
    if let Err(e) = transcripts::save(&root(&st), &d) {
        return ise(e);
    }
    submit(&st, r, &tid, language);
    ok_json(Value::Object(d))
}

pub(super) async fn list(State(st): St) -> Response {
    match transcripts::list(&root(&st)) {
        Ok(v) => ok_json(Value::Array(v.into_iter().map(Value::Object).collect())),
        Err(e) => ise(e),
    }
}

/// `GET /api/transcripts/{tid}`: the document with its active job.
pub(super) async fn get_one(State(st): St, Path(tid): Path<String>) -> Response {
    match transcripts::read(&root(&st), &tid) {
        Ok(Some(mut d)) => {
            d.insert("job".into(), st.worker.active_for(&tid).unwrap_or(Value::Null));
            ok_json(Value::Object(d))
        }
        Ok(None) => detail(404, "Not found"),
        Err(e) => ise(e),
    }
}

/// `GET /api/transcripts/{tid}/export?fmt=srt|vtt|<anything else: the plain text>`.
pub(super) async fn export(State(st): St, Path(tid): Path<String>, uri: Uri) -> Response {
    let fmt = query(&uri).get("fmt").cloned().unwrap_or_else(|| "srt".into());
    let d = match transcripts::read(&root(&st), &tid) {
        Ok(Some(d)) => d,
        Ok(None) => return detail(404, "Not found"),
        Err(e) => return ise(e),
    };
    let run = || -> Result<(String, String), String> {
        let caps: Vec<Doc> = d
            .get("captions")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|c| c.as_object().cloned()).collect())
            .unwrap_or_default();
        let body = match fmt.as_str() {
            "srt" => captions::to_srt(&caps)?,
            "vtt" => captions::to_vtt(&caps)?,
            _ => d.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
        };
        let name = d.get("name").map(py::display).ok_or("KeyError: 'name'")?;
        Ok((body, captions::attachment_header(&name, &fmt)))
    };
    match run() {
        Ok((body, disp)) => {
            let mut r = (StatusCode::OK, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], body).into_response();
            if let Ok(v) = HeaderValue::from_str(&disp) {
                r.headers_mut().insert(header::CONTENT_DISPOSITION, v);
            }
            r
        }
        Err(e) => ise(e),
    }
}

/// `GET /api/transcripts/{tid}/audio`: the 16 kHz WAV Whisper heard.
pub(super) async fn audio(State(st): St, Path(tid): Path<String>, method: Method, headers: HeaderMap) -> Response {
    let f = match plain_dir(root(&st), &tid) {
        Ok(d) => d.join("audio.wav"),
        Err(r) => return r,
    };
    if !f.is_file() {
        return detail(404, "Not found");
    }
    files::serve(&f, &method, &headers, &files::guess_type("audio.wav"), &[]).await
}

/// `DELETE /api/transcripts/{tid}`: the folder goes; a missing one is fine.
pub(super) async fn remove(State(st): St, Path(tid): Path<String>) -> Response {
    if let Err(r) = item_id_ok(&tid) {
        return r;
    }
    let _ = std::fs::remove_dir_all(root(&st).join(&tid)); // ignore_errors=True, as Python
    ok_json(json!({"ok": true}))
}
