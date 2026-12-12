//! Windows Credential Manager. Other platforms are unsupported and store nothing.

#[cfg(windows)]
mod imp {
    fn entry(id: &str) -> keyring::Result<keyring::Entry> {
        keyring::Entry::new("CloudPixel Beehive", id)
    }
    pub fn set(id: &str, secret: &str) -> Result<(), String> {
        entry(id).and_then(|e| e.set_password(secret)).map_err(|e| e.to_string())
    }
    pub fn get(id: &str) -> Option<String> {
        entry(id).and_then(|e| e.get_password()).ok()
    }
    pub fn delete(id: &str) {
        let _ = entry(id).and_then(|e| e.delete_credential());
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn set(_: &str, _: &str) -> Result<(), String> {
        Err("Saving passwords is only supported on Windows".into())
    }
    pub fn get(_: &str) -> Option<String> {
        None
    }
    pub fn delete(_: &str) {}
}

pub use imp::*;
