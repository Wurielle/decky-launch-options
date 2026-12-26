use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::http::{Response, StatusCode, header};

// The webview can request a numeric app ID, never a filesystem path.
#[derive(Default)]
pub struct Cache(Mutex<Option<PathBuf>>);

impl Cache {
    pub fn set_root(&self, steam: &str) {
        let root = Path::new(steam).join("appcache/librarycache");
        *self.0.lock().unwrap() = root.canonicalize().ok();
    }

    fn image(&self, id: u32) -> Option<Vec<u8>> {
        let root = self.0.lock().unwrap().clone()?;
        let app = root.join(id.to_string());
        // Newer Steam assets each live in a separate content-hash directory.
        let mut dirs = vec![app.clone()];
        if let Ok(entries) = fs::read_dir(&app) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if name.len() == 40
                    && name.as_encoded_bytes().iter().all(u8::is_ascii_hexdigit)
                    && entry.file_type().is_ok_and(|kind| kind.is_dir())
                {
                    dirs.push(entry.path());
                }
            }
        }
        // Prefer wide art across all layouts, including legacy flat files.
        for name in [
            "library_hero.jpg",
            "library_header.jpg",
            "header.jpg",
            "library_capsule.jpg",
            "library_600x900.jpg",
        ] {
            let flat = root.join(format!("{id}_{name}"));
            for path in dirs.iter().map(|dir| dir.join(name)).chain([flat]) {
                let Ok(path) = path.canonicalize() else {
                    continue;
                };
                if path.starts_with(&root)
                    && path
                        .metadata()
                        .is_ok_and(|m| m.is_file() && m.len() <= 8 * 1024 * 1024)
                    && let Ok(bytes) = fs::read(path)
                    && bytes.starts_with(&[0xff, 0xd8, 0xff])
                {
                    return Some(bytes);
                }
            }
        }
        None
    }

    pub fn response(&self, path: &str) -> Response<Vec<u8>> {
        let image = path
            .strip_prefix('/')
            .and_then(|id| id.parse().ok())
            .and_then(|id| self.image(id));
        match image {
            Some(data) => Response::builder()
                .header(header::CONTENT_TYPE, "image/jpeg")
                .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                .body(data)
                .unwrap(),
            None => Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Vec::new())
                .unwrap(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_nested_steam_assets_and_falls_back_to_portraits() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("appcache/librarycache/215080");
        let cache = Cache::default();
        let hero = app.join("a".repeat(40)).join("library_hero.jpg");
        let header = app.join("b".repeat(40)).join("library_header.jpg");
        let capsule = app.join("c".repeat(40)).join("library_capsule.jpg");
        for (path, tag) in [(&hero, 1), (&header, 2), (&capsule, 3)] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, [255, 216, 255, tag]).unwrap();
        }
        cache.set_root(dir.path().to_str().unwrap());
        for (path, tag) in [(&hero, 1), (&header, 2), (&capsule, 3)] {
            assert_eq!(cache.response("/215080").body(), &[255, 216, 255, tag]);
            fs::remove_file(path).unwrap();
        }
        fs::write(app.join("library_600x900.jpg"), [255, 216, 255, 4]).unwrap();
        assert_eq!(cache.response("/215080").body(), &[255, 216, 255, 4]);
    }

    #[test]
    fn only_serves_cached_covers_for_numeric_ids() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("appcache/librarycache");
        fs::create_dir_all(root.join("7")).unwrap();
        let cache = Cache::default();
        cache.set_root(dir.path().to_str().unwrap());
        let hero = [255, 216, 255, 1];
        let header = [255, 216, 255, 2];
        fs::write(root.join("7/library_hero.jpg"), hero).unwrap();
        fs::write(root.join("7_header.jpg"), header).unwrap();
        assert_eq!(cache.response("/7").body(), &hero);
        fs::write(root.join("7/library_hero.jpg"), b"broken").unwrap();
        assert_eq!(cache.response("/7").body(), &header);
        for path in ["/8", "/../7", "/7/header.jpg", "/7_header.jpg"] {
            assert_eq!(cache.response(path).status(), StatusCode::NOT_FOUND);
        }
    }
}
