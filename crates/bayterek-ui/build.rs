use std::path::Path;

const SCRIPT: &str = "web/js/main.js";

fn main() {
    println!("cargo::rerun-if-changed=web");
    if !Path::new(SCRIPT).exists() {
        println!(
            "cargo::error={SCRIPT} is missing. Run 'npm ci && npm run build' in \
             crates/bayterek-ui/frontend first."
        );
        return;
    }
    tauri_build::build();
}
