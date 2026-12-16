//! Installing and removing files. Only files this installer wrote are ever deleted.
use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Seek};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use zip::ZipArchive;

pub const MANIFEST: &str = "install.json";
const PROVIDERS: &str = "backend/providers/";

#[derive(Serialize, Deserialize, Default)]
pub struct Manifest {
    pub version: String,
    pub components: Vec<String>,
    pub files: Vec<String>,
}

#[derive(Serialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub description: String,
    pub size: u64,
}

fn fail(context: &str, e: impl std::fmt::Display) -> String {
    format!("{context}: {e}")
}

/// Turns an archive entry into a relative path, refusing anything that could leave the folder.
fn relative(name: &str) -> Option<String> {
    let name = name.replace('\\', "/");
    let safe = !name.is_empty()
        && !name.contains(':')
        && Path::new(&name).components().all(|c| matches!(c, Component::Normal(_)));
    safe.then_some(name)
}

fn provider_of(path: &str) -> Option<&str> {
    path.strip_prefix(PROVIDERS)?.split('/').next()
}

pub fn providers<R: Read + Seek>(zip: &mut ZipArchive<R>) -> Result<Vec<Provider>, String> {
    let mut found = Vec::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| fail("The setup file is damaged", e))?;
        let Some(path) = relative(entry.name()) else { continue };
        if provider_of(&path).is_none() || !path.ends_with("/component.json") {
            continue;
        }
        let mut text = String::new();
        entry.read_to_string(&mut text).map_err(|e| fail("The setup file is damaged", e))?;
        let json: serde_json::Value = serde_json::from_str(&text).map_err(|e| fail("The setup file is damaged", e))?;
        let get = |key: &str| json[key].as_str().unwrap_or_default().to_owned();
        found.push(Provider { id: get("id"), name: get("name"), description: get("description"), size: json["size"].as_u64().unwrap_or(0) });
    }
    Ok(found)
}

pub fn read_manifest(dir: &Path) -> Option<Manifest> {
    serde_json::from_str(&fs::read_to_string(dir.join(MANIFEST)).ok()?).ok()
}

/// A folder is usable when it is new, empty, or already holds Beehive.
pub fn check_folder(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() || dir.parent().is_none() {
        return Err("Choose a folder such as C:\\Apps\\Beehive, not a whole drive".into());
    }
    if dir.exists() && read_manifest(dir).is_none() {
        let empty = fs::read_dir(dir).map_err(|e| fail("That folder cannot be opened", e))?.next().is_none();
        if !empty {
            return Err("That folder already has other files in it. Choose an empty one.".into());
        }
    }
    Ok(())
}

pub fn install<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
    dir: &Path,
    version: &str,
    components: &[String],
    mut progress: impl FnMut(usize, usize),
) -> Result<Manifest, String> {
    check_folder(dir)?;
    let available: Vec<String> = providers(zip)?.into_iter().map(|p| p.id).collect();
    if components.is_empty() || !components.iter().all(|c| available.contains(c)) {
        return Err("Choose at least one database".into());
    }
    let wanted = |path: &str| provider_of(path).is_none_or(|id| components.iter().any(|c| c == id));
    let mut files = Vec::new();
    for i in 0..zip.len() {
        let entry = zip.by_index_raw(i).map_err(|e| fail("The setup file is damaged", e))?;
        if entry.is_dir() || entry.name().ends_with('\\') {
            continue;
        }
        let path = relative(entry.name()).ok_or("The setup file contains an unsafe path")?;
        if wanted(&path) {
            files.push((i, path));
        }
    }
    let previous = read_manifest(dir).unwrap_or_default();
    fs::create_dir_all(dir).map_err(|e| fail("The folder could not be created", e))?;

    // The manifest goes first, so that an interrupted installation can still be repaired or removed.
    let names: BTreeSet<String> = files.iter().map(|f| f.1.clone()).chain(previous.files.iter().cloned()).collect();
    let mut manifest = Manifest { version: version.into(), components: components.to_vec(), files: names.into_iter().collect() };
    write_manifest(dir, &manifest)?;

    for (done, (index, path)) in files.iter().enumerate() {
        let mut entry = zip.by_index(*index).map_err(|e| fail("The setup file is damaged", e))?;
        let target = dir.join(path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| fail("A folder could not be created", e))?;
        }
        let mut out = fs::File::create(&target).map_err(|e| fail(&format!("{path} could not be written. Close Beehive and try again"), e))?;
        std::io::copy(&mut entry, &mut out).map_err(|e| fail(&format!("{path} could not be written"), e))?;
        progress(done + 1, files.len());
    }
    // Remove what an earlier version or selection left behind.
    let kept: BTreeSet<&str> = files.iter().map(|f| f.1.as_str()).collect();
    remove_files(dir, previous.files.iter().filter(|f| !kept.contains(f.as_str())));
    manifest.files = kept.iter().map(|s| s.to_string()).collect();
    write_manifest(dir, &manifest)?;
    Ok(manifest)
}

fn write_manifest(dir: &Path, manifest: &Manifest) -> Result<(), String> {
    let text = serde_json::to_string_pretty(manifest).map_err(|e| fail("Setup", e))?;
    fs::write(dir.join(MANIFEST), text).map_err(|e| fail("The folder is not writable", e))
}

fn remove_files<'a>(dir: &Path, files: impl Iterator<Item = &'a String>) {
    let mut folders: BTreeSet<PathBuf> = BTreeSet::new();
    for name in files {
        // The manifest is a file on disk and could have been edited.
        let Some(path) = relative(name) else { continue };
        let target = dir.join(path);
        let _ = fs::remove_file(&target);
        folders.extend(target.ancestors().skip(1).take_while(|a| *a != dir).map(Path::to_path_buf));
    }
    // Deepest first; only empty folders can be removed.
    for folder in folders.iter().rev() {
        let _ = fs::remove_dir(folder);
    }
}

pub fn uninstall(dir: &Path) -> Result<(), String> {
    let manifest = read_manifest(dir).ok_or("Beehive is not installed in this folder")?;
    let app = dir.join("Beehive.exe");
    if app.exists() {
        fs::OpenOptions::new().write(true).open(&app).map_err(|_| "Close Beehive and try again".to_string())?;
    }
    remove_files(dir, manifest.files.iter());
    let _ = fs::remove_file(dir.join(MANIFEST));
    let _ = fs::remove_dir(dir);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    fn archive(entries: &[(&str, &str)]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body) in entries {
            writer.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(body.as_bytes()).unwrap();
        }
        ZipArchive::new(writer.finish().unwrap()).unwrap()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("beehive-setup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    const FILES: &[(&str, &str)] = &[
        ("Beehive.exe", "app"),
        ("backend/providers/sqlite/component.json", r#"{"id":"sqlite","name":"SQLite","size":3}"#),
        ("backend/providers/sqlite/index.cjs", "a"),
        ("backend\\providers\\mysql\\component.json", r#"{"id":"mysql","name":"MySQL"}"#),
    ];

    #[test]
    fn installs_the_selection_updates_it_and_removes_only_its_own_files() {
        let dir = scratch("cycle");
        let both = ["sqlite".to_string(), "mysql".to_string()];
        assert_eq!(providers(&mut archive(FILES)).unwrap().len(), 2);
        install(&mut archive(FILES), &dir, "1.0.0", &both, |_, _| {}).unwrap();
        assert!(dir.join("backend/providers/mysql/component.json").exists());

        install(&mut archive(FILES), &dir, "1.0.1", &both[..1], |_, _| {}).unwrap();
        assert!(!dir.join("backend/providers/mysql").exists());
        assert_eq!(read_manifest(&dir).unwrap().version, "1.0.1");

        fs::write(dir.join("my-notes.txt"), "keep").unwrap();
        uninstall(&dir).unwrap();
        assert!(dir.join("my-notes.txt").exists());
        assert!(!dir.join("Beehive.exe").exists() && !dir.join("backend").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn refuses_other_folders_unsafe_paths_and_empty_choices() {
        let dir = scratch("refuse");
        let one = ["sqlite".to_string()];
        assert!(install(&mut archive(FILES), &dir, "1", &[], |_, _| {}).is_err());
        assert!(install(&mut archive(&[("../evil", "x"), FILES[1]]), &dir, "1", &one, |_, _| {}).is_err());
        assert!(check_folder(Path::new("/")).is_err());
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("someone-elses.txt"), "x").unwrap();
        assert!(install(&mut archive(FILES), &dir, "1", &one, |_, _| {}).is_err());
        assert!(uninstall(&dir).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
