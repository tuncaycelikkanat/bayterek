//! Refuses to run with root privileges.

use std::fmt;
use std::fs;

const STATUS_PATH: &str = "/proc/self/status";

#[derive(Debug, PartialEq, Eq)]
pub enum PrivilegeError {
    Root,
    /// The user could not be determined, so running is not known to be safe.
    Unknown,
}

impl fmt::Display for PrivilegeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Root => f.write_str("refusing to run as root; run it as your normal user"),
            Self::Unknown => write!(
                f,
                "refusing to run: could not read the current user from {STATUS_PATH}"
            ),
        }
    }
}

pub fn refuse_root() -> Result<(), PrivilegeError> {
    let status = fs::read_to_string(STATUS_PATH).map_err(|_| PrivilegeError::Unknown)?;
    check_status(&status)
}

/// Checks the `Uid:` line, which lists the real, effective, saved and
/// filesystem user IDs. Any of them being 0 means root privileges are in reach.
fn check_status(status: &str) -> Result<(), PrivilegeError> {
    let ids = status
        .lines()
        .find_map(|line| line.strip_prefix("Uid:"))
        .ok_or(PrivilegeError::Unknown)?
        .split_whitespace()
        .map(str::parse)
        .collect::<Result<Vec<u32>, _>>()
        .map_err(|_| PrivilegeError::Unknown)?;

    if ids.len() != 4 {
        return Err(PrivilegeError::Unknown);
    }
    if ids.contains(&0) {
        return Err(PrivilegeError::Root);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_normal_user() {
        let status = "Name:\tbayterek\nUid:\t1000\t1000\t1000\t1000\nGid:\t0\t0\t0\t0\n";
        assert_eq!(check_status(status), Ok(()));
    }

    #[test]
    fn refuses_root_in_any_position() {
        for ids in ["0 0 0 0", "0 1 1 1", "1 0 1 1", "1 1 0 1", "1 1 1 0"] {
            let status = format!("Uid:\t{ids}\n");
            assert_eq!(check_status(&status), Err(PrivilegeError::Root), "{ids}");
        }
    }

    #[test]
    fn refuses_when_user_is_unknown() {
        for status in [
            "",
            "Name:\tx\n",
            "Uid:\n",
            "Uid:\t1000\n",
            "Uid:\ta b c d\n",
        ] {
            assert_eq!(
                check_status(status),
                Err(PrivilegeError::Unknown),
                "{status:?}"
            );
        }
    }
}
