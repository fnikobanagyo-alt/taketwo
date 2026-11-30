//! Direction tags ([whispers], [pause]...) in a script: a port of backend/app/direction.py.
//!
//! Tags are swapped for private-use marker characters BEFORE clean_text/chunk_text, so the text pipeline never
//! sees a tag word, then `plan` turns the markers into per-part directions and pauses. A script without tags goes
//! through unchanged, byte for byte. Qwen3 follows no direction: the parts keep their `direction` on the document,
//! but the voice never hears it, and the spoken text never holds a tag.

use crate::text::{self, Chunk, Pronunciation, py};
use regex::Regex;
use std::sync::{LazyLock, Mutex};

pub const DIRECTIONS: [(&str, &str); 11] = [
    ("whispers", "whispering, soft and breathy"), ("softly", "soft, gentle, quiet"), ("excited", "excited, energetic"),
    ("happy", "happy, smiling"), ("sad", "sad, subdued"), ("angry", "angry, intense"), ("serious", "serious, firm"),
    ("calm", "calm, unhurried"), ("laughing", "laughing while speaking"), ("fast", "slightly faster"), ("slow", "slower, deliberate"),
];
pub const PAUSES: [(&str, i64); 3] = [("pause", 800), ("long pause", 1600), ("short pause", 400)];
const MARK0: u32 = 0xE000; // fixed words use MARK0 + index; descriptive tags get a character from DESC0 up
const DESC0: u32 = 0xE100;
const DESC_MAX: u32 = 0xF8FF;
const MAX_STACK: usize = 80;
const NOT_SPOKEN: [&str; 13] =
    ["standing", "sitting", "walking", "music", "applause", "gunshot", "explosion", "door", "footsteps", "background", "scene", "camera", "sfx"];

fn is_mark(c: char) -> bool {
    ('\u{E000}'..='\u{F8FF}').contains(&c)
}

// Python's `[^\W\d_]` is a letter or a non-decimal number (str.isalnum() minus \d and _).
// Letters, spaces, commas, hyphens and apostrophes, up to 60 characters: "[1]", "[2,3]" and "[x+1]" are never tags.
static TAG: LazyLock<Regex> = LazyLock::new(|| {
    py::re(r"\[[{SPACE}]*([\p{L}\p{Nl}\p{No}](?:[\p{L}\p{Nl}\p{No}]|[ ,'\x{2019}\-]){0,59}?)[{SPACE}]*\]")
});
static STACK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x00[^\x00]*\x00(?:[ \t]*\x00[^\x00]*\x00)*").expect("valid regex"));
static LOWER_WORDS: LazyLock<Regex> = LazyLock::new(|| Regex::new("[a-z]+").expect("valid regex"));
static MANY_BLANKS: LazyLock<Regex> = LazyLock::new(|| Regex::new("[ \t]{2,}").expect("valid regex"));
/// Descriptive directions, indexed by marker character (shared, so a script marks the same way each time).
static DESCS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn desc_mark(text: &str) -> Option<char> {
    let mut d = DESCS.lock().unwrap_or_else(|p| p.into_inner());
    let i = match d.iter().position(|x| x == text) {
        Some(i) => i,
        None if DESC0 + d.len() as u32 > DESC_MAX => return None,
        None => {
            d.push(text.to_string());
            d.len() - 1
        }
    };
    char::from_u32(DESC0 + i as u32)
}

enum Mark {
    Pause(i64),
    Dir(String),
}

/// A marker character -> a pause or a description. A private-use character that no tag made (Python: IndexError)
/// is skipped.
fn resolve(c: char) -> Option<Mark> {
    let i = c as u32;
    if i >= DESC0 {
        return DESCS.lock().unwrap_or_else(|p| p.into_inner()).get((i - DESC0) as usize).cloned().map(Mark::Dir);
    }
    let k = (i - MARK0) as usize;
    match k.checked_sub(DIRECTIONS.len()) {
        None => Some(Mark::Dir(DIRECTIONS[k].1.into())),
        Some(j) => PAUSES.get(j).map(|p| Mark::Pause(p.1)),
    }
}

/// Swap tags for marker characters and drop the ones that are not spoken. Returns (text, warnings).
/// Adjacent direction tags are stacked into one: "[annoyed] [under his breath]" -> "annoyed, under his breath".
pub fn mark(text: &str) -> (String, Vec<String>) {
    fn warn(w: String, ws: &mut Vec<String>) {
        if !ws.contains(&w) {
            ws.push(w);
        }
    }
    let mut warnings: Vec<String> = Vec::new();
    let t = TAG.replace_all(text, |c: &regex::Captures| {
        let name = py::split(&c[1].to_lowercase().replace('\u{2019}', "'")).join(" ");
        if let Some(k) = PAUSES.iter().position(|p| p.0 == name) {
            return char::from_u32(MARK0 + (DIRECTIONS.len() + k) as u32).expect("a private-use character").to_string();
        }
        if LOWER_WORDS.find_iter(&name).any(|w| NOT_SPOKEN.contains(&w.as_str())) {
            warn(format!("Sound effects and stage directions aren't spoken; [{}] was left out.", &c[1]), &mut warnings);
            return String::new();
        }
        let d = DIRECTIONS.iter().find(|d| d.0 == name).map_or(name.as_str(), |d| d.1);
        format!("\0{d}\0")
    });
    let out = STACK
        .replace_all(&t, |c: &regex::Captures| {
            let all: Vec<&str> = c[0].split('\0').filter(|p| !py::strip(p).is_empty()).collect();
            let mut parts: Vec<&str> = Vec::new();
            for p in all.iter() {
                if !parts.contains(p) {
                    parts.push(p);
                }
            }
            let mut joined = parts.join(", ");
            if py::len(&joined) > MAX_STACK {
                // Python trims from the first tag as written (repeats included), not the de-duplicated list
                joined = all[0].to_string();
                for p in &all[1..] {
                    if py::len(&joined) + 2 + py::len(p) > MAX_STACK {
                        break;
                    }
                    joined = format!("{joined}, {p}");
                }
                warn(format!("Those directions together were too long; they were trimmed to \"{joined}\"."), &mut warnings);
            }
            match desc_mark(&joined) {
                Some(ch) => ch.to_string(),
                None => {
                    warn("This script has too many different directions; some were left out.".into(), &mut warnings);
                    String::new()
                }
            }
        })
        .into_owned();
    (out, warnings)
}

pub fn unmark(text: &str) -> String {
    let t: String = text.chars().filter(|&c| !is_mark(c)).collect();
    py::strip(&MANY_BLANKS.replace_all(&t, " ")).to_string()
}

/// clean_text for a script that may hold tags: the result never contains one.
pub fn clean(text: &str, pronunciations: &[Pronunciation], strip_citations: bool) -> String {
    unmark(&text::clean_text(&mark(text).0, pronunciations, strip_citations))
}

pub fn has_tags(text: &str) -> bool {
    mark(text).0.chars().any(is_mark)
}

pub fn combine(line: &str, tag: Option<&str>) -> Option<String> {
    let parts: Vec<&str> = [Some(line), tag].into_iter().flatten().filter(|x| !x.is_empty()).collect();
    if parts.is_empty() { None } else { Some(parts.join("; ")) }
}

fn ends_sentence(s: &str) -> bool {
    s.trim_end_matches(['"', '\'', ')', ']']).ends_with(['.', '!', '?', '…'])
}

/// One planned piece: its direction, its text and the pauses written after it.
struct Piece {
    dir: Option<String>,
    text: String,
    pauses: Vec<i64>,
}

/// Split parts at direction changes and pause tags; give each part its direction.
pub fn plan(chunks: Vec<Chunk>, line: &str) -> Vec<Chunk> {
    let mut out: Vec<Chunk> = Vec::new();
    let mut current: Option<String> = None; // a tag lasts to the end of its sentence, even across parts
    for mut ch in chunks {
        if !ch.text.chars().any(is_mark) && current.is_none() {
            ch.direction = combine(line, None);
            out.push(ch);
            continue;
        }
        let mut pieces: Vec<Piece> = Vec::new();
        // re.split("([-])", text): the runs between markers and each marker on its own
        let mut toks: Vec<String> = vec![String::new()];
        for c in ch.text.chars() {
            if is_mark(c) {
                toks.push(c.to_string());
                toks.push(String::new());
            } else {
                toks.last_mut().expect("never empty").push(c);
            }
        }
        for tok in toks {
            if py::strip(&tok).is_empty() {
                continue;
            }
            let mut cs = tok.chars();
            if let (Some(c), None) = (cs.next(), cs.next())
                && is_mark(c)
            {
                match resolve(c) {
                    Some(Mark::Pause(ms)) => match pieces.last_mut() {
                        Some(p) => p.pauses.push(ms),
                        // a pause at the very start of the script has nothing before it
                        None => {
                            if let Some(o) = out.last_mut() {
                                o.pause_ms = Some(o.pause_ms.unwrap_or(0).max(ms));
                            }
                        }
                    },
                    Some(Mark::Dir(d)) => current = Some(d),
                    None => {}
                }
                continue;
            }
            for sent in text::split_sentences(py::strip(&tok)) {
                match pieces.last_mut() {
                    Some(p) if p.dir == current && p.pauses.is_empty() => {
                        p.text.push(' ');
                        p.text.push_str(&sent);
                    }
                    _ => pieces.push(Piece { dir: current.clone(), text: sent.clone(), pauses: Vec::new() }),
                }
                if ends_sentence(&sent) {
                    current = None;
                }
            }
        }
        if pieces.is_empty() {
            // a part made only of tags
            if let Some(o) = out.last_mut()
                && ch.pause_after != "sentence"
            {
                o.pause_after = ch.pause_after;
            }
            continue;
        }
        let n = pieces.len();
        for (i, pc) in pieces.into_iter().enumerate() {
            let last = i == n - 1;
            // between two parts of one sentence the join is short; after a finished sentence it is the usual pause
            let gap = if last || ends_sentence(&pc.text) { None } else { Some(150) };
            out.push(Chunk {
                pause_after: if last { ch.pause_after } else { "sentence" },
                direction: combine(line, pc.dir.as_deref()),
                pause_ms: pc.pauses.first().copied().or(gap),
                text: pc.text,
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    //! The cases of backend/tests/test_direction.py that test this module (ParserTests, RicherDirectionTests,
    //! PronunciationTests).
    use super::*;
    use crate::text::{chunk_text, clean_text, unrespell};

    fn parts(script: &str, line: &str) -> (Vec<Chunk>, Vec<String>) {
        let (marked, warnings) = mark(script);
        (plan(chunk_text(&clean_text(&marked, &[], true), 220), line), warnings)
    }

    fn texts_dirs(c: &[Chunk]) -> Vec<(&str, Option<&str>)> {
        c.iter().map(|c| (c.text.as_str(), c.direction.as_deref())).collect()
    }

    #[test]
    fn tag_free_script_chunks_are_identical() {
        let script = "The tide came in. It was cold!\n\nShe waited[1] and then left, quietly. Dr. Lee [2,3] agreed.";
        let before = chunk_text(&clean_text(script, &[], true), 220);
        let after = plan(chunk_text(&clean_text(&mark(script).0, &[], true), 220), "");
        assert_eq!(before, after);
        assert!(after.iter().all(|c| c.direction.is_none() && c.pause_ms.is_none()));
    }

    #[test]
    fn no_tag_reaches_the_text() {
        let (got, warnings) =
            parts("[whispers] Come closer. [pause] Now [excited] listen to this. [long pause]\n\n[sad]\n\nIt ended[1].  [music] Wait.", "");
        let bad = Regex::new(r"[\[\]<>-]|whisper|excited|pause|music").unwrap();
        for c in &got {
            assert!(!bad.is_match(&c.text), "{}", c.text);
        }
        assert!(!got.is_empty() && got.iter().all(|c| !py::strip(&c.text).is_empty()));
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].contains("[music] was left out"));
        assert!(!got.iter().any(|c| c.text.contains("[1]")));
        assert_eq!(clean("Hi [whispers]there [pause]now [music]ok [1]", &[], true), "Hi there now ok");
    }

    #[test]
    fn splits_at_direction_change_and_scope_ends_with_the_sentence() {
        let (got, _) = parts("Plain start. [whispers] Quiet bit. Back to normal now.", "");
        assert_eq!(
            texts_dirs(&got),
            [("Plain start.", None), ("Quiet bit.", Some("whispering, soft and breathy")), ("Back to normal now.", None)]
        );
        let (mid, _) = parts("He leaned in [whispers] and told me the secret. Then he left.", "");
        assert_eq!(texts_dirs(&mid)[1..], [("and told me the secret.", Some("whispering, soft and breathy")), ("Then he left.", None)]);
        assert_eq!(mid[0].pause_ms, Some(150)); // a short join inside one sentence
    }

    #[test]
    fn pause_is_the_join_after_the_part() {
        let (got, _) = parts("First part here. [pause] Second part here. [long pause] Third part here.", "");
        assert_eq!(got.iter().map(|c| c.pause_ms).collect::<Vec<_>>(), [Some(800), Some(1600), None]);
        let (lead, _) = parts("[pause] Only part.", "");
        assert_eq!(lead.iter().map(|c| c.pause_ms).collect::<Vec<_>>(), [None]);
    }

    #[test]
    fn short_orphan_does_not_join_across_a_direction_change() {
        let (got, _) = parts("A fairly long first sentence that sets the scene for the listener here. [angry] No!", "");
        assert_eq!(got.iter().map(|c| c.text.as_str()).collect::<Vec<_>>(), ["A fairly long first sentence that sets the scene for the listener here.", "No!"]);
        assert_eq!(got[1].direction.as_deref(), Some("angry, intense"));
    }

    #[test]
    fn direction_line_combines_with_a_tag() {
        let (got, _) = parts("Calm words here. [whispers] Soft words.", "warm storyteller");
        assert_eq!(
            got.iter().map(|c| c.direction.as_deref()).collect::<Vec<_>>(),
            [Some("warm storyteller"), Some("warm storyteller; whispering, soft and breathy")]
        );
    }

    #[test]
    fn descriptive_tags_become_the_direction() {
        let (got, w) = parts("[low, gravelly voice] Come closer now. [soft chuckle] It's fine.", "");
        assert_eq!(texts_dirs(&got), [("Come closer now.", Some("low, gravelly voice")), ("It's fine.", Some("soft chuckle"))]);
        assert!(w.is_empty());
        assert_eq!(parts("[Quiet, reflective narration] Hello there.", "").0[0].direction.as_deref(), Some("quiet, reflective narration"));
    }

    #[test]
    fn stacked_tags_combine_in_order() {
        assert_eq!(parts("[annoyed] [under his breath] Fine, whatever.", "").0[0].direction.as_deref(), Some("annoyed, under his breath"));
        assert_eq!(parts("[whispers] [slow] Listen.", "").0[0].direction.as_deref(), Some("whispering, soft and breathy, slower, deliberate"));
    }

    #[test]
    fn long_stack_is_trimmed_with_a_warning() {
        let (got, w) =
            parts("[a very long winded descriptive tag] [another quite long descriptive tag] [and a third long descriptive one] Hi there.", "");
        let d = got[0].direction.as_deref().unwrap();
        assert!(py::len(d) <= 80);
        assert!(d.starts_with("a very long winded descriptive tag"));
        assert_eq!(w.len(), 1);
        assert!(w[0].contains("trimmed"));
    }

    #[test]
    fn short_pause() {
        let (got, _) = parts("First part here. [short pause] Second part here.", "");
        assert_eq!(got.iter().map(|c| c.pause_ms).collect::<Vec<_>>(), [Some(400), None]);
    }

    #[test]
    fn sound_effects_and_stage_directions_are_left_out() {
        let (got, w) = parts("He stopped. [door slams] Then [Footsteps] nothing [sfx] more.", "");
        assert_eq!(got.iter().map(|c| c.text.as_str()).collect::<Vec<_>>().join(" "), "He stopped. Then nothing more.");
        assert_eq!(w.len(), 3);
        assert!(w.contains(&"Sound effects and stage directions aren't spoken; [door slams] was left out.".to_string()));
    }

    #[test]
    fn citations_and_maths_are_never_tags() {
        for script in ["A claim[1] and more[2,3] and [x+1] too.", "See [4-6] and [a=b] here."] {
            assert_eq!(mark(script), (script.to_string(), vec![]));
            assert!(!has_tags(script));
        }
    }

    /// The guarantee: once the tags are removed, the spoken words are exactly the script's own words, for the
    /// cleaned text and for the parts alike.
    #[test]
    fn spoken_words_never_change() {
        let corpus = [
            ("[low, steady voice] I waited. [short pause] Then left.", "I waited. Then left."),
            ("She said [sighs] okay... [frustrated sigh] fine, FINE.", "She said okay... fine, FINE."),
            ("[annoyed] [under his breath] Not again. [music] Really.", "Not again. Really."),
            ("Plain words only, nothing else.", "Plain words only, nothing else."),
            ("[whispers] Come closer. [pause] Now [excited] listen to this.", "Come closer. Now listen to this."),
        ];
        for (script, want) in corpus {
            assert_eq!(clean(script, &[], true), want, "{script}");
            assert_eq!(parts(script, "").0.iter().map(|c| c.text.as_str()).collect::<Vec<_>>().join(" "), want, "{script}");
        }
    }

    #[test]
    fn respelling_maps_back_to_the_written_word() {
        let pron = [Pronunciation { from: "quinoa".into(), to: "keen-wah".into() }];
        assert_eq!(clean_text("We ate Quinoa today.", &pron, true), "We ate keen-wah today.");
        assert_eq!(unrespell("We ate keen-wah today.", &pron), "We ate quinoa today.");
        assert_eq!(unrespell("No change here.", &pron), "No change here.");
        assert_eq!(unrespell("Same text.", &[]), "Same text.");
    }
}
