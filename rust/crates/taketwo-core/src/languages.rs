//! The one language catalog (backend/app/languages.py): everything a built-in engine can speak and Whisper can
//! check. Codes are Whisper's, so a narration's code goes straight to the transcript check.

use serde_json::{Value, json};

pub const LANGUAGES: [(&str, &str); 30] = [
    ("ar", "Arabic"), ("my", "Burmese"), ("zh", "Chinese"), ("da", "Danish"), ("nl", "Dutch"), ("en", "English"),
    ("tl", "Filipino"), ("fi", "Finnish"), ("fr", "French"), ("de", "German"), ("el", "Greek"), ("he", "Hebrew"),
    ("hi", "Hindi"), ("id", "Indonesian"), ("it", "Italian"), ("ja", "Japanese"), ("km", "Khmer"), ("ko", "Korean"),
    ("lo", "Lao"), ("ms", "Malay"), ("no", "Norwegian"), ("pl", "Polish"), ("pt", "Portuguese"), ("ru", "Russian"),
    ("es", "Spanish"), ("sw", "Swahili"), ("sv", "Swedish"), ("th", "Thai"), ("tr", "Turkish"), ("vi", "Vietnamese"),
];

/// engines.py: Qwen3-TTS speaks exactly these 10.
pub const QWEN3_LANGS: [&str; 10] = ["en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru"];

/// The one engine TakeTwo 1.0 has.
pub const QWEN3_ENGINE: &str = "qwen3-tts-1.7b";

pub fn is_known(code: &str) -> bool {
    LANGUAGES.iter().any(|l| l.0 == code)
}

/// `engines.get_spec(engine).languages`; an engine TakeTwo does not have is Python's KeyError.
pub fn engine_languages(engine: &str) -> Result<&'static [&'static str], String> {
    if engine == QWEN3_ENGINE { Ok(&QWEN3_LANGS) } else { Err(format!("KeyError: 'Unknown engine {engine}'")) }
}

/// `catalog()`: English first, then alphabetical by name.
pub fn catalog() -> Value {
    let mut items = LANGUAGES.to_vec();
    items.sort_by_key(|&(c, n)| (c != "en", n));
    Value::Array(items.into_iter().map(|(c, n)| json!({"code": c, "name": n})).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_english_first_then_by_name() {
        let c = catalog();
        let names: Vec<&str> = c.as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
        assert_eq!(names.len(), 30);
        assert_eq!(&names[..4], ["English", "Arabic", "Burmese", "Chinese"]);
        assert_eq!(names.last(), Some(&"Vietnamese"));
        assert!(QWEN3_LANGS.iter().all(|l| is_known(l)));
    }
}
