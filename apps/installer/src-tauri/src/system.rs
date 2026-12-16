//! Windows shortcuts and the entry in "Installed apps". Everything is per user, so no administrator rights.
use std::path::{Path, PathBuf};

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\CloudPixel.Beehive";
    const NO_WINDOW: u32 = 0x0800_0000;
    const LINK: &str = "Beehive Database Management.lnk";

    fn env(name: &str) -> PathBuf {
        PathBuf::from(std::env::var_os(name).unwrap_or_default())
    }

    pub fn default_folder() -> PathBuf {
        env("LOCALAPPDATA").join(r"Programs\Beehive")
    }
    pub fn data_folder() -> PathBuf {
        env("APPDATA").join("com.cloudpixel.beehive")
    }
    pub fn installed_folder() -> Option<PathBuf> {
        let key = RegKey::predef(HKEY_CURRENT_USER).open_subkey(KEY).ok()?;
        key.get_value::<String, _>("InstallLocation").ok().map(PathBuf::from)
    }

    fn start_menu() -> PathBuf {
        env("APPDATA").join(r"Microsoft\Windows\Start Menu\Programs").join(LINK)
    }

    fn shortcut(link: &str, target: &Path) -> Result<(), String> {
        // Paths travel as environment variables, so no character in them is ever read as script.
        let script = "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:BH_LINK); \
                      $s.TargetPath = $env:BH_TARGET; $s.WorkingDirectory = Split-Path $env:BH_TARGET; $s.Save()";
        let script = if link == "desktop" {
            format!("$env:BH_LINK = Join-Path ([Environment]::GetFolderPath('Desktop')) '{LINK}'; {script}")
        } else {
            script.to_string()
        };
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .env("BH_LINK", start_menu())
            .env("BH_TARGET", target)
            .creation_flags(NO_WINDOW)
            .status()
            .map_err(|e| e.to_string())?;
        status.success().then_some(()).ok_or_else(|| "A shortcut could not be created".to_string())
    }

    pub fn register(dir: &Path, version: &str, desktop: bool) -> Result<(), String> {
        let uninstaller = dir.join("uninstall.exe");
        std::fs::copy(std::env::current_exe().map_err(|e| e.to_string())?, &uninstaller).map_err(|e| e.to_string())?;
        let app = dir.join("Beehive.exe");
        shortcut("menu", &app)?;
        if desktop {
            shortcut("desktop", &app)?;
        }
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(KEY).map_err(|e| e.to_string())?;
        let set = |name: &str, value: String| key.set_value(name, &value).map_err(|e| e.to_string());
        set("DisplayName", "Beehive Database Management".into())?;
        set("DisplayVersion", version.into())?;
        set("Publisher", "CloudPixel".into())?;
        set("InstallLocation", dir.display().to_string())?;
        set("DisplayIcon", app.display().to_string())?;
        set("UninstallString", format!("\"{}\" --uninstall", uninstaller.display()))?;
        set("QuietUninstallString", format!("\"{}\" --uninstall --silent", uninstaller.display()))?;
        for flag in ["NoModify", "NoRepair"] {
            key.set_value(flag, &1u32).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn unregister() {
        let _ = std::fs::remove_file(start_menu());
        let script = format!("Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) '{LINK}') -ErrorAction SilentlyContinue");
        let _ = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &script]).creation_flags(NO_WINDOW).status();
        let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(KEY);
    }

    /// A running program cannot delete itself, so a hidden shell does it a moment after we exit.
    pub fn remove_self(dir: &Path) {
        let Ok(exe) = std::env::current_exe() else { return };
        if exe.parent() != Some(dir) {
            return;
        }
        let command = format!("/d /c \"ping -n 3 127.0.0.1 >nul & del /f /q \"{}\" & rmdir \"{}\"\"", exe.display(), dir.display());
        let _ = Command::new("cmd.exe").raw_arg(command).current_dir(env("TEMP")).creation_flags(NO_WINDOW).spawn();
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn default_folder() -> PathBuf {
        PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Beehive")
    }
    pub fn data_folder() -> PathBuf {
        default_folder().join("data")
    }
    pub fn installed_folder() -> Option<PathBuf> {
        None
    }
    pub fn register(_: &Path, _: &str, _: bool) -> Result<(), String> {
        Ok(())
    }
    pub fn unregister() {}
    pub fn remove_self(_: &Path) {}
}

pub use imp::*;
