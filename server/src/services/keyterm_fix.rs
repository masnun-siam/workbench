//! Keyterm correction for engines that cannot be biased at decode time (the in-process
//! Parakeet model). After transcription, runs of transcript words are compared with each saved
//! keyterm and replaced with its exact spelling when they match:
//!
//! 1. exactly, ignoring case, spaces and punctuation ("work bench" -> "Workbench");
//! 2. by spelling, Jaro-Winkler >= [`SPELLING_MIN`];
//! 3. by sound, equal Double Metaphone codes plus Jaro-Winkler >= [`SOUND_SPELLING_MIN`].
//!
//! Guards against false replacements: keyterms shorter than [`FUZZY_MIN_CHARS`] only get exact
//! (case) fixes, a run made only of common English words is never fuzzy-replaced, and when
//! matches overlap exact beats fuzzy, then the longer run (exact) or higher score (fuzzy) wins.

use rphonetic::DoubleMetaphone;
use strsim::jaro_winkler;

const SPELLING_MIN: f64 = 0.90;
const SOUND_SPELLING_MIN: f64 = 0.70;
const FUZZY_MIN_CHARS: usize = 4;
const METAPHONE_LEN: usize = 8;

/// Frequent English words that a fuzzy match must never rewrite on their own.
const STOPWORDS: &[&str] = &[
    "a", "about", "above", "across", "after", "again", "against", "all", "almost", "alone",
    "along", "already", "also", "although", "always", "am", "among", "an", "and", "another",
    "any", "anyone", "anything", "are", "around", "as", "ask", "at", "away", "back", "be",
    "became", "because", "become", "been", "before", "began", "behind", "being", "below",
    "best", "better", "between", "big", "both", "bring", "but", "by", "call", "came", "can",
    "cannot", "case", "change", "check", "close", "come", "could", "day", "did", "different",
    "do", "does", "done", "down", "during", "each", "early", "either", "else", "end", "enough",
    "even", "ever", "every", "fact", "far", "feel", "few", "file", "find", "first", "fix",
    "for", "found", "four", "from", "full", "get", "give", "go", "going", "good", "got",
    "great", "group", "had", "hand", "has", "have", "he", "head", "help", "her", "here", "high",
    "him", "his", "home", "how", "however", "i", "idea", "if", "important", "in", "into", "is",
    "issue", "it", "its", "just", "keep", "kind", "know", "large", "last", "later", "least",
    "left", "less", "let", "life", "like", "line", "little", "long", "look", "made", "make",
    "many", "may", "me", "mean", "might", "more", "most", "move", "much", "must", "my", "name",
    "need", "never", "new", "next", "no", "not", "nothing", "now", "number", "of", "off",
    "often", "old", "on", "once", "one", "only", "open", "or", "order", "other", "our", "out",
    "over", "own", "page", "part", "people", "place", "play", "point", "problem", "pull",
    "push", "put", "question", "quite", "rather", "really", "right", "run", "said", "same",
    "saw", "say", "second", "see", "seem", "set", "she", "should", "show", "side", "since",
    "small", "so", "some", "something", "sometimes", "soon", "start", "state", "still", "stop",
    "such", "sure", "take", "talk", "test", "than", "that", "the", "their", "them", "then",
    "there", "these", "they", "thing", "things", "think", "this", "those", "though", "thought",
    "three", "through", "time", "to", "today", "together", "too", "took", "toward", "try",
    "turn", "two", "under", "until", "up", "upon", "us", "use", "used", "very", "want", "was",
    "way", "we", "well", "went", "were", "what", "when", "where", "whether", "which", "while",
    "who", "whole", "why", "will", "with", "within", "without", "word", "work", "works",
    "world", "would", "write", "yeah", "year", "yes", "yet", "you", "your",
];

fn is_stopword(w: &str) -> bool {
    STOPWORDS.binary_search(&w).is_ok()
}

/// Lowercased letters and digits only.
fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// One whitespace-separated transcript token, split into leading punctuation, the word itself
/// and trailing punctuation (byte offsets into the original text).
struct Token {
    start: usize,
    core_start: usize,
    core_end: usize,
    end: usize,
    norm: String,
}

fn tokenize(text: &str) -> Vec<Token> {
    let mut out = Vec::new();
    let mut i = 0;
    for chunk in text.split_inclusive(char::is_whitespace) {
        let raw = chunk.trim_end();
        let start = i;
        i += chunk.len();
        if raw.is_empty() {
            continue;
        }
        let end = start + raw.len();
        let lead = raw.len() - raw.trim_start_matches(|c: char| !c.is_alphanumeric()).len();
        let core = raw.trim_matches(|c: char| !c.is_alphanumeric());
        if core.is_empty() {
            continue;
        }
        let core_start = start + lead;
        out.push(Token { start, core_start, core_end: core_start + core.len(), end, norm: squash(core) });
    }
    out
}

struct Term<'a> {
    text: &'a str,
    key: String,
    words: usize,
    codes: Option<(String, String)>,
}

#[derive(Clone, Copy)]
struct Candidate {
    first: usize,
    last: usize,
    term: usize,
    exact: bool,
    score: f64,
}

impl Candidate {
    fn len(&self) -> usize {
        self.last - self.first + 1
    }
    /// True when `self` should be kept over an overlapping `other`.
    fn beats(&self, other: &Candidate) -> bool {
        match (self.exact, other.exact) {
            (true, false) => true,
            (false, true) => false,
            (true, true) => (self.len(), self.score) > (other.len(), other.score),
            (false, false) => (self.score, self.len()) > (other.score, other.len()),
        }
    }
}

fn codes(dm: &DoubleMetaphone, s: &str) -> Option<(String, String)> {
    if !s.chars().any(|c| c.is_alphabetic()) {
        return None;
    }
    let r = dm.double_metaphone(s);
    let (p, a) = (r.primary(), r.alternate());
    (!p.is_empty()).then_some((p, a))
}

fn sounds_alike(a: &(String, String), b: &(String, String)) -> bool {
    a.0 == b.0 || a.0 == b.1 || a.1 == b.0 || (!a.1.is_empty() && a.1 == b.1)
}

/// Rewrite `text` so words that match a keyterm use the keyterm's saved spelling.
pub fn apply(text: &str, keyterms: &[String]) -> String {
    let dm = DoubleMetaphone::new(Some(METAPHONE_LEN));
    let terms: Vec<Term> = keyterms
        .iter()
        .map(|t| t.trim())
        .filter_map(|t| {
            let key = squash(t);
            (key.chars().count() >= 2).then(|| Term {
                text: t,
                words: t.split_whitespace().count().max(1),
                codes: codes(&dm, &key),
                key,
            })
        })
        .collect();
    let tokens = tokenize(text);
    if terms.is_empty() || tokens.is_empty() {
        return text.to_string();
    }

    let mut cands = Vec::new();
    for first in 0..tokens.len() {
        for (ti, term) in terms.iter().enumerate() {
            let min_len = term.words.saturating_sub(1).max(1);
            let max_len = (term.words + 1).min(tokens.len() - first);
            let mut joined = String::new();
            for len in 1..=max_len {
                let last = first + len - 1;
                // A window may not span punctuation between its words ("work, bench").
                if len > 1 {
                    let prev = &tokens[last - 1];
                    let cur = &tokens[last];
                    if prev.core_end != prev.end || cur.start != cur.core_start {
                        break;
                    }
                }
                joined.push_str(&tokens[last].norm);
                if len < min_len {
                    continue;
                }
                if let Some(c) = score(&dm, term, &joined, &tokens[first..=last]) {
                    cands.push(Candidate { first, last, term: ti, exact: c.0, score: c.1 });
                }
            }
        }
    }

    // Greedy pick: best candidates first, skip anything overlapping a pick.
    let mut picked: Vec<Candidate> = Vec::new();
    let mut order = cands;
    order.sort_by(|a, b| {
        if a.beats(b) {
            std::cmp::Ordering::Less
        } else if b.beats(a) {
            std::cmp::Ordering::Greater
        } else {
            a.first.cmp(&b.first)
        }
    });
    for c in order {
        if picked.iter().all(|p| c.last < p.first || c.first > p.last) {
            picked.push(c);
        }
    }
    picked.sort_by_key(|c| c.first);

    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    for c in picked {
        let from = tokens[c.first].core_start;
        let to = tokens[c.last].core_end;
        out.push_str(&text[cursor..from]);
        out.push_str(terms[c.term].text);
        cursor = to;
    }
    out.push_str(&text[cursor..]);
    out
}

/// `(exact, score)` when `joined` (the squashed window) matches `term`.
fn score(dm: &DoubleMetaphone, term: &Term, joined: &str, window: &[Token]) -> Option<(bool, f64)> {
    if joined == term.key {
        return Some((true, 1.0));
    }
    if term.key.chars().count() < FUZZY_MIN_CHARS || window.iter().all(|t| is_stopword(&t.norm)) {
        return None;
    }
    let jw = jaro_winkler(joined, &term.key);
    if jw >= SPELLING_MIN {
        return Some((false, jw));
    }
    if jw >= SOUND_SPELLING_MIN {
        if let (Some(a), Some(b)) = (&term.codes, codes(dm, joined)) {
            if sounds_alike(a, &b) {
                return Some((false, jw));
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fix(text: &str, terms: &[&str]) -> String {
        apply(text, &terms.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn stopwords_are_sorted_for_binary_search() {
        assert!(STOPWORDS.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn no_terms_or_empty_text_is_identity() {
        assert_eq!(fix("hello there", &[]), "hello there");
        assert_eq!(fix("", &["Workbench"]), "");
    }

    #[test]
    fn joins_spaced_and_hyphenated_words() {
        assert_eq!(fix("open the work bench now", &["Workbench"]), "open the Workbench now");
        assert_eq!(fix("open work-bench.", &["Workbench"]), "open Workbench.");
        assert_eq!(fix("use nova 3 please", &["Nova-3"]), "use Nova-3 please");
    }

    #[test]
    fn splits_into_multi_word_term() {
        assert_eq!(fix("ask frontdoor about it", &["Front Door"]), "ask Front Door about it");
    }

    #[test]
    fn keeps_surrounding_punctuation() {
        assert_eq!(fix("(work bench), then", &["Workbench"]), "(Workbench), then");
        assert_eq!(fix("Hi \"deepgram\"!", &["Deepgram"]), "Hi \"Deepgram\"!");
    }

    #[test]
    fn does_not_span_internal_punctuation() {
        assert_eq!(fix("work, bench", &["Workbench"]), "work, bench");
    }

    #[test]
    fn fixes_misspelling_by_spelling_similarity() {
        assert_eq!(fix("deploy to kubernetis today", &["Kubernetes"]), "deploy to Kubernetes today");
        assert_eq!(fix("run parakeat locally", &["Parakeet"]), "run Parakeet locally");
    }

    #[test]
    fn fixes_by_sound() {
        assert_eq!(fix("ship it on cooper netties", &["Kubernetes"]), "ship it on Kubernetes");
        assert_eq!(fix("built with tauree", &["Tauri"]), "built with Tauri");
        assert_eq!(fix("push to jitlab", &["GitLab"]), "push to GitLab");
    }

    #[test]
    fn short_terms_only_get_exact_case_fixes() {
        assert_eq!(fix("call the api", &["API"]), "call the API");
        assert_eq!(fix("call the apo", &["API"]), "call the apo");
    }

    #[test]
    fn common_words_are_not_fuzzy_replaced() {
        assert_eq!(fix("we will start there", &["Stark"]), "we will start there");
        // An exact match of a common word is still a casing fix.
        assert_eq!(fix("ask work about it", &["Work"]), "ask Work about it");
    }

    #[test]
    fn unrelated_text_is_untouched() {
        let s = "Please summarise the meeting notes and send them to the team.";
        assert_eq!(fix(s, &["Workbench", "Kubernetes", "Deepgram", "Frontdoor"]), s);
    }

    #[test]
    fn longest_exact_match_wins_overlaps() {
        assert_eq!(fix("the work bench app", &["Work", "Workbench"]), "the Workbench app");
    }

    #[test]
    fn exact_beats_fuzzy() {
        assert_eq!(fix("deepgram rocks", &["Deepgrams", "Deepgram"]), "Deepgram rocks");
    }

    #[test]
    fn replaces_every_occurrence_and_keeps_whitespace() {
        assert_eq!(
            fix("work bench  and\nwork bench", &["Workbench"]),
            "Workbench  and\nWorkbench"
        );
    }

    #[test]
    fn handles_non_ascii() {
        assert_eq!(fix("café olé work bench", &["Workbench"]), "café olé Workbench");
    }
}
