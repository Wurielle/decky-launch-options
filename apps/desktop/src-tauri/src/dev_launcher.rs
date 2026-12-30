//! Only compiled for Linux development. GNOME gets a Wayland window's
//! title and icon from its desktop entry, not from GTK's window icon.
use gtk::glib;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::Path,
};

const MARKER: &str = "# Launch Options dev v1 ";

fn header(body: &str) -> String {
    use std::fmt::Write;
    let mut stamp = MARKER.to_owned();
    for byte in Sha256::digest(body.as_bytes()) {
        write!(&mut stamp, "{byte:02x}").unwrap();
    }
    stamp
}

pub fn register(id: &str) -> io::Result<()> {
    install(
        &glib::user_data_dir().join("applications"),
        id,
        &std::env::current_exe()?,
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/128x128.png"),
    )
}

fn install(dir: &Path, id: &str, executable: &Path, icon: &Path) -> io::Result<()> {
    let path = dir.join(format!("{id}.desktop"));
    let entry = glib::KeyFile::new();
    let group = "Desktop Entry";
    let utf8 = |p: &Path| {
        p.to_str()
            .map(str::to_owned)
            .ok_or_else(|| io::Error::other("Non-UTF-8 launcher path"))
    };
    let exe = utf8(executable)?;
    let command = crate::desktop::quote_exec(&exe);
    entry.set_string(group, "Type", "Application");
    entry.set_string(group, "Name", "Launch Options");
    entry.set_string(group, "Exec", &command);
    entry.set_string(group, "TryExec", &exe);
    entry.set_string(group, "Icon", &utf8(icon)?);
    entry.set_string(group, "StartupWMClass", id);
    entry.set_boolean(group, "StartupNotify", true);
    entry.set_boolean(group, "NoDisplay", true);
    let body = entry.to_data();
    let generated = format!("{}\n{body}", header(&body));

    // Update moved checkouts or target directories only while the generated
    // entry is unmodified. Never follow a link or replace a user's launcher.
    let replace = match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => {
            let previous = fs::read_to_string(&path)?;
            if previous == generated {
                return Ok(());
            }
            if !previous
                .split_once('\n')
                .is_some_and(|(stamp, data)| stamp == header(data))
            {
                return Err(io::Error::other(format!("Preserving {}", path.display())));
            }
            true
        }
        Ok(_) => return Err(io::Error::other(format!("Preserving {}", path.display()))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => false,
        Err(e) => return Err(e),
    };
    fs::create_dir_all(dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(generated.as_bytes())?;
    if replace {
        tmp.persist(path)?;
    } else {
        tmp.persist_noclobber(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn refreshes_only_unedited_dev_entries_when_paths_change() {
        let home = tempfile::tempdir().unwrap();
        let applications = home.path().join("applications");
        let desktop = applications.join(format!("{}.desktop", crate::DESKTOP_ID));
        let icon = home.path().join("project path/icons/128x128.png");
        let exe = home.path().join("custom target/launch-options");
        let register = |exe: &Path| install(&applications, crate::DESKTOP_ID, exe, &icon);
        register(&exe).unwrap();
        let moved = home.path().join("new target/launch-options");
        register(&moved).unwrap();
        let entry = glib::KeyFile::new();
        entry
            .load_from_file(&desktop, glib::KeyFileFlags::NONE)
            .unwrap();
        let value = |key| entry.string("Desktop Entry", key).unwrap().to_string();
        assert_eq!(value("Name"), "Launch Options");
        assert_eq!(value("Exec"), format!("\"{}\"", moved.display()));
        assert_eq!(value("TryExec"), moved.to_str().unwrap());
        assert_eq!(value("Icon"), icon.to_str().unwrap());
        assert_eq!(value("StartupWMClass"), crate::DESKTOP_ID);
        assert!(entry.boolean("Desktop Entry", "StartupNotify").unwrap());
        assert!(entry.boolean("Desktop Entry", "NoDisplay").unwrap());

        let edited = fs::read_to_string(&desktop).unwrap() + "Comment=Custom\n";
        fs::write(&desktop, &edited).unwrap();
        assert!(register(&exe).is_err());
        assert_eq!(fs::read_to_string(&desktop).unwrap(), edited);

        let other = home.path().join("other.desktop");
        fs::rename(&desktop, &other).unwrap();
        symlink(&other, &desktop).unwrap();
        assert!(register(&exe).is_err());
        assert!(desktop.is_symlink());
        assert_eq!(fs::read_to_string(other).unwrap(), edited);
    }
}
