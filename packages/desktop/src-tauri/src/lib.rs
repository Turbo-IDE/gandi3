mod cli;
mod projects;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WindowLaunchSpec {
    path: Option<String>,
    new_title: Option<String>,
    target_save_path: Option<String>,
}

struct WindowRegistry {
    specs: Mutex<HashMap<String, WindowLaunchSpec>>,
    bound_paths: Mutex<HashMap<String, String>>,
    counter: AtomicU64,
}

impl Default for WindowRegistry {
    fn default() -> Self {
        Self {
            specs: Mutex::new(HashMap::new()),
            bound_paths: Mutex::new(HashMap::new()),
            counter: AtomicU64::new(1),
        }
    }
}

struct SharedCliWatcher(Arc<cli::CliWatcherState>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectFileData {
    path: String,
    name: String,
    bytes: Vec<u8>,
}

fn find_sb3_arg<I, S>(args: I) -> Option<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    for arg in args {
        let s = arg.as_ref();
        if s.starts_with('-') {
            continue;
        }
        let path = Path::new(s);
        let is_sb3 = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("sb3"))
            .unwrap_or(false);
        if is_sb3 && path.is_file() {
            return Some(projects::clean_display_path(path));
        }
    }
    None
}

fn emit_projects_changed(app: &AppHandle) {
    let _ = app.emit("gandi://projects-changed", ());
}

fn active_open_path_keys(registry: &WindowRegistry) -> HashSet<String> {
    registry
        .bound_paths
        .lock()
        .map(|map| map.values().map(|p| projects::normalize_path_key(p)).collect())
        .unwrap_or_default()
}

fn spawn_or_focus_launcher(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("launcher") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        emit_projects_changed(app);
        return Ok(());
    }
    let builder = WebviewWindowBuilder::new(
        app,
        "launcher",
        WebviewUrl::App("launcher.html".into()),
    )
    .title("Gandi 3 — 项目管理器")
    .inner_size(1080.0, 700.0)
    .min_inner_size(820.0, 540.0)
    .center()
    .resizable(true)
    .decorations(false)
    .shadow(true)
    .use_https_scheme(true);

    let win = builder
        .build()
        .map_err(|e| format!("无法打开项目管理器窗口: {e}"))?;
    let _ = win.set_focus();
    Ok(())
}

fn spawn_or_focus_editor(
    app: &AppHandle,
    registry: &WindowRegistry,
    spec: WindowLaunchSpec,
) -> Result<String, String> {
    // 若该 .sb3 已在某个编辑器窗口打开，直接聚焦该窗口避免双开写冲突
    if let Some(ref target_path) = spec.path {
        let target_key = projects::normalize_path_key(target_path);
        let existing_label = registry.bound_paths.lock().ok().and_then(|map| {
            map.iter()
                .find(|(_, p)| projects::normalize_path_key(p) == target_key)
                .map(|(label, _)| label.clone())
        });
        if let Some(label) = existing_label {
            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.show();
                let _ = win.unminimize();
                let _ = win.set_focus();
                return Ok(label);
            }
        }
    }

    let id = registry.counter.fetch_add(1, Ordering::Relaxed);
    let label = format!("editor-{id}");
    if let Some(ref p) = spec.path {
        let _ = projects::record_project(app, p, None, None);
        if let Ok(mut map) = registry.bound_paths.lock() {
            map.insert(label.clone(), p.clone());
        }
    } else if let Some(ref p) = spec.target_save_path {
        if let Ok(mut map) = registry.bound_paths.lock() {
            map.insert(label.clone(), p.clone());
        }
    }
    if let Ok(mut specs) = registry.specs.lock() {
        specs.insert(label.clone(), spec);
    }

    let builder = WebviewWindowBuilder::new(
        app,
        label.clone(),
        WebviewUrl::App("index.html".into()),
    )
    .title("Gandi 3")
    .inner_size(1400.0, 900.0)
    .min_inner_size(960.0, 600.0)
    .center()
    .resizable(true)
    .decorations(false)
    .shadow(true)
    .disable_drag_drop_handler()
    .use_https_scheme(true);

    let win = builder
        .build()
        .map_err(|e| format!("无法打开编辑器窗口: {e}"))?;
    let _ = win.set_focus();

    let app_clone = app.clone();
    let label_clone = label.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let reg = app_clone.state::<WindowRegistry>();
            if let Ok(mut map) = reg.bound_paths.lock() {
                map.remove(&label_clone);
            }
            if let Ok(mut specs) = reg.specs.lock() {
                specs.remove(&label_clone);
            }
            emit_projects_changed(&app_clone);
        }
    });

    emit_projects_changed(app);
    Ok(label)
}

#[tauri::command]
fn get_window_launch_spec(
    window: WebviewWindow,
    registry: State<'_, WindowRegistry>,
) -> WindowLaunchSpec {
    let label = window.label().to_string();
    registry
        .specs
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&label))
        .unwrap_or_default()
}

#[tauri::command]
fn set_window_bound_project(
    app: AppHandle,
    window: WebviewWindow,
    registry: State<'_, WindowRegistry>,
    path: Option<String>,
    title: Option<String>,
    cover_data_url: Option<String>,
) {
    let label = window.label().to_string();
    if let Ok(mut map) = registry.bound_paths.lock() {
        match &path {
            Some(p) if !p.trim().is_empty() => {
                map.insert(label, projects::clean_display_path(Path::new(p)));
            }
            _ => {
                map.remove(&label);
            }
        }
    }
    if let Some(p) = path.filter(|s| !s.trim().is_empty()) {
        let _ = projects::record_project(&app, &p, title, cover_data_url);
    }
    emit_projects_changed(&app);
}

// 开窗口的命令必须是 async：Windows 上同步命令跑在主线程，WebView2 建窗口要等主线程的消息循环，
// 两边互等就死锁，新窗口只剩一块白（Tauri 文档 WebviewWindowBuilder::new 的说明）。
#[tauri::command]
async fn open_editor_window(
    app: AppHandle,
    registry: State<'_, WindowRegistry>,
    path: Option<String>,
    new_title: Option<String>,
    target_save_path: Option<String>,
) -> Result<String, String> {
    spawn_or_focus_editor(
        &app,
        &registry,
        WindowLaunchSpec {
            path,
            new_title,
            target_save_path,
        },
    )
}

#[tauri::command]
async fn open_launcher_window(app: AppHandle) -> Result<(), String> {
    spawn_or_focus_launcher(&app)
}

#[tauri::command]
fn projects_list(
    app: AppHandle,
    registry: State<'_, WindowRegistry>,
) -> projects::ProjectListResponse {
    let open_keys = active_open_path_keys(&registry);
    projects::list_projects(&app, &open_keys)
}

#[tauri::command]
fn projects_toggle_pin(app: AppHandle, path: String) -> Result<bool, String> {
    let pinned = projects::toggle_pin(&app, &path)?;
    emit_projects_changed(&app);
    Ok(pinned)
}

#[tauri::command]
fn projects_remove_from_list(app: AppHandle, path: String) -> Result<(), String> {
    projects::remove_from_list(&app, &path)?;
    emit_projects_changed(&app);
    Ok(())
}

#[tauri::command]
fn projects_add_folder(app: AppHandle, path: String) -> Result<(), String> {
    projects::add_folder(&app, &path)?;
    emit_projects_changed(&app);
    Ok(())
}

#[tauri::command]
fn projects_remove_folder(app: AppHandle, path: String) -> Result<(), String> {
    projects::remove_folder(&app, &path)?;
    emit_projects_changed(&app);
    Ok(())
}

#[tauri::command]
fn projects_rename_file(app: AppHandle, path: String, new_name: String) -> Result<String, String> {
    let next = projects::rename_project_file(&app, &path, &new_name)?;
    emit_projects_changed(&app);
    Ok(next)
}

#[tauri::command]
fn projects_reveal_in_explorer(path: String) -> Result<(), String> {
    projects::reveal_in_explorer(&path)
}

#[tauri::command]
fn read_project_file(path: String) -> Result<ProjectFileData, String> {
    let target = PathBuf::from(&path);
    if !target.is_file() {
        return Err(format!("文件不存在: {path}"));
    }
    let bytes = fs::read(&target).map_err(|e| format!("无法读取文件: {e}"))?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project.sb3")
        .to_string();
    Ok(ProjectFileData { path, name, bytes })
}

#[tauri::command]
fn write_file_atomic(path: String, bytes: Vec<u8>) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建目标目录: {e}"))?;
    }
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project.sb3");
    let tmp = target.with_file_name(format!(".{file_name}.gandi3-tmp-{}", std::process::id()));
    fs::write(&tmp, &bytes).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        fs::write(&target, &bytes).map_err(|e| format!("写入文件失败 ({err}): {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn cli_get_status() -> cli::CliStatus {
    cli::get_status()
}

#[tauri::command]
fn cli_connect_desktop(
    app: AppHandle,
    editor_id: String,
    title: String,
    previous: Option<String>,
    editor_origin: String,
    explicit_approve: bool,
) -> Result<Value, String> {
    cli::connect_desktop(
        &app,
        editor_id,
        title,
        previous,
        editor_origin,
        explicit_approve,
    )
}

#[tauri::command]
fn cli_revoke_desktop() -> Result<(), String> {
    cli::revoke_desktop()
}

#[tauri::command]
fn cli_dismiss_up(state: State<'_, SharedCliWatcher>, request_id: String) {
    if let Ok(mut dismissed) = state.0.dismissed_requests.lock() {
        dismissed.insert(request_id);
    }
}

#[tauri::command]
fn cli_shim_status(app: AppHandle) -> cli::CliShimStatus {
    cli::shim_status(&app)
}

#[tauri::command]
fn cli_ensure_shim(app: AppHandle, force: bool) -> Result<cli::CliShimStatus, String> {
    cli::ensure_cli_shim(&app, force)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_file = find_sb3_arg(std::env::args().skip(1));
    let watcher_state = Arc::new(cli::CliWatcherState::default());

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let registry = app.state::<WindowRegistry>();
            if let Some(file_path) = find_sb3_arg(argv.iter().skip(1)) {
                let _ = spawn_or_focus_editor(
                    app,
                    &registry,
                    WindowLaunchSpec {
                        path: Some(file_path),
                        new_title: None,
                        target_save_path: None,
                    },
                );
            } else {
                let _ = spawn_or_focus_launcher(app);
            }
        }))
        .manage(WindowRegistry::default())
        .manage(SharedCliWatcher(Arc::clone(&watcher_state)))
        .setup(move |app| {
            let handle = app.handle().clone();
            cli::start_up_watcher(handle.clone(), Arc::clone(&watcher_state));
            // 后台自动注册内置 `gandi` CLI 命令垫片，不阻塞首屏启动
            thread::spawn(move || {
                let _ = cli::ensure_cli_shim(&handle, false);
            });

            // 若通过双击 .sb3 启动，直接打开该作品的编辑器窗口，避免先停在项目管理器
            if let Some(file_path) = initial_file {
                let registry = app.state::<WindowRegistry>();
                let _ = spawn_or_focus_editor(
                    app.handle(),
                    &registry,
                    WindowLaunchSpec {
                        path: Some(file_path),
                        new_title: None,
                        target_save_path: None,
                    },
                );
                if let Some(launcher) = app.get_webview_window("launcher") {
                    let _ = launcher.close();
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_window_launch_spec,
            set_window_bound_project,
            open_editor_window,
            open_launcher_window,
            projects_list,
            projects_toggle_pin,
            projects_remove_from_list,
            projects_add_folder,
            projects_remove_folder,
            projects_rename_file,
            projects_reveal_in_explorer,
            read_project_file,
            write_file_atomic,
            cli_get_status,
            cli_connect_desktop,
            cli_revoke_desktop,
            cli_dismiss_up,
            cli_shim_status,
            cli_ensure_shim,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gandi 3 desktop application");
}
