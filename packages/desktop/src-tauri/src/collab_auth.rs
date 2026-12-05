use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabProfile {
    pub uid: String,
    pub name: String,
    #[serde(default)]
    pub avatar: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollabSession {
    pub server_url: String,
    pub token: String,
    pub profile: CollabProfile,
}

pub struct CollabAuthState {
    session: Mutex<Option<CollabSession>>,
    loaded: Mutex<bool>,
}

impl Default for CollabAuthState {
    fn default() -> Self {
        Self {
            session: Mutex::new(None),
            loaded: Mutex::new(false),
        }
    }
}

fn storage_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(dir.join("collab-session.json"))
}

fn ensure_loaded(app: &AppHandle, state: &CollabAuthState) {
    let mut loaded = match state.loaded.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    if *loaded {
        return;
    }
    *loaded = true;
    let Ok(path) = storage_path(app) else {
        return;
    };
    let Ok(text) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(parsed) = serde_json::from_str::<CollabSession>(&text) else {
        return;
    };
    if parsed.token.trim().is_empty() || parsed.profile.uid.trim().is_empty() {
        return;
    }
    if let Ok(mut guard) = state.session.lock() {
        *guard = Some(parsed);
    }
}

fn persist(app: &AppHandle, session: Option<&CollabSession>) -> Result<(), String> {
    let path = storage_path(app)?;
    match session {
        Some(data) => {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("无法创建配置目录: {e}"))?;
            }
            let json = serde_json::to_string_pretty(data)
                .map_err(|e| format!("序列化登录态失败: {e}"))?;
            let tmp = path.with_extension("json.tmp");
            fs::write(&tmp, json).map_err(|e| format!("保存登录态失败: {e}"))?;
            if let Err(_) = fs::rename(&tmp, &path) {
                let _ = fs::remove_file(&path);
                fs::rename(&tmp, &path).map_err(|e| format!("替换登录态文件失败: {e}"))?;
            }
        }
        None => {
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn collab_auth_get(
    app: AppHandle,
    state: State<'_, CollabAuthState>,
    server_url: Option<String>,
) -> Option<CollabSession> {
    ensure_loaded(&app, &state);
    let current = state.session.lock().ok()?.clone()?;
    if let Some(expected) = server_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if current.server_url.trim_end_matches('/') != expected.trim_end_matches('/') {
            return None;
        }
    }
    Some(current)
}

#[tauri::command]
pub fn collab_auth_save(
    app: AppHandle,
    state: State<'_, CollabAuthState>,
    session: CollabSession,
) -> Result<(), String> {
    if session.token.trim().is_empty() || session.profile.uid.trim().is_empty() {
        return Err("无效的协作登录会话".into());
    }
    ensure_loaded(&app, &state);
    persist(&app, Some(&session))?;
    if let Ok(mut guard) = state.session.lock() {
        *guard = Some(session.clone());
    }
    let _ = app.emit("gandi://collab-auth-changed", Some(session));
    Ok(())
}

#[tauri::command]
pub fn collab_auth_clear(
    app: AppHandle,
    state: State<'_, CollabAuthState>,
) -> Result<(), String> {
    ensure_loaded(&app, &state);
    persist(&app, None)?;
    if let Ok(mut guard) = state.session.lock() {
        *guard = None;
    }
    let _ = app.emit("gandi://collab-auth-changed", Option::<CollabSession>::None);
    Ok(())
}
