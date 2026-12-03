//! Windows 原生透明分层拖拽幽灵窗口（Drag Ghost）：
//!
//! 当用户在主窗口与独立子窗口之间跨 OS 窗口拖动积木或造型组件时，
//! 光标离开任意窗口进入桌面空白区域或跨屏间隙时，DOM 渲染无法覆盖窗口外区域。
//! 本模块维护一个全局复用的 `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE`
//! 顶层窗口，通过 `UpdateLayeredWindow` 呈现带完整 Alpha 通道的半透明预览图，
//! 并以 120Hz 轮询 `GetCursorPos` + `GetAsyncKeyState(VK_LBUTTON)` 实时跟随光标、
//! 在左键松开时自动隐藏并通知前端收尾拖拽。

#[cfg(windows)]
mod imp {
    use serde::Serialize;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::sync::atomic::{AtomicIsize, AtomicU64, Ordering};
    use std::sync::Once;
    use std::thread;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        BLENDFUNCTION, DIB_RGB_COLORS, HGDIOBJ,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, GetCursorPos, RegisterClassW, SetWindowPos, ShowWindow,
        UpdateLayeredWindow, HWND_TOPMOST, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOSIZE,
        SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WNDCLASSW, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const GHOST_CLASS: PCWSTR = w!("GandiDragGhostWindow");
    static REGISTER_CLASS: Once = Once::new();
    static GHOST_HWND: AtomicIsize = AtomicIsize::new(0);
    static GHOST_GEN: AtomicU64 = AtomicU64::new(0);

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct GhostReleasePayload {
        phys_x: i32,
        phys_y: i32,
    }

    unsafe extern "system" fn ghost_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    unsafe fn ensure_ghost_hwnd() -> Result<HWND, String> {
        let existing = GHOST_HWND.load(Ordering::SeqCst);
        if existing != 0 {
            return Ok(HWND(existing as *mut c_void));
        }

        let hinstance = unsafe { GetModuleHandleW(None) }
            .map_err(|e| format!("GetModuleHandleW failed: {e}"))?;

        REGISTER_CLASS.call_once(|| {
            let wc = WNDCLASSW {
                lpfnWndProc: Some(ghost_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: GHOST_CLASS,
                ..Default::default()
            };
            unsafe {
                let _ = RegisterClassW(&wc);
            }
        });

        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOPMOST
                    | WS_EX_TOOLWINDOW
                    | WS_EX_NOACTIVATE,
                GHOST_CLASS,
                w!(""),
                WS_POPUP,
                -10000,
                -10000,
                1,
                1,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
        }
        .map_err(|e| format!("CreateWindowExW(drag ghost) failed: {e}"))?;

        GHOST_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
        Ok(hwnd)
    }

    unsafe fn paint_layered_rgba(
        hwnd: HWND,
        rgba: &[u8],
        width: u32,
        height: u32,
        dst_x: i32,
        dst_y: i32,
    ) -> Result<(), String> {
        let screen_dc = unsafe { GetDC(None) };
        if screen_dc.is_invalid() {
            return Err("GetDC(None) failed".to_string());
        }
        let mem_dc = unsafe { CreateCompatibleDC(Some(screen_dc)) };
        if mem_dc.is_invalid() {
            unsafe {
                let _ = ReleaseDC(None, screen_dc);
            }
            return Err("CreateCompatibleDC failed".to_string());
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32), // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bits: *mut c_void = std::ptr::null_mut();
        let hbmp = unsafe { CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) };
        let hbmp = match hbmp {
            Ok(b) if !bits.is_null() => b,
            Ok(b) => {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(b.0));
                    let _ = DeleteDC(mem_dc);
                    let _ = ReleaseDC(None, screen_dc);
                }
                return Err("CreateDIBSection returned null bits".to_string());
            }
            Err(e) => {
                unsafe {
                    let _ = DeleteDC(mem_dc);
                    let _ = ReleaseDC(None, screen_dc);
                }
                return Err(format!("CreateDIBSection failed: {e}"));
            }
        };

        // RGBA -> premultiplied BGRA
        let pixel_count = (width as usize) * (height as usize);
        let dst = unsafe { std::slice::from_raw_parts_mut(bits as *mut u8, pixel_count * 4) };
        for i in 0..pixel_count {
            let off = i * 4;
            let r = rgba[off] as u32;
            let g = rgba[off + 1] as u32;
            let b = rgba[off + 2] as u32;
            let a = rgba[off + 3] as u32;
            dst[off] = ((b * a + 127) / 255) as u8;
            dst[off + 1] = ((g * a + 127) / 255) as u8;
            dst[off + 2] = ((r * a + 127) / 255) as u8;
            dst[off + 3] = a as u8;
        }

        let old_obj = unsafe { SelectObject(mem_dc, HGDIOBJ(hbmp.0)) };
        let dst_pt = POINT { x: dst_x, y: dst_y };
        let src_pt = POINT { x: 0, y: 0 };
        let size = SIZE {
            cx: width as i32,
            cy: height as i32,
        };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };

        let update_res = unsafe {
            UpdateLayeredWindow(
                hwnd,
                Some(screen_dc),
                Some(&dst_pt),
                Some(&size),
                Some(mem_dc),
                Some(&src_pt),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            )
        };

        unsafe {
            let _ = SelectObject(mem_dc, old_obj);
            let _ = DeleteObject(HGDIOBJ(hbmp.0));
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
        }

        update_res.map_err(|e| format!("UpdateLayeredWindow failed: {e}"))
    }

    pub fn show(
        window: WebviewWindow,
        rgba: Vec<u8>,
        width: u32,
        height: u32,
        grab_x: f64,
        grab_y: f64,
    ) -> Result<(), String> {
        if width == 0 || height == 0 || width > 2048 || height > 2048 {
            return Err("Invalid drag ghost dimensions".to_string());
        }
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|v| v.checked_mul(4))
            .ok_or_else(|| "Dimension overflow".to_string())?;
        if rgba.len() != expected {
            return Err(format!(
                "RGBA buffer length mismatch: got {}, expected {}",
                rgba.len(),
                expected
            ));
        }

        // 如果左键此刻已松开，直接跳过展示，避免异步延迟导致幽灵闪现。
        let lbutton_down = unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
        if !lbutton_down {
            return Ok(());
        }

        let gen = GHOST_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        let gx = grab_x.round() as i32;
        let gy = grab_y.round() as i32;
        let app: AppHandle = window.app_handle().clone();
        let app_for_closure = app.clone();
        let label = window.label().to_string();

        app.run_on_main_thread(move || {
            if GHOST_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let hwnd = match unsafe { ensure_ghost_hwnd() } {
                Ok(h) => h,
                Err(e) => {
                    eprintln!("[drag-ghost] {e}");
                    return;
                }
            };

            let mut pt = POINT::default();
            let _ = unsafe { GetCursorPos(&mut pt) };
            let dst_x = pt.x - gx;
            let dst_y = pt.y - gy;

            if let Err(e) = unsafe { paint_layered_rgba(hwnd, &rgba, width, height, dst_x, dst_y) }
            {
                eprintln!("[drag-ghost] {e}");
                return;
            }

            unsafe {
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    dst_x,
                    dst_y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE,
                );
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }

            let hwnd_raw = hwnd.0 as isize;
            let app_clone = app_for_closure.clone();
            thread::spawn(move || {
                let mut last_x = dst_x;
                let mut last_y = dst_y;
                loop {
                    thread::sleep(Duration::from_millis(8));
                    if GHOST_GEN.load(Ordering::SeqCst) != gen {
                        return;
                    }
                    let down = unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 };
                    let mut cur = POINT::default();
                    let _ = unsafe { GetCursorPos(&mut cur) };
                    if !down {
                        if GHOST_GEN.load(Ordering::SeqCst) == gen {
                            GHOST_GEN.fetch_add(1, Ordering::SeqCst);
                            let app_hide = app_clone.clone();
                            let _ = app_clone.run_on_main_thread(move || {
                                let h = HWND(hwnd_raw as *mut c_void);
                                unsafe {
                                    let _ = ShowWindow(h, SW_HIDE);
                                }
                            });
                            if let Some(win) = app_hide.get_webview_window(&label) {
                                let _ = win.emit(
                                    "gandi://drag-ghost-release",
                                    GhostReleasePayload {
                                        phys_x: cur.x,
                                        phys_y: cur.y,
                                    },
                                );
                            }
                        }
                        return;
                    }
                    let nx = cur.x - gx;
                    let ny = cur.y - gy;
                    if nx != last_x || ny != last_y {
                        last_x = nx;
                        last_y = ny;
                        let h = HWND(hwnd_raw as *mut c_void);
                        unsafe {
                            let _ = SetWindowPos(
                                h,
                                None,
                                nx,
                                ny,
                                0,
                                0,
                                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                            );
                        }
                    }
                }
            });
        })
        .map_err(|e| format!("run_on_main_thread failed: {e}"))
    }

    pub fn hide(window: WebviewWindow) -> Result<(), String> {
        GHOST_GEN.fetch_add(1, Ordering::SeqCst);
        let hwnd_raw = GHOST_HWND.load(Ordering::SeqCst);
        if hwnd_raw == 0 {
            return Ok(());
        }
        window
            .app_handle()
            .run_on_main_thread(move || {
                let h = HWND(hwnd_raw as *mut c_void);
                unsafe {
                    let _ = ShowWindow(h, SW_HIDE);
                }
            })
            .map_err(|e| format!("run_on_main_thread failed: {e}"))
    }
}

#[cfg(not(windows))]
mod imp {
    use tauri::WebviewWindow;

    pub fn show(
        _window: WebviewWindow,
        _rgba: Vec<u8>,
        _width: u32,
        _height: u32,
        _grab_x: f64,
        _grab_y: f64,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn hide(_window: WebviewWindow) -> Result<(), String> {
        Ok(())
    }
}

#[tauri::command]
pub fn drag_ghost_show(
    window: tauri::WebviewWindow,
    rgba: Vec<u8>,
    width: u32,
    height: u32,
    grab_x: f64,
    grab_y: f64,
) -> Result<(), String> {
    imp::show(window, rgba, width, height, grab_x, grab_y)
}

#[tauri::command]
pub fn drag_ghost_hide(window: tauri::WebviewWindow) -> Result<(), String> {
    imp::hide(window)
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CrossEditorDropPayload {
    source_label: String,
    drop_id: String,
    kind: String,
    payload: String,
    screen_x: f64,
    screen_y: f64,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CrossEditorDropAckPayload {
    drop_id: String,
    action: String,
}

/// 将积木或画板组件的跨编辑器拖放数据中继给除源窗口外的其他编辑器窗口。
#[tauri::command]
pub fn cross_editor_drop(
    window: tauri::WebviewWindow,
    drop_id: String,
    kind: String,
    payload: String,
    screen_x: f64,
    screen_y: f64,
) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    let source_label = window.label().to_string();
    let msg = CrossEditorDropPayload {
        source_label: source_label.clone(),
        drop_id,
        kind,
        payload,
        screen_x,
        screen_y,
    };
    for (label, target) in window.app_handle().webview_windows() {
        if label == source_label {
            continue;
        }
        if label.starts_with("editor-") || label == "main" {
            let _ = target.emit("gandi://cross-editor-drop", msg.clone());
        }
    }
    Ok(())
}

/// 目标编辑器处理完跨编辑器拖放后回传结果（例如落到目标编辑器积木栏时通知源编辑器删除原积木）。
#[tauri::command]
pub fn cross_editor_drop_ack(
    window: tauri::WebviewWindow,
    target_label: String,
    drop_id: String,
    action: String,
) -> Result<(), String> {
    use tauri::{Emitter, Manager};
    if let Some(target) = window.app_handle().get_webview_window(&target_label) {
        let _ = target.emit(
            "gandi://cross-editor-drop-ack",
            CrossEditorDropAckPayload { drop_id, action },
        );
    }
    Ok(())
}
