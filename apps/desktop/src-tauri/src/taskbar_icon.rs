use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use windows::core::{Interface, Result, HSTRING};
use windows::Win32::Foundation::HWND;
use windows::Win32::Storage::EnhancedStorage::{
    PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchIconResource,
};
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
};
use windows::Win32::UI::Shell::PropertiesSystem::{
    IPropertyStore, PSCoerceToCanonicalValue, SHGetPropertyStoreForWindow,
};
use windows::Win32::UI::Shell::{
    FOLDERID_UserPinned, IShellLinkW, IsUserAnAdmin, SHChangeNotify, SHGetKnownFolderPath,
    ShellLink, KF_FLAG_DEFAULT, SHCNE_UPDATEITEM, SHCNF_PATHW, SLGP_RAWPATH,
};

// The taskbar groups running windows by AppUserModelID. Its icon is separate
// from WM_GETICON, which Explorer uses for the window thumbnail.
pub fn set_group_icon(hwnd: HWND, icon: &Path, app_id: &str) -> Result<()> {
    let resource = format!("{},0", icon.display());
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd)?;
        // The shell reads the relaunch properties when the window gets its ID.
        for (key, text) in [
            (PKEY_AppUserModel_RelaunchIconResource, resource.as_str()),
            (PKEY_AppUserModel_ID, app_id),
        ] {
            let mut value = PROPVARIANT::from(text);
            PSCoerceToCanonicalValue(&key, &mut value)?;
            store.SetValue(&key, &value)?;
        }
        store.Commit()
    }
}

pub fn clear_group_icon(hwnd: HWND) -> Result<()> {
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(hwnd)?;
        let empty = PROPVARIANT::default();
        store.SetValue(&PKEY_AppUserModel_ID, &empty)?;
        store.SetValue(&PKEY_AppUserModel_RelaunchIconResource, &empty)?;
        store.Commit()
    }
}

// Explorer keeps an independent icon for an existing taskbar pin. Give the
// pin the new artwork's own cache key; leave its target and AppUserModelID intact.
pub fn refresh() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else { return };
    let icon = dir.join("icons/cirvo-loop.ico");
    if !icon.is_file() {
        return;
    }
    unsafe {
        // The pin belongs to the interactive user. Never edit a user-writable
        // link with an elevated token (including a launch from an installer).
        if IsUserAnAdmin().as_bool() || CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return;
        }
        if let Ok(folder) = SHGetKnownFolderPath(&FOLDERID_UserPinned, KF_FLAG_DEFAULT, None) {
            let pin =
                PathBuf::from(OsString::from_wide(folder.as_wide())).join("TaskBar/Cirvo.lnk");
            CoTaskMemFree(Some(folder.0.cast()));
            if pin.is_file() {
                let _ = refresh_link(&pin, &exe, &icon);
            }
        }
        CoUninitialize();
    }
}

fn buffer_path(buffer: &[u16]) -> PathBuf {
    let len = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    OsString::from_wide(&buffer[..len]).into()
}

unsafe fn refresh_link(pin: &Path, exe: &Path, icon: &Path) -> Result<bool> {
    let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
    let file: IPersistFile = link.cast()?;
    let name = HSTRING::from(pin.as_os_str());
    file.Load(&name, STGM_READWRITE)?;
    let mut buffer = vec![0u16; 32768];
    link.GetPath(&mut buffer, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)?;
    // Compare the stored strings. Resolving a user-supplied icon or target
    // could contact a disconnected drive or a network share during startup.
    if !buffer_path(&buffer)
        .as_os_str()
        .eq_ignore_ascii_case(exe.as_os_str())
    {
        return Ok(false);
    }
    buffer.fill(0);
    let mut index = 0;
    link.GetIconLocation(&mut buffer, &mut index)?;
    let previous = buffer_path(&buffer);
    if index != 0
        || (!previous.as_os_str().is_empty()
            && !previous.as_os_str().eq_ignore_ascii_case(exe.as_os_str()))
    {
        return Ok(false); // Includes a custom icon or an already migrated pin.
    }
    link.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)?;
    file.Save(&name, true)?;
    SHChangeNotify(
        SHCNE_UPDATEITEM,
        SHCNF_PATHW,
        Some(name.as_ptr().cast()),
        None,
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs, time::SystemTime};
    use windows::Win32::System::Com::STGM_READ;

    #[test]
    fn existing_shortcut_gets_new_icon_once_and_keeps_its_arguments() {
        let exe = env::current_exe().unwrap();
        let stamp = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("cirvo-shortcut-{}-{stamp}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let pin = dir.join("Cirvo.lnk");
        let icon = dir.join("cirvo-loop.ico");
        fs::write(&icon, include_bytes!("../icons/icon.ico")).unwrap();
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            {
                let link: IShellLinkW =
                    CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
                link.SetPath(&HSTRING::from(exe.as_os_str())).unwrap();
                link.SetArguments(&HSTRING::from("--test")).unwrap();
                let file: IPersistFile = link.cast().unwrap();
                let name = HSTRING::from(pin.as_os_str());
                file.Save(&name, true).unwrap();
                assert!(!refresh_link(&pin, &icon, &icon).unwrap()); // another application
                assert!(refresh_link(&pin, &exe, &icon).unwrap());
                assert!(!refresh_link(&pin, &exe, &icon).unwrap());
                file.Load(&name, STGM_READ).unwrap();
                let mut buf = vec![0u16; 32768];
                let mut index = -1;
                link.GetIconLocation(&mut buf, &mut index).unwrap();
                assert_eq!((buffer_path(&buf), index), (icon.clone(), 0));
                link.GetArguments(&mut buf).unwrap();
                assert_eq!(buffer_path(&buf).as_os_str(), "--test");
                link.SetIconLocation(&HSTRING::from("custom.ico"), 1)
                    .unwrap();
                file.Save(&name, true).unwrap();
                assert!(!refresh_link(&pin, &exe, &icon).unwrap());
            }
            CoUninitialize();
        }
        fs::remove_file(pin).unwrap();
        fs::remove_file(icon).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
