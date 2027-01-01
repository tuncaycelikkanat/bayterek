//! Reads installed and removed packages from pacman.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::{PackageProvider, ProviderError, command};

const COMMAND: &str = "pacman";
const CONFIG_COMMAND: &str = "pacman-conf";
/// `pacman -T` exits with this code when some packages are not satisfied.
const UNSATISFIED: i32 = 127;

pub struct Pacman;

/// A file or directory that an installed package owns.
#[derive(Debug, PartialEq, Eq)]
pub struct OwnedPath {
    pub package: String,
    pub path: PathBuf,
    pub directory: bool,
}

impl PackageProvider for Pacman {
    fn installed(&self) -> Result<BTreeSet<String>, ProviderError> {
        let output = command::run(COMMAND, &["-Qq"])?;
        let packages = parse_list(&command::output_text(COMMAND, &output)?)?;
        if packages.is_empty() {
            // pacman itself is a package, so the list is never really empty.
            return Err(command::failed(COMMAND, "no installed packages".to_owned()));
        }
        Ok(packages)
    }
}

impl Pacman {
    /// Everything that installed packages own directly inside `directories`.
    pub fn owned(&self, directories: &[&str]) -> Result<Vec<OwnedPath>, ProviderError> {
        let output = command::run(COMMAND, &["-Ql"])?;
        let text = command::output_text(COMMAND, &output)?;
        Ok(parse_owned(&text, directories))
    }

    /// Packages in the repositories. A system without synchronized repositories
    /// has none.
    pub fn available(&self) -> Result<BTreeSet<String>, ProviderError> {
        let output = command::run(COMMAND, &["-Slq"])?;
        parse_list(&command::output_text(COMMAND, &output)?)
    }

    /// Packages that the log says were removed and that are not installed now,
    /// with the time of their latest removal. The log can be short or rotated,
    /// so packages may be missing here.
    pub fn removed(
        &self,
        installed: &BTreeSet<String>,
    ) -> Result<BTreeMap<String, SystemTime>, ProviderError> {
        let output = command::run(CONFIG_COMMAND, &["LogFile"])?;
        let path = PathBuf::from(command::output_text(CONFIG_COMMAND, &output)?.trim_end());
        let log = fs::read(&path).map_err(|error| ProviderError::FileUnreadable {
            path,
            detail: error.to_string(),
        })?;

        let mut removed = parse_log(&String::from_utf8_lossy(&log), SystemTime::now());
        removed.retain(|name, _| !installed.contains(name));
        Ok(removed)
    }

    /// Those of `names` that an installed package provides, and all names that
    /// installed packages replace. `installed` is the number of packages.
    pub fn provided(
        &self,
        names: &BTreeSet<String>,
        installed: usize,
    ) -> Result<BTreeSet<String>, ProviderError> {
        if names.is_empty() {
            return Ok(BTreeSet::new());
        }
        let mut provided = satisfied(names)?;
        provided.extend(replaced(installed)?);
        Ok(provided)
    }
}

fn satisfied(names: &BTreeSet<String>) -> Result<BTreeSet<String>, ProviderError> {
    let mut args = vec!["-T"];
    args.extend(names.iter().map(String::as_str));
    let output = command::run(COMMAND, &args)?;
    let text = command::output_text_with_codes(COMMAND, &output, &[0, UNSATISFIED])?;
    let missing = parse_list(&text)?;
    Ok(names.difference(&missing).cloned().collect())
}

/// Names in the `Replaces` field of all installed packages. `pacman -T` does
/// not look at this field.
fn replaced(installed: usize) -> Result<BTreeSet<String>, ProviderError> {
    let output = command::run(COMMAND, &["-Qi"])?;
    let (names, fields) = parse_replaces(&command::output_text(COMMAND, &output)?);
    // Every package has the field, so fewer fields mean unknown output.
    if fields < installed {
        return Err(command::failed(
            COMMAND,
            format!("found 'Replaces' for {fields} of {installed} packages"),
        ));
    }
    Ok(names)
}

/// Returns the replaced names and the number of `Replaces` fields.
fn parse_replaces(text: &str) -> (BTreeSet<String>, usize) {
    let mut names = BTreeSet::new();
    let mut fields = 0;
    let mut in_field = false;
    for line in text.lines() {
        // Long values can continue on lines that start with a space.
        let values = if line.starts_with(' ') {
            line
        } else {
            let (field, values) = line.split_once(':').unwrap_or((line, ""));
            in_field = field.trim_end() == "Replaces";
            fields += usize::from(in_field);
            values
        };
        if in_field {
            // Entries can have a version: atk<=2.38.0-2
            names.extend(
                values
                    .split_whitespace()
                    .filter_map(|entry| entry.split(['<', '>', '=']).next())
                    .filter(|name| is_package_name(name) && *name != "None")
                    .map(str::to_owned),
            );
        }
    }
    (names, fields)
}

fn parse_list(text: &str) -> Result<BTreeSet<String>, ProviderError> {
    text.lines()
        .map(|line| {
            if is_package_name(line) {
                Ok(line.to_owned())
            } else {
                Err(ProviderError::UnexpectedOutput {
                    command: COMMAND.to_owned(),
                    line: line.to_owned(),
                })
            }
        })
        .collect()
}

/// Reads lines like `zip /usr/bin/zip`. Directories end with a slash. Lines that
/// we do not understand are not evidence, so they are ignored.
fn parse_owned(text: &str, directories: &[&str]) -> Vec<OwnedPath> {
    text.lines()
        .filter_map(|line| {
            let (package, path) = line.split_once(' ')?;
            let file = path.strip_suffix('/').unwrap_or(path);
            let (parent, _) = file.rsplit_once('/')?;
            if !directories.contains(&parent) || !is_package_name(package) {
                return None;
            }
            Some(OwnedPath {
                package: package.to_owned(),
                path: Path::new(file).to_owned(),
                directory: path.ends_with('/'),
            })
        })
        .collect()
}

fn is_package_name(text: &str) -> bool {
    !text.is_empty()
        && !text.starts_with(['-', '.'])
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '@' | '.' | '_' | '+' | '-'))
}

/// Finds lines like `[2026-12-10T14:43:35+0300] [ALPM] removed zip (3.0-14)`.
/// Lines that we do not understand are not evidence, so they are ignored. So are
/// removals after `now`: the clock was wrong, and no file could be newer.
fn parse_log(text: &str, now: SystemTime) -> BTreeMap<String, SystemTime> {
    let mut removed: BTreeMap<String, SystemTime> = BTreeMap::new();
    for line in text.lines() {
        let Some((time, name)) = parse_removal(line) else {
            continue;
        };
        if time > now {
            continue;
        }
        let latest = removed.entry(name.to_owned()).or_insert(time);
        *latest = time.max(*latest);
    }
    removed
}

fn parse_removal(line: &str) -> Option<(SystemTime, &str)> {
    let (time, rest) = line.strip_prefix('[')?.split_once("] [ALPM] removed ")?;
    let (name, version) = rest.split_once(' ')?;
    if !is_package_name(name) || !version.starts_with('(') || !version.ends_with(')') {
        return None;
    }
    Some((parse_time(time)?, name))
}

/// Parses `YYYY-MM-DDTHH:MM:SS+HHMM`, the format that pacman writes.
fn parse_time(text: &str) -> Option<SystemTime> {
    let bytes = text.as_bytes();
    let separators = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')];
    if !text.is_ascii() || bytes.len() != 24 || separators.iter().any(|&(i, c)| bytes[i] != c) {
        return None;
    }
    let number = |from: usize, to: usize| -> Option<i64> {
        let digits = &text[from..to];
        digits
            .bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| digits.parse().ok())?
    };
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    let offset = number(20, 22)? * 3600 + number(22, 24)? * 60;
    let offset = match bytes[19] {
        b'+' => offset,
        b'-' => -offset,
        _ => return None,
    };
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    let seconds = days_since_epoch(year, month, day) * 86400 + hour * 3600 + minute * 60 + second;
    let seconds = u64::try_from(seconds - offset).ok()?;
    Some(SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
}

/// Days from 1970-01-01 in the Gregorian calendar. Years start in March here,
/// so that the leap day is the last day of the year.
fn days_since_epoch(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let month = (month + 9) % 12;
    let day_of_year = (153 * month + 2) / 5 + day - 1;
    365 * year + year / 4 - year / 100 + year / 400 + day_of_year - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(seconds: u64) -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)
    }

    #[test]
    fn parses_times() {
        for (text, seconds) in [
            ("1970-01-01T00:00:00+0000", 0),
            ("2000-02-29T12:00:00+0000", 951_825_600),
            ("2026-12-10T14:43:35+0300", 1_796_903_015),
            ("2026-12-10T06:13:35-0530", 1_796_903_015),
        ] {
            assert_eq!(parse_time(text), Some(at(seconds)), "{text}");
        }
    }

    #[test]
    fn rejects_other_times() {
        for text in [
            "",
            "2026-12-10 14:43",
            "2026-12-10T14:43:35Z",
            "2026-13-10T14:43:35+0300",
            "2026-12-10T14:43:35 0300",
            "2026-12-1xT14:43:35+0300",
            "2026-12-10T14:43:35+03é",
        ] {
            assert_eq!(parse_time(text), None, "{text}");
        }
    }

    #[test]
    fn log_keeps_the_latest_removal_and_ignores_the_rest() {
        let log = "\
[1970-01-01T00:00:10+0000] [ALPM] removed zip (3.0-14)
[1970-01-01T00:00:05+0000] [ALPM] removed zip (3.0-13)
[1970-01-01T00:01:00+0000] [ALPM] removed zip (3.0-15)
[1970-01-01T00:00:01+0000] [ALPM] installed foo (1-1)
[1970-01-01T00:00:01+0000] [ALPM-SCRIPTLET] removed bar (1-1)
[1970-01-01T00:00:01+0000] [PACMAN] Running 'pacman -R baz'
[1970-01-01 00:00] [ALPM] removed old (1-1)
[1970-01-01T00:00:01+0000] [ALPM] removed --bad (1-1)
[1970-01-01T00:00:01+0000] [ALPM] removed cut";
        let removed = BTreeMap::from([("zip".to_owned(), at(10))]);
        assert_eq!(parse_log(log, at(30)), removed);
    }

    #[test]
    fn reads_replaced_names() {
        let text = "\
Name            : a
Provides        : x
Replaces        : old  atk<=2.38.0-2
                  wrapped>1
Installed Size  : 1 KiB

Name            : b
Replaces        : None
";
        let (names, fields) = parse_replaces(text);
        assert_eq!(
            names.into_iter().collect::<Vec<_>>(),
            ["atk", "old", "wrapped"]
        );
        assert_eq!(fields, 2);
    }

    #[test]
    fn owned_paths_are_direct_entries_of_the_directories() {
        let text = "\
a /usr/share/
a /usr/share/a b/
a /usr/share/a b/file
a /usr/share/file
a /usr/bin/a
/usr/share/x
-b /usr/share/b
";
        let owned = |path: &str, directory| OwnedPath {
            package: "a".to_owned(),
            path: path.into(),
            directory,
        };
        assert_eq!(
            parse_owned(text, &["/usr/share", "/opt"]),
            [
                owned("/usr/share/a b", true),
                owned("/usr/share/file", false)
            ]
        );
    }

    #[test]
    fn list_rejects_unknown_lines() {
        assert_eq!(parse_list("a\nlib32-b++\n").unwrap().len(), 2);
        for text in ["a 1-1\n", "a\n\n", "-a\n"] {
            assert!(parse_list(text).is_err(), "{text:?}");
        }
    }
}
