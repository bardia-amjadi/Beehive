use std::{env, fs, path::PathBuf};

fn main() {
    // The release build places the application here; development builds get an empty payload.
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR")).join("payload.zip");
    println!("cargo:rerun-if-changed=payload.zip");
    if fs::copy("payload.zip", &out).is_err() {
        fs::write(&out, b"PK\x05\x06\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0").expect("empty payload");
    }
    tauri_build::build()
}
