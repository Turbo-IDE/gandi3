use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_SCAN_DEPTH: usize = 3;
const MAX_SCAN_RESULTS: usize = 300;
const SKIP_DIRS: [&str; 12] = [
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".next",
    ".vite",
    "__pycache__",
    "appdata",
    "$recycle.bin",
    "system volume information",
    "windows",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabBinding {
    pub room_id: String,
    pub server_url: String,
    /// "owner" | "collaborator"
    pub role: String,
    #[serde(default)]
    pub account_uid: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub room_name: Option<String>,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerCollabRoomInput {
    pub id: String,
    pub name: String,
    pub owner: String,
    #[serde(default)]
    pub owner_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProject {
    path: String,
    name: String,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    last_opened: u64,
    #[serde(default)]
    cover_file: Option<String>,
    #[serde(default)]
    hidden: bool,
    #[serde(default)]
    collab: Option<CollabBinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ProjectStoreFile {
    #[serde(default)]
    projects: Vec<StoredProject>,
    #[serde(default)]
    folders: Vec<String>,
    #[serde(default)]
    initialized_defaults: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectItem {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub pinned: bool,
    pub last_opened: u64,
    pub modified_at: u64,
    pub size_bytes: u64,
    pub exists: bool,
    pub is_open: bool,
    pub source: String,
    pub cover_data_url: Option<String>,
    pub collab: Option<CollabBinding>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub path: String,
    pub name: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectListResponse {
    pub projects: Vec<ProjectItem>,
    pub folders: Vec<FolderInfo>,
    pub default_new_dir: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn normalize_path_key(raw: &str) -> String {
    let clean = raw.strip_prefix(r"\\?\").unwrap_or(raw);
    let trimmed = clean.trim_end_matches(['\\', '/']);
    #[cfg(windows)]
    {
        trimmed.replace('/', "\\").to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

pub fn clean_display_path(path: &Path) -> String {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = canonical.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

fn store_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn store_file(app: &AppHandle) -> PathBuf {
    store_dir(app).join("projects.json")
}

fn covers_dir(app: &AppHandle) -> PathBuf {
    store_dir(app).join("covers")
}

pub fn collab_projects_dir(app: &AppHandle) -> PathBuf {
    store_dir(app).join("collab-projects")
}

fn is_managed_collab_path(app: &AppHandle, raw_path: &str) -> bool {
    let dir_key = normalize_path_key(&collab_projects_dir(app).to_string_lossy());
    let path_key = normalize_path_key(raw_path);
    path_key.starts_with(&dir_key)
}

fn normalize_server_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

fn sanitize_room_id(room_id: &str) -> Result<String, String> {
    let clean = room_id.trim();
    if clean.is_empty()
        || clean.len() > 64
        || !clean
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("无效的协作房间 ID".to_string());
    }
    Ok(clean.to_string())
}

pub fn default_projects_dir(app: &AppHandle) -> PathBuf {
    if let Ok(doc) = app.path().document_dir() {
        return doc.join("Gandi3 Projects");
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join("Gandi3 Projects")
}

fn load_store(app: &AppHandle) -> ProjectStoreFile {
    let path = store_file(app);
    let mut data = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ProjectStoreFile>(&raw).ok())
        .unwrap_or_default();

    if !data.initialized_defaults {
        data.initialized_defaults = true;
        let def_dir = default_projects_dir(app);
        let _ = fs::create_dir_all(&def_dir);
        data.folders.push(clean_display_path(&def_dir));

        if let Ok(desktop) = app.path().desktop_dir() {
            if desktop.is_dir() {
                let desk_str = clean_display_path(&desktop);
                let key = normalize_path_key(&desk_str);
                if !data.folders.iter().any(|f| normalize_path_key(f) == key) {
                    data.folders.push(desk_str);
                }
            }
        }
        let _ = save_store(app, &data);
    }

    data
}

fn save_store(app: &AppHandle, store: &ProjectStoreFile) -> Result<(), String> {
    let dir = store_dir(app);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建配置目录: {e}"))?;
    let body = serde_json::to_string_pretty(store).map_err(|e| format!("序列化失败: {e}"))?;
    fs::write(store_file(app), body).map_err(|e| format!("保存项目列表失败: {e}"))
}

fn hash_key(input: &str) -> String {
    // Simple deterministic FNV-1a 64-bit hash for cover filenames
    let mut h: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn save_cover_data_url(app: &AppHandle, key: &str, data_url: &str) -> Option<String> {
    if !data_url.starts_with("data:image/") || data_url.len() > 2 * 1024 * 1024 {
        return None;
    }
    let dir = covers_dir(app);
    fs::create_dir_all(&dir).ok()?;
    let filename = format!("{}.txt", hash_key(key));
    fs::write(dir.join(&filename), data_url.as_bytes()).ok()?;
    Some(filename)
}

fn read_cover_data_url(app: &AppHandle, cover_file: Option<&str>) -> Option<String> {
    let name = cover_file?;
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return None;
    }
    fs::read_to_string(covers_dir(app).join(name)).ok()
}

fn scan_sb3_in_dir(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_SCAN_DEPTH || out.len() >= MAX_SCAN_RESULTS {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_SCAN_RESULTS {
            break;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        if ft.is_dir() {
            let lower = name.to_ascii_lowercase();
            if SKIP_DIRS.contains(&lower.as_str()) {
                continue;
            }
            scan_sb3_in_dir(&path, depth + 1, out);
        } else if ft.is_file() {
            let is_sb3 = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("sb3"))
                .unwrap_or(false);
            if is_sb3 {
                out.push(path);
            }
        }
    }
}

fn stem_name(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未命名作品".to_string())
}

fn parent_dir_string(path: &Path) -> String {
    path.parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn list_projects(app: &AppHandle, open_path_keys: &HashSet<String>) -> ProjectListResponse {
    let store = load_store(app);
    let mut by_key: HashMap<String, ProjectItem> = HashMap::new();
    let mut hidden_keys: HashSet<String> = HashSet::new();

    for rec in &store.projects {
        let key = normalize_path_key(&rec.path);
        if rec.hidden {
            hidden_keys.insert(key);
            continue;
        }
        let p = Path::new(&rec.path);
        let meta = fs::metadata(p).ok();
        let exists = meta.as_ref().map(|m| m.is_file()).unwrap_or(false);
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified_at = meta.as_ref().map(mtime_ms).unwrap_or(rec.last_opened);
        let name = if rec.name.trim().is_empty() {
            stem_name(p)
        } else {
            rec.name.clone()
        };
        by_key.insert(
            key.clone(),
            ProjectItem {
                path: rec.path.clone(),
                name,
                folder: parent_dir_string(p),
                pinned: rec.pinned,
                last_opened: rec.last_opened,
                modified_at,
                size_bytes,
                exists,
                is_open: open_path_keys.contains(&key),
                source: if rec.collab.is_some() {
                    "collab".to_string()
                } else {
                    "recent".to_string()
                },
                cover_data_url: read_cover_data_url(app, rec.cover_file.as_deref()),
                collab: rec.collab.clone(),
            },
        );
    }

    let mut folders_out = Vec::new();
    for folder in &store.folders {
        let fp = Path::new(folder);
        let exists = fp.is_dir();
        let name = fp
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| folder.clone());
        folders_out.push(FolderInfo {
            path: folder.clone(),
            name,
            exists,
        });
        if !exists {
            continue;
        }
        let mut found = Vec::new();
        scan_sb3_in_dir(fp, 0, &mut found);
        for file_path in found {
            let display = clean_display_path(&file_path);
            let key = normalize_path_key(&display);
            if hidden_keys.contains(&key) || by_key.contains_key(&key) {
                continue;
            }
            let meta = fs::metadata(&file_path).ok();
            let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            let modified_at = meta.as_ref().map(mtime_ms).unwrap_or(0);
            by_key.insert(
                key.clone(),
                ProjectItem {
                    path: display.clone(),
                    name: stem_name(&file_path),
                    folder: parent_dir_string(Path::new(&display)),
                    pinned: false,
                    last_opened: 0,
                    modified_at,
                    size_bytes,
                    exists: true,
                    is_open: open_path_keys.contains(&key),
                    source: "workspace".to_string(),
                    cover_data_url: None,
                    collab: None,
                },
            );
        }
    }

    let mut projects: Vec<ProjectItem> = by_key.into_values().collect();
    projects.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.last_opened.cmp(&a.last_opened))
            .then_with(|| b.modified_at.cmp(&a.modified_at))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    ProjectListResponse {
        projects,
        folders: folders_out,
        default_new_dir: clean_display_path(&default_projects_dir(app)),
    }
}

pub fn record_project(
    app: &AppHandle,
    raw_path: &str,
    name: Option<String>,
    cover_data_url: Option<String>,
) -> Result<(), String> {
    let display = clean_display_path(Path::new(raw_path));
    let key = normalize_path_key(&display);
    let mut store = load_store(app);
    let resolved_name = name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| stem_name(Path::new(&display)));
    let cover_file = cover_data_url
        .as_deref()
        .and_then(|url| save_cover_data_url(app, &key, url));

    if let Some(existing) = store
        .projects
        .iter_mut()
        .find(|p| normalize_path_key(&p.path) == key)
    {
        existing.path = display;
        existing.name = resolved_name;
        existing.last_opened = now_ms();
        existing.hidden = false;
        if let Some(cf) = cover_file {
            existing.cover_file = Some(cf);
        }
    } else {
        store.projects.push(StoredProject {
            path: display,
            name: resolved_name,
            pinned: false,
            last_opened: now_ms(),
            cover_file,
            hidden: false,
            collab: None,
        });
    }
    save_store(app, &store)
}

pub fn toggle_pin(app: &AppHandle, raw_path: &str) -> Result<bool, String> {
    let display = clean_display_path(Path::new(raw_path));
    let key = normalize_path_key(&display);
    let mut store = load_store(app);
    if let Some(existing) = store
        .projects
        .iter_mut()
        .find(|p| normalize_path_key(&p.path) == key)
    {
        existing.pinned = !existing.pinned;
        existing.hidden = false;
        let pinned = existing.pinned;
        save_store(app, &store)?;
        return Ok(pinned);
    }
    store.projects.push(StoredProject {
        path: display.clone(),
        name: stem_name(Path::new(&display)),
        pinned: true,
        last_opened: 0,
        cover_file: None,
        hidden: false,
        collab: None,
    });
    save_store(app, &store)?;
    Ok(true)
}

pub fn remove_from_list(app: &AppHandle, raw_path: &str) -> Result<(), String> {
    let key = normalize_path_key(raw_path);
    let mut store = load_store(app);
    let managed_collab = is_managed_collab_path(app, raw_path);
    if managed_collab {
        if let Some(existing) = store
            .projects
            .iter()
            .find(|p| normalize_path_key(&p.path) == key)
        {
            if let Some(ref cf) = existing.cover_file {
                let _ = fs::remove_file(covers_dir(app).join(cf));
            }
        }
        store.projects.retain(|p| normalize_path_key(&p.path) != key);
        let _ = fs::remove_file(Path::new(raw_path));
        return save_store(app, &store);
    }
    let in_watched = store.folders.iter().any(|folder| {
        let f_key = normalize_path_key(folder);
        key.starts_with(&f_key)
    });
    if let Some(existing) = store
        .projects
        .iter_mut()
        .find(|p| normalize_path_key(&p.path) == key)
    {
        if in_watched {
            existing.hidden = true;
            existing.pinned = false;
        } else {
            store.projects.retain(|p| normalize_path_key(&p.path) != key);
        }
    } else if in_watched {
        store.projects.push(StoredProject {
            path: raw_path.to_string(),
            name: stem_name(Path::new(raw_path)),
            pinned: false,
            last_opened: 0,
            cover_file: None,
            hidden: true,
            collab: None,
        });
    }
    save_store(app, &store)
}

pub fn add_folder(app: &AppHandle, folder_path: &str) -> Result<(), String> {
    let p = Path::new(folder_path);
    if !p.is_dir() {
        return Err("所选目录不存在".to_string());
    }
    let display = clean_display_path(p);
    let key = normalize_path_key(&display);
    let mut store = load_store(app);
    if !store.folders.iter().any(|f| normalize_path_key(f) == key) {
        store.folders.push(display);
    }
    // Unhide previously hidden items under newly re-added folder
    for rec in &mut store.projects {
        if rec.hidden && normalize_path_key(&rec.path).starts_with(&key) {
            rec.hidden = false;
        }
    }
    save_store(app, &store)
}

pub fn remove_folder(app: &AppHandle, folder_path: &str) -> Result<(), String> {
    let key = normalize_path_key(folder_path);
    let mut store = load_store(app);
    store.folders.retain(|f| normalize_path_key(f) != key);
    save_store(app, &store)
}

pub fn rename_project_file(
    app: &AppHandle,
    raw_path: &str,
    new_name: &str,
) -> Result<String, String> {
    let trimmed = new_name.trim();
    if trimmed.is_empty()
        || trimmed.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
    {
        return Err("项目名称包含非法字符".to_string());
    }
    let src = PathBuf::from(raw_path);
    if !src.is_file() {
        return Err("原项目文件不存在".to_string());
    }
    let file_name = if trimmed.to_ascii_lowercase().ends_with(".sb3") {
        trimmed.to_string()
    } else {
        format!("{trimmed}.sb3")
    };
    let dst = src.with_file_name(&file_name);
    if dst.exists() && normalize_path_key(&dst.to_string_lossy()) != normalize_path_key(raw_path) {
        return Err("同目录下已存在同名 .sb3 文件".to_string());
    }
    fs::rename(&src, &dst).map_err(|e| format!("重命名文件失败: {e}"))?;
    let new_display = clean_display_path(&dst);
    let old_key = normalize_path_key(raw_path);
    let stem = stem_name(&dst);

    let mut store = load_store(app);
    if let Some(existing) = store
        .projects
        .iter_mut()
        .find(|p| normalize_path_key(&p.path) == old_key)
    {
        existing.path = new_display.clone();
        existing.name = stem;
    } else {
        store.projects.push(StoredProject {
            path: new_display.clone(),
            name: stem,
            pinned: false,
            last_opened: now_ms(),
            cover_file: None,
            hidden: false,
            collab: None,
        });
    }
    save_store(app, &store)?;
    Ok(new_display)
}

pub fn get_collab_for_path(app: &AppHandle, raw_path: &str) -> Option<CollabBinding> {
    let key = normalize_path_key(raw_path);
    let store = load_store(app);
    store
        .projects
        .into_iter()
        .find(|p| normalize_path_key(&p.path) == key)
        .and_then(|p| p.collab)
}

pub fn bind_collab(app: &AppHandle, raw_path: &str, mut collab: CollabBinding) -> Result<(), String> {
    collab.room_id = sanitize_room_id(&collab.room_id)?;
    collab.server_url = normalize_server_url(&collab.server_url);
    let display = clean_display_path(Path::new(raw_path));
    let key = normalize_path_key(&display);
    let mut store = load_store(app);

    // 同一 room_id 只绑定一条本地记录（若之前作为云端缓存存在，优先保留真实本地文件条目）
    store.projects.retain(|p| {
        if normalize_path_key(&p.path) == key {
            return true;
        }
        p.collab
            .as_ref()
            .map(|c| c.room_id != collab.room_id)
            .unwrap_or(true)
    });

    if let Some(existing) = store
        .projects
        .iter_mut()
        .find(|p| normalize_path_key(&p.path) == key)
    {
        existing.path = display;
        existing.hidden = false;
        existing.last_opened = now_ms();
        if let Some(ref rn) = collab.room_name {
            if !rn.trim().is_empty() && existing.name.trim().is_empty() {
                existing.name = rn.trim().to_string();
            }
        }
        existing.collab = Some(collab);
    } else {
        let name = collab
            .room_name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| stem_name(Path::new(&display)));
        store.projects.push(StoredProject {
            path: display,
            name,
            pinned: false,
            last_opened: now_ms(),
            cover_file: None,
            hidden: false,
            collab: Some(collab),
        });
    }
    save_store(app, &store)
}

pub fn clear_collab_by_room(app: &AppHandle, room_id: &str) -> Result<(), String> {
    let mut store = load_store(app);
    let mut changed = false;
    let mut to_remove_keys: HashSet<String> = HashSet::new();
    for rec in &mut store.projects {
        if rec
            .collab
            .as_ref()
            .map(|c| c.room_id == room_id)
            .unwrap_or(false)
        {
            changed = true;
            if is_managed_collab_path(app, &rec.path) && !Path::new(&rec.path).is_file() {
                to_remove_keys.insert(normalize_path_key(&rec.path));
            } else {
                rec.collab = None;
            }
        }
    }
    if !to_remove_keys.is_empty() {
        store
            .projects
            .retain(|p| !to_remove_keys.contains(&normalize_path_key(&p.path)));
    }
    if changed {
        save_store(app, &store)?;
    }
    Ok(())
}

pub fn mark_collab_deleted(app: &AppHandle, room_id: &str) -> Result<(), String> {
    let mut store = load_store(app);
    let mut changed = false;
    for rec in &mut store.projects {
        if let Some(ref mut c) = rec.collab {
            if c.room_id == room_id && !c.deleted {
                c.deleted = true;
                changed = true;
            }
        }
    }
    if changed {
        save_store(app, &store)?;
    }
    Ok(())
}

pub fn register_collab_room(
    app: &AppHandle,
    room_id: &str,
    server_url: &str,
    role: &str,
    account_uid: Option<String>,
    room_name: String,
    owner_name: Option<String>,
) -> Result<String, String> {
    let clean_id = sanitize_room_id(room_id)?;
    let norm_server = normalize_server_url(server_url);
    let mut store = load_store(app);

    if let Some(existing) = store.projects.iter_mut().find(|p| {
        p.collab
            .as_ref()
            .map(|c| c.room_id == clean_id)
            .unwrap_or(false)
    }) {
        existing.hidden = false;
        existing.last_opened = now_ms();
        if !room_name.trim().is_empty() && is_managed_collab_path(app, &existing.path) {
            existing.name = room_name.trim().to_string();
        }
        if let Some(ref mut c) = existing.collab {
            c.server_url = norm_server;
            c.role = role.to_string();
            c.deleted = false;
            if account_uid.is_some() {
                c.account_uid = account_uid;
            }
            if owner_name.is_some() {
                c.owner_name = owner_name;
            }
            if !room_name.trim().is_empty() {
                c.room_name = Some(room_name.trim().to_string());
            }
        }
        let path = existing.path.clone();
        save_store(app, &store)?;
        return Ok(path);
    }

    let dir = collab_projects_dir(app);
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建协作缓存目录: {e}"))?;
    let path = clean_display_path(&dir.join(format!("{clean_id}.sb3")));
    let name = if room_name.trim().is_empty() {
        "未命名协作".to_string()
    } else {
        room_name.trim().to_string()
    };
    store.projects.push(StoredProject {
        path: path.clone(),
        name: name.clone(),
        pinned: false,
        last_opened: now_ms(),
        cover_file: None,
        hidden: false,
        collab: Some(CollabBinding {
            room_id: clean_id,
            server_url: norm_server,
            role: role.to_string(),
            account_uid,
            owner_name,
            room_name: Some(name),
            deleted: false,
        }),
    });
    save_store(app, &store)?;
    Ok(path)
}

pub fn sync_server_collab_rooms(
    app: &AppHandle,
    server_url: &str,
    account_uid: &str,
    active_rooms: Vec<ServerCollabRoomInput>,
) -> Result<bool, String> {
    let norm_server = normalize_server_url(server_url);
    let active_map: HashMap<String, ServerCollabRoomInput> = active_rooms
        .into_iter()
        .map(|r| (r.id.clone(), r))
        .collect();
    let mut store = load_store(app);
    let mut changed = false;
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut remove_keys: HashSet<String> = HashSet::new();

    for rec in &mut store.projects {
        let Some(ref mut c) = rec.collab else {
            continue;
        };
        if normalize_server_url(&c.server_url) != norm_server {
            continue;
        }
        if let Some(ref uid) = c.account_uid {
            if !uid.is_empty() && uid != account_uid {
                continue;
            }
        }
        if let Some(srv) = active_map.get(&c.room_id) {
            seen_ids.insert(c.room_id.clone());
            let next_role = if srv.owner == account_uid {
                "owner"
            } else {
                "collaborator"
            };
            if c.role != next_role {
                c.role = next_role.to_string();
                changed = true;
            }
            if c.account_uid.as_deref() != Some(account_uid) {
                c.account_uid = Some(account_uid.to_string());
                changed = true;
            }
            if c.deleted {
                c.deleted = false;
                changed = true;
            }
            if c.room_name.as_deref() != Some(srv.name.as_str()) {
                c.room_name = Some(srv.name.clone());
                if is_managed_collab_path(app, &rec.path) && !srv.name.trim().is_empty() {
                    rec.name = srv.name.clone();
                }
                changed = true;
            }
            if srv.owner_name.is_some() && c.owner_name != srv.owner_name {
                c.owner_name = srv.owner_name.clone();
                changed = true;
            }
        } else {
            // 该协作在服务端已不存在（所有者已关闭或被移除）
            if c.role == "owner" {
                if is_managed_collab_path(app, &rec.path) {
                    if !Path::new(&rec.path).is_file() {
                        remove_keys.insert(normalize_path_key(&rec.path));
                        changed = true;
                    } else if !c.deleted {
                        c.deleted = true;
                        changed = true;
                    }
                } else {
                    // 真实本地 .sb3：在别处关闭了协作，清除绑定恢复为普通本地项目
                    rec.collab = None;
                    changed = true;
                }
            } else if !c.deleted {
                // 协作者视角：该协作作品已被删除，保留在列表中让用户看到状态并可选择删除
                c.deleted = true;
                changed = true;
            }
        }
    }

    if !remove_keys.is_empty() {
        store
            .projects
            .retain(|p| !remove_keys.contains(&normalize_path_key(&p.path)));
    }

    // 把服务端有、但本机还没登记的协作（比如在网页版或其他设备开启/加入的）同步进项目列表
    let dir = collab_projects_dir(app);
    for srv in active_map.values() {
        if seen_ids.contains(&srv.id) {
            continue;
        }
        let Ok(clean_id) = sanitize_room_id(&srv.id) else {
            continue;
        };
        let _ = fs::create_dir_all(&dir);
        let path = clean_display_path(&dir.join(format!("{clean_id}.sb3")));
        let role = if srv.owner == account_uid {
            "owner"
        } else {
            "collaborator"
        };
        let name = if srv.name.trim().is_empty() {
            "未命名协作".to_string()
        } else {
            srv.name.trim().to_string()
        };
        store.projects.push(StoredProject {
            path,
            name: name.clone(),
            pinned: false,
            last_opened: 0,
            cover_file: None,
            hidden: false,
            collab: Some(CollabBinding {
                room_id: clean_id,
                server_url: norm_server.clone(),
                role: role.to_string(),
                account_uid: Some(account_uid.to_string()),
                owner_name: srv.owner_name.clone(),
                room_name: Some(name),
                deleted: false,
            }),
        });
        changed = true;
    }

    if changed {
        save_store(app, &store)?;
    }
    Ok(changed)
}

pub fn reveal_in_explorer(raw_path: &str) -> Result<(), String> {
    let path = Path::new(raw_path);
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer");
        cmd.creation_flags(CREATE_NO_WINDOW);
        if path.is_file() {
            cmd.arg(format!("/select,{}", raw_path.replace('/', "\\")));
        } else if let Some(parent) = path.parent() {
            cmd.arg(parent);
        } else {
            cmd.arg(raw_path);
        }
        cmd.spawn().map_err(|e| format!("无法打开资源管理器: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if path.is_file() {
            cmd.args(["-R", raw_path]);
        } else {
            cmd.arg(raw_path);
        }
        cmd.spawn().map_err(|e| format!("无法打开 Finder: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let target = if path.is_file() {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器: {e}"))?;
        Ok(())
    }
}
