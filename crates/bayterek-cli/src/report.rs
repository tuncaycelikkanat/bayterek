//! User-facing text for scan results. Keep all of it here for translation.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fmt::Write;

use bayterek_core::{
    Confidence, Contents, Evidence, KnownWriter, Leftover, ScanError, ScanResult, SkipReason,
};
use bayterek_providers::ProviderError;

pub fn scan_result(result: &ScanResult) -> String {
    let mut text = String::new();
    if result.leftovers.is_empty() {
        text.push_str("No Flatpak leftovers found.\n");
    } else {
        text.push_str("Flatpak leftovers:\n");
        for leftover in &result.leftovers {
            push_leftover(&mut text, leftover);
        }
        text.push_str("\nNothing was changed. A leftover can still contain files you want.\n");
    }

    let mut skipped: BTreeMap<SkipReason, Vec<String>> = BTreeMap::new();
    for item in &result.skipped {
        skipped
            .entry(item.reason)
            .or_default()
            .push(printable(&item.name));
    }
    if !skipped.is_empty() {
        text.push_str("\nNot listed as leftovers:\n");
    }
    for (reason, names) in skipped {
        let _ = writeln!(text, "  {} ({}):", skip_reason(reason), names.len());
        for name in names {
            let _ = writeln!(text, "    {name}");
        }
    }
    text
}

fn push_leftover(text: &mut String, leftover: &Leftover) {
    let contents = &leftover.contents;
    let at_least = if contents.incomplete { "at least " } else { "" };
    let _ = writeln!(text, "\n  {}", printable(leftover.path.as_os_str()));
    let _ = writeln!(
        text,
        "    Size:       {at_least}{}",
        size(contents.total_bytes())
    );
    let _ = writeln!(text, "    Contents:   {}", content_kinds(contents));
    let _ = writeln!(
        text,
        "    Confidence: {}",
        match leftover.evidence.confidence() {
            Confidence::High => "high",
            Confidence::Guess => "guess",
        }
    );
    let _ = writeln!(
        text,
        "    Reason:     {}",
        match leftover.evidence {
            Evidence::FlatpakLaunchedButNotInstalled =>
                "the app was launched before, but is not installed now",
        }
    );
    if contents.user_data.files > 0 {
        text.push_str("    Warning:    may contain saves, profiles or keys\n");
    }
    if contents.incomplete {
        text.push_str("    Warning:    some of the contents could not be read\n");
    }
}

fn content_kinds(contents: &Contents) -> String {
    let kinds: Vec<_> = [
        ("cache", contents.cache),
        ("settings (may include profiles)", contents.config),
        ("user data", contents.user_data),
    ]
    .into_iter()
    .filter(|(_, usage)| usage.files > 0)
    .map(|(name, usage)| format!("{name} {}", size(usage.bytes)))
    .collect();
    if kinds.is_empty() {
        "no files".to_owned()
    } else {
        kinds.join(", ")
    }
}

fn skip_reason(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::Installed => "Installed",
        SkipReason::CreatedBy(KnownWriter::PlasmaBrowserIntegration) => {
            "Created by KDE's plasma-browser-integration, not by the app"
        }
        SkipReason::NoEvidence => "Unclear, no evidence of a removed app",
        SkipReason::Unreadable => "Could not be read",
    }
}

pub fn provider_error(error: &ProviderError) -> String {
    let reason = match error {
        ProviderError::CommandNotFound { command } => format!("'{command}' was not found"),
        ProviderError::CommandFailed { command, detail } => {
            format!("'{command}' reported a problem: {}", escape(detail))
        }
        ProviderError::UnexpectedOutput { command, line } => {
            format!("'{command}' printed an unexpected line: '{}'", escape(line))
        }
    };
    format!("cannot tell which apps are installed, so nothing was scanned: {reason}")
}

pub fn scan_error(error: &ScanError) -> String {
    match error {
        ScanError::NotADirectory(path) => format!(
            "{} is not a real directory; symbolic links are not followed",
            printable(path.as_os_str())
        ),
        ScanError::Io(path, error) => {
            format!("could not read {}: {error}", printable(path.as_os_str()))
        }
    }
}

fn printable(name: &OsStr) -> String {
    escape(&name.to_string_lossy())
}

/// Escapes control characters, so that a file name cannot control the terminal.
fn escape(text: &str) -> String {
    text.chars().fold(String::new(), |mut escaped, c| {
        if c.is_control() {
            escaped.extend(c.escape_default());
        } else {
            escaped.push(c);
        }
        escaped
    })
}

fn size(bytes: u64) -> String {
    const UNITS: [&str; 4] = ["KiB", "MiB", "GiB", "TiB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 0;
    // 1023.95 would be rounded to "1024.0".
    while value >= 1023.95 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1} {}", UNITS[unit])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_sizes() {
        for (bytes, expected) in [
            (0, "0 B"),
            (1023, "1023 B"),
            (1024, "1.0 KiB"),
            (1024 * 1024 - 1, "1.0 MiB"),
            (1536 * 1024 * 1024, "1.5 GiB"),
        ] {
            assert_eq!(size(bytes), expected);
        }
    }

    #[test]
    fn escapes_control_characters_only() {
        assert_eq!(escape("çöp\u{1b}[2J\n"), "çöp\\u{1b}[2J\\n");
    }
}
