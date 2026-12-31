//! Runs the real binary. These tests must run as a normal user.

use std::process::{Command, Output};

fn bayterek(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_bayterek"))
        .args(args)
        .output()
        .expect("bayterek should start")
}

#[test]
fn prints_version() {
    let output = bayterek(&["--version"]);
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        format!("bayterek {}\n", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn rejects_missing_and_unknown_arguments() {
    for args in [&[][..], &["--unknown"], &["--version", "extra"]] {
        let output = bayterek(args);
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
    }
}
