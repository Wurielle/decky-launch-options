use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::http::{Response, StatusCode, header};

const HERO: &str = "library_hero.jpg";
const JPEG: &[u8] = &[0xff, 0xd8, 0xff];
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_BYTES: u64 = 8 * 1024 * 1024;

// The webview can request a cover or logo by numeric app ID, never a filesystem path.
#[derive(Default)]
pub struct Cache(Mutex<Option<PathBuf>>);

impl Cache {
    pub fn set_root(&self, steam: &str) {
        let root = Path::new(steam).join("appcache/librarycache");
        *self.0.lock().unwrap() = root.canonicalize().ok();
    }

    fn image(&self, id: u32, logo: bool) -> Option<Vec<u8>> {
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
        let read = |name: &str, signature: &[u8], limit: u64| {
            let flat = root.join(format!("{id}_{name}"));
            for path in dirs.iter().map(|dir| dir.join(name)).chain([flat]) {
                let Ok(path) = path.canonicalize() else {
                    continue;
                };
                let mut bytes = Vec::new();
                if path.starts_with(&root)
                    && path
                        .metadata()
                        .is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES)
                    && let Ok(file) = fs::File::open(path)
                    && file.take(limit).read_to_end(&mut bytes).is_ok()
                    && bytes.len() as u64 <= MAX_BYTES
                    && bytes.starts_with(signature)
                {
                    return Some(bytes);
                }
            }
            None
        };
        // Headers and capsules already include the title. Check the same hero
        // candidates as the cover request without loading the entire JPEG again.
        if logo {
            read(HERO, JPEG, JPEG.len() as u64)?;
            return read("logo.png", PNG, MAX_BYTES + 1);
        }
        // Prefer wide art across all layouts, including legacy flat files.
        for name in [
            HERO,
            "library_header.jpg",
            "header.jpg",
            "library_capsule.jpg",
            "library_600x900.jpg",
        ] {
            if let Some(bytes) = read(name, JPEG, MAX_BYTES + 1) {
                return Some(bytes);
            }
        }
        None
    }

    pub fn response(&self, path: &str) -> Response<Vec<u8>> {
        let (id, logo) = match path.strip_prefix("/logo-") {
            Some(id) => (Some(id), true),
            None => (path.strip_prefix('/'), false),
        };
        let image = id
            .filter(|id| id.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|id| id.parse().ok())
            .and_then(|id| self.image(id, logo));
        match image {
            Some(data) => Response::builder()
                .header(
                    header::CONTENT_TYPE,
                    if logo { "image/png" } else { "image/jpeg" },
                )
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
    fn serves_logos_alongside_heroes_across_steam_layouts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("appcache/librarycache");
        let app = root.join("1799840");
        let hashed = app.join("a".repeat(40));
        fs::create_dir_all(&hashed).unwrap();
        let cache = Cache::default();
        cache.set_root(dir.path().to_str().unwrap());
        for (hero, logo) in [
            (app.join(HERO), hashed.join("logo.png")),
            (hashed.join(HERO), app.join("logo.png")),
            (
                root.join("1799840_library_hero.jpg"),
                root.join("1799840_logo.png"),
            ),
        ] {
            fs::write(&hero, JPEG).unwrap();
            fs::write(&logo, PNG).unwrap();
            let cover = cache.response("/1799840");
            assert_eq!(cover.headers()[header::CONTENT_TYPE], "image/jpeg");
            assert_eq!(cover.body(), JPEG);
            let response = cache.response("/logo-1799840");
            assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
            assert_eq!(
                response.headers()[header::X_CONTENT_TYPE_OPTIONS],
                "nosniff"
            );
            assert_eq!(response.body(), PNG);
            fs::remove_file(hero).unwrap();
            fs::remove_file(logo).unwrap();
        }
    }

    #[test]
    fn rejects_invalid_logos_and_never_overlays_fallback_artwork() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("appcache/librarycache/7");
        fs::create_dir_all(app.join("not-a-hash")).unwrap();
        let cache = Cache::default();
        cache.set_root(dir.path().to_str().unwrap());
        let missing = || assert_eq!(cache.response("/logo-7").status(), StatusCode::NOT_FOUND);
        let hero = app.join(HERO);
        let logo = app.join("logo.png");
        fs::write(&logo, PNG).unwrap();
        fs::write(app.join("library_capsule.jpg"), JPEG).unwrap();
        missing();
        fs::write(app.join("header.jpg"), JPEG).unwrap();
        fs::write(&hero, b"broken").unwrap();
        assert_eq!(cache.response("/7").body(), JPEG);
        missing();
        fs::write(&hero, JPEG).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&hero)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        missing();
        fs::write(&hero, JPEG).unwrap();
        for path in [
            "/logo-+7",
            "/logo-../7",
            "/logo-7/logo.png",
            "/logo-7.png",
            "/logo-4294967303",
        ] {
            assert_eq!(cache.response(path).status(), StatusCode::NOT_FOUND);
        }
        fs::OpenOptions::new()
            .write(true)
            .open(&logo)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        missing();
        fs::write(&logo, JPEG).unwrap();
        fs::write(app.join("not-a-hash/logo.png"), PNG).unwrap();
        missing();
    }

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
