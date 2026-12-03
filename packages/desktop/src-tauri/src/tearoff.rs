//! Windows 原生无边框同源独立子窗口（Tear-off Window）管理。
//!
//! 能力：
//! 1. 拦截 WebView2 `NewWindowRequested`（仅 `gandi-tearoff:<token>`），用主 WebView 的同一个
//!    `ICoreWebView2Environment` 在无边框 Win32 顶层窗口中承载同源子文档；
//! 2. 支持最小化、最大化/还原、始终置顶（图钉）、所在显示器原生全屏；
//! 3. 拖拽过程由 Win32 `GetCursorPos` + `GetAsyncKeyState(VK_LBUTTON)` + `SetWindowPos` 高频驱动：
//!    - 拖入主窗口范围内时**无需松手**，直接隐藏独立窗口并实时切换回主窗口悬浮窗继续跟随光标；
//!    - 未松手再次拖出主窗口边界时，立刻切回独立窗口继续拖动；全程一次按下、一次松开、绝不中断。

#[cfg(windows)]
mod imp {
    use serde::Serialize;
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::thread;
    use std::time::Duration;
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2NavigationStartingEventArgs,
        ICoreWebView2NewWindowRequestedEventArgs, ICoreWebView2NewWindowRequestedEventArgs2,
        ICoreWebView2WebMessageReceivedEventArgs, ICoreWebView2_2,
    };
    use webview2_com::{
        CreateCoreWebView2ControllerCompletedHandler, NavigationStartingEventHandler,
        NewWindowRequestedEventHandler, WebMessageReceivedEventHandler,
    };
    use windows::core::{w, Interface, PCWSTR, PWSTR};
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE,
        DWMWCP_DONOTROUND, DWMWCP_ROUND,
    };
    use windows::Win32::Graphics::Gdi::{
        ClientToScreen, CreateSolidBrush, GetMonitorInfoW, MonitorFromPoint, MonitorFromRect,
        MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL,
        MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Controls::MARGINS;
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, ReleaseCapture, VK_LBUTTON};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetCursorPos,
        GetWindowLongPtrW, GetWindowRect, IsIconic, IsZoomed, LoadCursorW, PostMessageW,
        RegisterClassExW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, SetWindowTextW,
        ShowWindow, CS_HREDRAW, CS_VREDRAW, GWLP_USERDATA, HTBOTTOM, HTBOTTOMLEFT, HTBOTTOMRIGHT,
        HTCAPTION, HTCLIENT, HTLEFT, HTRIGHT, HTTOP, HTTOPLEFT, HTTOPRIGHT, HWND_NOTOPMOST,
        HWND_TOP, HWND_TOPMOST, IDC_ARROW, MINMAXINFO, NCCALCSIZE_PARAMS, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE,
        SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, SW_SHOWNA, WM_APP, WM_CLOSE, WM_GETMINMAXINFO,
        WM_NCCALCSIZE, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_SIZE, WNDCLASSEXW,
        WS_CLIPCHILDREN, WS_EX_APPWINDOW, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_THICKFRAME,
    };

    const TEAROFF_NAME_PREFIX: &str = "gandi-tearoff:";
    const TEAROFF_CLASS_NAME: PCWSTR = w!("Gandi3TearoffWindowClass");
    const WM_APP_DESTROY_TEAROFF: u32 = WM_APP + 41;
    const RESIZE_BORDER_PX: i32 = 6;
    const MERGE_INSET_PX: i32 = 10;

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffReadyPayload {
        token: String,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffLiveMergePayload {
        token: String,
        rel_x: f64,
        rel_y: f64,
        width: f64,
        height: f64,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffLiveMovePayload {
        token: String,
        rel_x: f64,
        rel_y: f64,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffLiveDetachPayload {
        token: String,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SwappedPlacement {
        pub screen_x: f64,
        pub screen_y: f64,
        pub width: f64,
        pub height: f64,
        pub always_on_top: bool,
        pub maximized: bool,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffDragEndPayload {
        token: String,
        merged: bool,
        rel_x: f64,
        rel_y: f64,
        screen_x: f64,
        screen_y: f64,
        width: f64,
        height: f64,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffCloseRequestPayload {
        token: String,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffResizedPayload {
        token: String,
        width: f64,
        height: f64,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffMaximizedPayload {
        token: String,
        maximized: bool,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TearoffFullscreenPayload {
        token: String,
        fullscreen: bool,
    }

    #[derive(Clone, Copy)]
    struct FullscreenRestore {
        rect: RECT,
        was_maximized: bool,
        was_always_on_top: bool,
    }

    #[derive(Clone)]
    struct TearoffRecord {
        child_hwnd: isize,
        parent_hwnd: isize,
        parent_label: String,
        always_on_top: bool,
        fullscreen: Option<FullscreenRestore>,
        normal_width_phys: i32,
        normal_height_phys: i32,
    }

    struct TearoffWndData {
        token: String,
        parent_label: String,
        app: AppHandle,
        controller: Option<ICoreWebView2Controller>,
    }

    struct ReloadPlaceholder {
        old_token: String,
        rect: RECT,
        always_on_top: bool,
        maximized: bool,
    }

    struct TearoffRegistry {
        records: Mutex<HashMap<String, TearoffRecord>>,
        /// 刷新期间留在屏幕上的旧子窗口占位表：`(parent_label, window_id) -> ReloadPlaceholder`
        reloading: Mutex<HashMap<(String, String), ReloadPlaceholder>>,
        drag_gen: AtomicU64,
        drag_cancel: Mutex<Option<Arc<AtomicBool>>>,
        auto_merge: AtomicBool,
        no_merge_when_pinned: AtomicBool,
    }

    impl TearoffRegistry {
        fn new() -> Self {
            Self {
                records: Mutex::new(HashMap::new()),
                reloading: Mutex::new(HashMap::new()),
                drag_gen: AtomicU64::new(1),
                drag_cancel: Mutex::new(None),
                auto_merge: AtomicBool::new(true),
                no_merge_when_pinned: AtomicBool::new(true),
            }
        }
    }

    static REGISTRY: OnceLock<TearoffRegistry> = OnceLock::new();
    static CLASS_REGISTERED: OnceLock<()> = OnceLock::new();

    fn registry() -> &'static TearoffRegistry {
        REGISTRY.get_or_init(TearoffRegistry::new)
    }

    fn hwnd_from_isize(raw: isize) -> HWND {
        HWND(raw as *mut c_void)
    }

    fn dpi_scale(hwnd: HWND) -> f64 {
        let dpi = unsafe { GetDpiForWindow(hwnd) };
        if dpi == 0 {
            1.0
        } else {
            f64::from(dpi) / 96.0
        }
    }

    fn emit_to_parent<S: Serialize + Clone>(
        app: &AppHandle,
        parent_label: &str,
        event: &str,
        payload: S,
    ) {
        if let Some(win) = app.get_webview_window(parent_label) {
            let _ = win.emit(event, payload);
        }
    }

    fn is_token_fullscreen(token: &str) -> bool {
        registry()
            .records
            .lock()
            .ok()
            .and_then(|map| map.get(token).map(|r| r.fullscreen.is_some()))
            .unwrap_or(false)
    }

    fn ensure_window_class() {
        CLASS_REGISTERED.get_or_init(|| unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let brush = CreateSolidBrush(COLORREF(0x001F1916)); // 深色底 #16191f（BGR）
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(tearoff_wnd_proc),
                hInstance: hinstance.into(),
                hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                hbrBackground: brush,
                lpszClassName: TEAROFF_CLASS_NAME,
                ..Default::default()
            };
            let _ = RegisterClassExW(&wc);
        });
    }

    unsafe extern "system" fn tearoff_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_NCCALCSIZE => {
                if wparam.0 != 0 {
                    // 无边框 WS_THICKFRAME 窗口最大化时，Windows 会向屏幕外扩展约 8px 隐形缩放边框；
                    // 若直接返回 0 会导致顶栏与四边被截断到屏幕外。这里将最大化客户区夹紧到显示器工作区 rcWork。
                    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut TearoffWndData;
                    let fullscreen = !ptr.is_null() && is_token_fullscreen(&(*ptr).token);
                    if !fullscreen && IsZoomed(hwnd).as_bool() {
                        let params = lparam.0 as *mut NCCALCSIZE_PARAMS;
                        if !params.is_null() {
                            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                            let mut mi = MONITORINFO {
                                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                                ..Default::default()
                            };
                            if GetMonitorInfoW(monitor, &mut mi).as_bool() {
                                (*params).rgrc[0] = mi.rcWork;
                            }
                        }
                    }
                    return LRESULT(0);
                }
            }
            WM_NCHITTEST => {
                // 全屏或最大化时禁用四边缩放命中，交给 WebView2 正常交互
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut TearoffWndData;
                let fullscreen = !ptr.is_null() && is_token_fullscreen(&(*ptr).token);
                if fullscreen || IsZoomed(hwnd).as_bool() {
                    return LRESULT(HTCLIENT as isize);
                }
                let x = (lparam.0 & 0xFFFF) as i16 as i32;
                let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect).is_ok() {
                    let scale = dpi_scale(hwnd);
                    let border = ((RESIZE_BORDER_PX as f64) * scale).round() as i32;
                    let left = x < rect.left + border;
                    let right = x >= rect.right - border;
                    let top = y < rect.top + border;
                    let bottom = y >= rect.bottom - border;
                    let hit = match (left, right, top, bottom) {
                        (true, _, true, _) => HTTOPLEFT,
                        (_, true, true, _) => HTTOPRIGHT,
                        (true, _, _, true) => HTBOTTOMLEFT,
                        (_, true, _, true) => HTBOTTOMRIGHT,
                        (true, _, _, _) => HTLEFT,
                        (_, true, _, _) => HTRIGHT,
                        (_, _, true, _) => HTTOP,
                        (_, _, _, true) => HTBOTTOM,
                        _ => HTCLIENT,
                    };
                    if hit != HTCLIENT {
                        return LRESULT(hit as isize);
                    }
                }
                return LRESULT(HTCLIENT as isize);
            }
            WM_GETMINMAXINFO => {
                let mmi = lparam.0 as *mut MINMAXINFO;
                if !mmi.is_null() {
                    let scale = dpi_scale(hwnd);
                    (*mmi).ptMinTrackSize.x = (240.0 * scale).round() as i32;
                    (*mmi).ptMinTrackSize.y = (160.0 * scale).round() as i32;
                }
                return LRESULT(0);
            }
            WM_SIZE => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut TearoffWndData;
                if !ptr.is_null() {
                    let data = &*ptr;
                    let mut rect = RECT::default();
                    if GetClientRect(hwnd, &mut rect).is_ok() {
                        if let Some(ref ctrl) = data.controller {
                            let _ = ctrl.SetBounds(rect);
                        }
                        let zoomed = IsZoomed(hwnd).as_bool();
                        let fullscreen = is_token_fullscreen(&data.token);
                        emit_to_parent(
                            &data.app,
                            &data.parent_label,
                            "gandi://tearoff-maximized",
                            TearoffMaximizedPayload {
                                token: data.token.clone(),
                                maximized: zoomed,
                            },
                        );
                        let w_phys = (rect.right - rect.left).max(0);
                        let h_phys = (rect.bottom - rect.top).max(0);
                        if !zoomed && !fullscreen && w_phys > 10 && h_phys > 10 {
                            if let Ok(mut map) = registry().records.lock() {
                                if let Some(rec) = map.get_mut(&data.token) {
                                    rec.normal_width_phys = w_phys;
                                    rec.normal_height_phys = h_phys;
                                }
                            }
                            let scale = dpi_scale(hwnd);
                            let w_css = f64::from(w_phys) / scale;
                            let h_css = f64::from(h_phys) / scale;
                            emit_to_parent(
                                &data.app,
                                &data.parent_label,
                                "gandi://tearoff-resized",
                                TearoffResizedPayload {
                                    token: data.token.clone(),
                                    width: w_css,
                                    height: h_css,
                                },
                            );
                        }
                    }
                }
                return LRESULT(0);
            }
            WM_CLOSE => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut TearoffWndData;
                if !ptr.is_null() {
                    let data = &*ptr;
                    emit_to_parent(
                        &data.app,
                        &data.parent_label,
                        "gandi://tearoff-close-request",
                        TearoffCloseRequestPayload {
                            token: data.token.clone(),
                        },
                    );
                }
                return LRESULT(0);
            }
            WM_APP_DESTROY_TEAROFF => {
                let _ = DestroyWindow(hwnd);
                return LRESULT(0);
            }
            WM_NCDESTROY => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut TearoffWndData;
                if !ptr.is_null() {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    let mut data = Box::from_raw(ptr);
                    if let Some(ctrl) = data.controller.take() {
                        let _ = ctrl.Close();
                    }
                    if let Ok(mut map) = registry().records.lock() {
                        map.remove(&data.token);
                    }
                }
            }
            _ => {}
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    fn set_corner_preference(hwnd: HWND, round: bool) {
        unsafe {
            let pref = if round {
                DWMWCP_ROUND
            } else {
                DWMWCP_DONOTROUND
            };
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&pref as *const _) as *const c_void,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }

    fn create_tearoff_hwnd() -> Result<HWND, String> {
        ensure_window_class();
        unsafe {
            let hinstance = GetModuleHandleW(None).unwrap_or_default();
            let hwnd = CreateWindowExW(
                WS_EX_APPWINDOW,
                TEAROFF_CLASS_NAME,
                w!("Gandi 3"),
                WS_POPUP | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_CLIPCHILDREN,
                -32000,
                -32000,
                480,
                360,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
            .map_err(|e| format!("CreateWindowExW failed: {e}"))?;

            set_corner_preference(hwnd, true);
            let margins = MARGINS {
                cxLeftWidth: 1,
                cxRightWidth: 1,
                cyTopHeight: 1,
                cyBottomHeight: 1,
            };
            let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
            Ok(hwnd)
        }
    }

    /// 为主窗口提供可靠的 Win32 原生标题栏拖动：
    /// 先激活前台、释放 WebView2 子窗口捕获，并带上真实屏幕光标坐标发送 WM_NCLBUTTONDOWN(HTCAPTION)，
    /// 避免 Tauri 默认 startDragging() 在刚从独立子窗口切回或最大化态下偶尔静默失效。
    pub fn start_native_window_drag(win: &WebviewWindow) -> Result<(), String> {
        let hwnd = win.hwnd().map_err(|e| e.to_string())?;
        let hwnd = HWND(hwnd.0);
        unsafe {
            let _ = SetForegroundWindow(hwnd);
            let _ = ReleaseCapture();
            let mut pt = POINT::default();
            let _ = GetCursorPos(&mut pt);
            let lparam = LPARAM((((pt.y as i16) as u16 as isize) << 16) | ((pt.x as i16) as u16 as isize));
            let _ = PostMessageW(
                Some(hwnd),
                WM_NCLBUTTONDOWN,
                WPARAM(HTCAPTION as usize),
                lparam,
            );
        }
        Ok(())
    }

    pub fn install_on_editor_window(app: &AppHandle, win: &WebviewWindow) {
        let app_handle = app.clone();
        let parent_label = win.label().to_string();
        let parent_hwnd_raw = win.hwnd().map(|h| h.0 as isize).unwrap_or(0);
        if parent_hwnd_raw == 0 {
            return;
        }

        let _ = win.with_webview(move |webview| {
            let controller = webview.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                return;
            };
            let Ok(core2) = core.cast::<ICoreWebView2_2>() else {
                return;
            };
            let Ok(env) = (unsafe { core2.Environment() }) else {
                return;
            };

            let handler = NewWindowRequestedEventHandler::create(Box::new(
                move |_sender, args: Option<ICoreWebView2NewWindowRequestedEventArgs>| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let Ok(args2) = args.cast::<ICoreWebView2NewWindowRequestedEventArgs2>() else {
                        return Ok(());
                    };
                    let mut name_ptr = PWSTR::null();
                    if unsafe { args2.Name(&mut name_ptr) }.is_err() {
                        return Ok(());
                    }
                    let name = unsafe { name_ptr.to_string().unwrap_or_default() };
                    let Some(token) = name.strip_prefix(TEAROFF_NAME_PREFIX) else {
                        return Ok(());
                    };
                    let token = token.to_string();
                    if token.is_empty() {
                        return Ok(());
                    }

                    let Ok(deferral) = (unsafe { args.GetDeferral() }) else {
                        return Ok(());
                    };
                    let Ok(child_hwnd) = create_tearoff_hwnd() else {
                        let _ = unsafe { deferral.Complete() };
                        return Ok(());
                    };

                    let data = Box::new(TearoffWndData {
                        token: token.clone(),
                        parent_label: parent_label.clone(),
                        app: app_handle.clone(),
                        controller: None,
                    });
                    unsafe {
                        SetWindowLongPtrW(child_hwnd, GWLP_USERDATA, Box::into_raw(data) as isize);
                    }

                    let app_clone = app_handle.clone();
                    let parent_label_clone = parent_label.clone();
                    let token_clone = token.clone();
                    let child_hwnd_raw = child_hwnd.0 as isize;
                    let deferral_for_cb = deferral.clone();

                    let created_handler = CreateCoreWebView2ControllerCompletedHandler::create(
                        Box::new(move |err, controller| {
                            let child_hwnd = hwnd_from_isize(child_hwnd_raw);
                            if err.is_ok() {
                                if let Some(ctrl) = controller {
                                    unsafe {
                                        let mut rect = RECT::default();
                                        let _ = GetClientRect(child_hwnd, &mut rect);
                                        let _ = ctrl.SetBounds(rect);
                                        let _ = ctrl.SetIsVisible(true);
                                        if let Ok(child_wv) = ctrl.CoreWebView2() {
                                            let msg_hwnd_raw = child_hwnd_raw;
                                            let msg_token = token_clone.clone();
                                            let msg_handler = WebMessageReceivedEventHandler::create(
                                                Box::new(move |_sender, msg_args: Option<ICoreWebView2WebMessageReceivedEventArgs>| {
                                                    let Some(msg_args) = msg_args else {
                                                        return Ok(());
                                                    };
                                                    let mut msg_ptr = PWSTR::null();
                                                    if msg_args.TryGetWebMessageAsString(&mut msg_ptr).is_err() {
                                                        return Ok(());
                                                    }
                                                    let msg = msg_ptr.to_string().unwrap_or_default();
                                                    let h = hwnd_from_isize(msg_hwnd_raw);
                                                    match msg.as_str() {
                                                        "reload-drag" => {
                                                            let mut pt = POINT::default();
                                                            let _ = GetCursorPos(&mut pt);
                                                            let lparam = LPARAM(
                                                                (((pt.y as i16 as u16) as usize) << 16) as isize
                                                                    | ((pt.x as i16 as u16) as usize) as isize,
                                                            );
                                                            let _ = SetForegroundWindow(h);
                                                            let _ = ReleaseCapture();
                                                            let _ = PostMessageW(
                                                                Some(h),
                                                                WM_NCLBUTTONDOWN,
                                                                WPARAM(HTCAPTION as usize),
                                                                lparam,
                                                            );
                                                        }
                                                        "reload-minimize" => {
                                                            let _ = ShowWindow(h, SW_MINIMIZE);
                                                        }
                                                        "reload-maximize" => {
                                                            if IsZoomed(h).as_bool() {
                                                                let _ = ShowWindow(h, SW_RESTORE);
                                                            } else {
                                                                let _ = ShowWindow(h, SW_MAXIMIZE);
                                                            }
                                                        }
                                                        "reload-close" => {
                                                            if let Ok(mut rmap) = registry().reloading.lock() {
                                                                rmap.retain(|_, ph| ph.old_token != msg_token);
                                                            }
                                                            let _ = PostMessageW(
                                                                Some(h),
                                                                WM_APP_DESTROY_TEAROFF,
                                                                WPARAM(0),
                                                                LPARAM(0),
                                                            );
                                                        }
                                                        _ => {}
                                                    }
                                                    Ok(())
                                                }),
                                            );
                                            let mut msg_token_out = 0i64;
                                            let _ = child_wv.add_WebMessageReceived(&msg_handler, &mut msg_token_out);

                                            // 拦截子窗口自身的刷新/导航（如右键刷新、F5、Ctrl+R）：
                                            // 放行首次 about:blank 初始化，之后任何导航直接 Cancel 防止子窗口变白，
                                            // 同时通知主窗口执行正常刷新流程（子窗口直接展示加载动画并原位换芯）。
                                            let nav_initialized = Arc::new(AtomicBool::new(false));
                                            let nav_app = app_clone.clone();
                                            let nav_parent = parent_label_clone.clone();
                                            let nav_handler = NavigationStartingEventHandler::create(
                                                Box::new(move |_sender, nav_args: Option<ICoreWebView2NavigationStartingEventArgs>| {
                                                    if !nav_initialized.swap(true, Ordering::SeqCst) {
                                                        return Ok(());
                                                    }
                                                    if let Some(nav_args) = nav_args {
                                                        let _ = nav_args.SetCancel(true);
                                                    }
                                                    emit_to_parent(
                                                        &nav_app,
                                                        &nav_parent,
                                                        "gandi://tearoff-reload-request",
                                                        (),
                                                    );
                                                    Ok(())
                                                }),
                                            );
                                            let mut nav_token_out = 0i64;
                                            let _ = child_wv.add_NavigationStarting(&nav_handler, &mut nav_token_out);

                                            let _ = args.SetNewWindow(&child_wv);
                                            let _ = args.SetHandled(true);
                                        }
                                        let ptr = GetWindowLongPtrW(child_hwnd, GWLP_USERDATA)
                                            as *mut TearoffWndData;
                                        if !ptr.is_null() {
                                            (*ptr).controller = Some(ctrl);
                                        }
                                    }
                                    if let Ok(mut map) = registry().records.lock() {
                                        map.insert(
                                            token_clone.clone(),
                                            TearoffRecord {
                                                child_hwnd: child_hwnd_raw,
                                                parent_hwnd: parent_hwnd_raw,
                                                parent_label: parent_label_clone.clone(),
                                                always_on_top: false,
                                                fullscreen: None,
                                                normal_width_phys: 480,
                                                normal_height_phys: 360,
                                            },
                                        );
                                    }
                                    emit_to_parent(
                                        &app_clone,
                                        &parent_label_clone,
                                        "gandi://tearoff-ready",
                                        TearoffReadyPayload {
                                            token: token_clone.clone(),
                                        },
                                    );
                                }
                            } else {
                                unsafe {
                                    let _ = DestroyWindow(child_hwnd);
                                }
                            }
                            let _ = unsafe { deferral_for_cb.Complete() };
                            Ok(())
                        }),
                    );

                    if unsafe { env.CreateCoreWebView2Controller(child_hwnd, &created_handler) }
                        .is_err()
                    {
                        unsafe {
                            let _ = DestroyWindow(child_hwnd);
                            let _ = deferral.Complete();
                        }
                    }
                    Ok(())
                },
            ));

            let mut token_cookie = 0i64;
            let _ = unsafe { core.add_NewWindowRequested(&handler, &mut token_cookie) };
        });
    }

    fn cancel_active_drag() {
        if let Ok(mut guard) = registry().drag_cancel.lock() {
            if let Some(flag) = guard.take() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    fn parent_client_screen_rect(parent_hwnd: HWND) -> Option<(i32, i32, i32, i32)> {
        unsafe {
            if IsIconic(parent_hwnd).as_bool() {
                return None;
            }
            let mut crect = RECT::default();
            let mut origin = POINT { x: 0, y: 0 };
            if GetClientRect(parent_hwnd, &mut crect).is_ok()
                && ClientToScreen(parent_hwnd, &mut origin).as_bool()
            {
                Some((
                    origin.x,
                    origin.y,
                    origin.x + (crect.right - crect.left),
                    origin.y + (crect.bottom - crect.top),
                ))
            } else {
                None
            }
        }
    }

    fn start_drag_loop(
        app: AppHandle,
        token: String,
        record: TearoffRecord,
        grab_x_css: f64,
        grab_y_css: f64,
    ) {
        cancel_active_drag();
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_clone = Arc::clone(&cancel);
        let gen = registry().drag_gen.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = registry().drag_cancel.lock() {
            *guard = Some(cancel);
        }

        thread::spawn(move || {
            let child_hwnd = hwnd_from_isize(record.child_hwnd);
            let parent_hwnd = hwnd_from_isize(record.parent_hwnd);
            let mut in_main = false;
            let mut last_rel: Option<(i32, i32)> = None;

            loop {
                if cancel_clone.load(Ordering::SeqCst) {
                    return;
                }
                let pressed =
                    unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000 != 0 };
                let mut pt = POINT::default();
                let has_pt = unsafe { GetCursorPos(&mut pt).is_ok() };

                let parent_scale = dpi_scale(parent_hwnd);
                let child_scale = dpi_scale(child_hwnd);
                let grab_x_phys = (grab_x_css * child_scale).round() as i32;
                let grab_y_phys = (grab_y_css * child_scale).round() as i32;

                let parent_rect = parent_client_screen_rect(parent_hwnd);
                let inset = ((MERGE_INSET_PX as f64) * parent_scale).round() as i32;

                let always_on_top_now = registry()
                    .records
                    .lock()
                    .ok()
                    .and_then(|map| map.get(&token).map(|r| r.always_on_top))
                    .unwrap_or(record.always_on_top);
                let auto_merge_enabled = registry().auto_merge.load(Ordering::SeqCst);
                let no_merge_when_pinned = registry().no_merge_when_pinned.load(Ordering::SeqCst);
                let allow_auto_merge =
                    auto_merge_enabled && !(always_on_top_now && no_merge_when_pinned);

                // 按客户端设置决定是否触发拖回主窗口自动合并；关闭自动合并或置顶禁止合并时，窗口始终保持独立。
                let next_in_main = if !allow_auto_merge {
                    false
                } else {
                    match (has_pt, parent_rect) {
                        (true, Some((l, t, r, b))) => {
                            if in_main {
                                pt.x >= l && pt.x <= r && pt.y >= t && pt.y <= b
                            } else {
                                pt.x >= l + inset
                                    && pt.x <= r - inset
                                    && pt.y >= t + inset
                                    && pt.y <= b - inset
                            }
                        }
                        _ => false,
                    }
                };

                if next_in_main && !in_main {
                    // 拖进主窗口：无需松手，立刻隐藏独立窗口并切换为主窗口内悬浮窗继续跟随光标
                    in_main = true;
                    last_rel = None;
                    let (w_css, h_css) = {
                        let mut cr = RECT::default();
                        unsafe {
                            if GetWindowRect(child_hwnd, &mut cr).is_ok() {
                                (
                                    f64::from((cr.right - cr.left).max(240)) / parent_scale,
                                    f64::from((cr.bottom - cr.top).max(160)) / parent_scale,
                                )
                            } else {
                                (480.0, 360.0)
                            }
                        }
                    };
                    unsafe {
                        let _ = ShowWindow(child_hwnd, SW_HIDE);
                    }
                    let (rel_x, rel_y) = if let Some((l, t, _, _)) = parent_rect {
                        (
                            f64::from(pt.x - l) / parent_scale - grab_x_css,
                            f64::from(pt.y - t) / parent_scale - grab_y_css,
                        )
                    } else {
                        (80.0, 80.0)
                    };
                    emit_to_parent(
                        &app,
                        &record.parent_label,
                        "gandi://tearoff-live-merge",
                        TearoffLiveMergePayload {
                            token: token.clone(),
                            rel_x,
                            rel_y,
                            width: w_css,
                            height: h_css,
                        },
                    );
                } else if !next_in_main && in_main {
                    // 按住不放再次拖出主窗口边界：立刻切回独立 Windows 窗口继续拖动
                    in_main = false;
                    last_rel = None;
                    let target_x = pt.x - grab_x_phys;
                    let target_y = pt.y - grab_y_phys;
                    let always_on_top = registry()
                        .records
                        .lock()
                        .ok()
                        .and_then(|map| map.get(&token).map(|r| r.always_on_top))
                        .unwrap_or(false);
                    unsafe {
                        let insert_after = if always_on_top {
                            HWND_TOPMOST
                        } else {
                            HWND_NOTOPMOST
                        };
                        let _ = SetWindowPos(
                            child_hwnd,
                            Some(insert_after),
                            target_x,
                            target_y,
                            0,
                            0,
                            SWP_NOSIZE | SWP_SHOWWINDOW | SWP_NOACTIVATE,
                        );
                        let _ = ShowWindow(child_hwnd, SW_SHOWNA);
                    }
                    emit_to_parent(
                        &app,
                        &record.parent_label,
                        "gandi://tearoff-live-detach",
                        TearoffLiveDetachPayload {
                            token: token.clone(),
                        },
                    );
                } else if has_pt {
                    if in_main {
                        if let Some((l, t, _, _)) = parent_rect {
                            let rel_x = f64::from(pt.x - l) / parent_scale - grab_x_css;
                            let rel_y = f64::from(pt.y - t) / parent_scale - grab_y_css;
                            let key = (rel_x.round() as i32, rel_y.round() as i32);
                            if last_rel != Some(key) {
                                last_rel = Some(key);
                                emit_to_parent(
                                    &app,
                                    &record.parent_label,
                                    "gandi://tearoff-live-move",
                                    TearoffLiveMovePayload {
                                        token: token.clone(),
                                        rel_x,
                                        rel_y,
                                    },
                                );
                            }
                        }
                    } else {
                        let target_x = pt.x - grab_x_phys;
                        let target_y = pt.y - grab_y_phys;
                        unsafe {
                            let _ = SetWindowPos(
                                child_hwnd,
                                None,
                                target_x,
                                target_y,
                                0,
                                0,
                                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                            );
                        }
                    }
                }

                if !pressed {
                    let mut cr = RECT::default();
                    let has_cr = unsafe { GetWindowRect(child_hwnd, &mut cr).is_ok() };
                    let (screen_x, screen_y, width, height) = if has_cr {
                        (
                            f64::from(cr.left) / parent_scale,
                            f64::from(cr.top) / parent_scale,
                            f64::from((cr.right - cr.left).max(240)) / parent_scale,
                            f64::from((cr.bottom - cr.top).max(160)) / parent_scale,
                        )
                    } else {
                        (120.0, 120.0, 480.0, 360.0)
                    };
                    let (rel_x, rel_y) = if let Some((l, t, _, _)) = parent_rect {
                        (
                            f64::from(pt.x - l) / parent_scale - grab_x_css,
                            f64::from(pt.y - t) / parent_scale - grab_y_css,
                        )
                    } else {
                        (80.0, 80.0)
                    };

                    emit_to_parent(
                        &app,
                        &record.parent_label,
                        "gandi://tearoff-drag-end",
                        TearoffDragEndPayload {
                            token: token.clone(),
                            merged: in_main,
                            rel_x,
                            rel_y,
                            screen_x,
                            screen_y,
                            width,
                            height,
                        },
                    );
                    let _ = gen;
                    return;
                }

                thread::sleep(Duration::from_millis(8));
            }
        });
    }

    pub fn show_and_drag(
        app: &AppHandle,
        token: String,
        title: String,
        width_css: f64,
        height_css: f64,
        grab_x_css: f64,
        grab_y_css: f64,
        always_on_top: bool,
    ) -> Result<(), String> {
        let record = {
            let mut map = registry()
                .records
                .lock()
                .map_err(|_| "tearoff registry poisoned".to_string())?;
            let rec = map
                .get_mut(&token)
                .ok_or_else(|| format!("tearoff window not found: {token}"))?;
            rec.always_on_top = always_on_top;
            rec.fullscreen = None;
            rec.clone()
        };

        let child_hwnd = hwnd_from_isize(record.child_hwnd);
        let parent_hwnd = hwnd_from_isize(record.parent_hwnd);
        let scale = dpi_scale(parent_hwnd);

        let mut pt = POINT::default();
        unsafe {
            let _ = GetCursorPos(&mut pt);
        }
        let w_phys = (width_css.max(240.0) * scale).round() as i32;
        let h_phys = (height_css.max(160.0) * scale).round() as i32;
        let x_phys = pt.x - (grab_x_css * scale).round() as i32;
        let y_phys = pt.y - (grab_y_css * scale).round() as i32;

        if let Ok(mut map) = registry().records.lock() {
            if let Some(rec) = map.get_mut(&token) {
                rec.normal_width_phys = w_phys;
                rec.normal_height_phys = h_phys;
            }
        }

        let wide_title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            set_corner_preference(child_hwnd, true);
            let _ = SetWindowTextW(child_hwnd, PCWSTR(wide_title.as_ptr()));
            let insert_after = if always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            let _ = SetWindowPos(
                child_hwnd,
                Some(insert_after),
                x_phys,
                y_phys,
                w_phys,
                h_phys,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            let _ = ShowWindow(child_hwnd, SW_SHOWNA);
        }

        start_drag_loop(app.clone(), token, record, grab_x_css, grab_y_css);
        Ok(())
    }

    /// 检查期望的物理窗口矩形是否位于当前可用显示器上；
    /// 若副屏已断开或分辨率变化导致窗口落在屏幕外，自动放回当前主屏幕工作区可见范围内。
    fn clamp_rect_to_available_screen(x: i32, y: i32, w: i32, h: i32) -> (i32, i32, i32, i32) {
        let w = w.max(240);
        let h = h.max(160);
        // 用标题栏所在的一条矩形检测是否在任何在线显示器上可见
        let title_rect = RECT {
            left: x + 24,
            top: y,
            right: x + w.max(80) - 24,
            bottom: y + 36,
        };
        unsafe {
            let mon = MonitorFromRect(&title_rect, MONITOR_DEFAULTTONULL);
            if !mon.is_invalid() {
                let mut mi = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetMonitorInfoW(mon, &mut mi).as_bool() {
                    let rc = mi.rcWork;
                    let rw = (rc.right - rc.left).max(240);
                    let rh = (rc.bottom - rc.top).max(160);
                    let cw = w.min(rw);
                    let ch = h.min(rh);
                    // 保证标题栏不被挤到屏幕上边缘之外，且水平至少有 120px 在该屏内
                    let cx = x.clamp(rc.left - cw + 120, rc.right - 120);
                    let cy = y.clamp(rc.top, (rc.bottom - 48).max(rc.top));
                    return (cx, cy, cw, ch);
                }
            }
            // 原显示器已不可用：全部回退到当前主屏幕工作区中央
            let primary = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
            let mut mi = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(primary, &mut mi).as_bool() {
                let rc = mi.rcWork;
                let rw = (rc.right - rc.left).max(240);
                let rh = (rc.bottom - rc.top).max(160);
                let cw = w.min(rw);
                let ch = h.min(rh);
                let cx = rc.left + (rw - cw) / 2;
                let cy = rc.top + (rh - ch) / 2;
                return (cx, cy, cw, ch);
            }
        }
        (x, y, w, h)
    }

    pub fn show_at(
        token: String,
        title: String,
        screen_x_css: f64,
        screen_y_css: f64,
        width_css: f64,
        height_css: f64,
        always_on_top: bool,
        maximized: bool,
    ) -> Result<SwappedPlacement, String> {
        let record = {
            let mut map = registry()
                .records
                .lock()
                .map_err(|_| "tearoff registry poisoned".to_string())?;
            let rec = map
                .get_mut(&token)
                .ok_or_else(|| format!("tearoff window not found: {token}"))?;
            rec.always_on_top = always_on_top;
            rec.fullscreen = None;
            rec.clone()
        };

        let child_hwnd = hwnd_from_isize(record.child_hwnd);
        let parent_hwnd = hwnd_from_isize(record.parent_hwnd);
        let scale = dpi_scale(parent_hwnd);

        let raw_w = (width_css.max(240.0) * scale).round() as i32;
        let raw_h = (height_css.max(160.0) * scale).round() as i32;
        let raw_x = (screen_x_css * scale).round() as i32;
        let raw_y = (screen_y_css * scale).round() as i32;
        let (x_phys, y_phys, w_phys, h_phys) =
            clamp_rect_to_available_screen(raw_x, raw_y, raw_w, raw_h);

        if let Ok(mut map) = registry().records.lock() {
            if let Some(rec) = map.get_mut(&token) {
                rec.normal_width_phys = w_phys;
                rec.normal_height_phys = h_phys;
            }
        }

        let wide_title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            set_corner_preference(child_hwnd, true);
            let _ = SetWindowTextW(child_hwnd, PCWSTR(wide_title.as_ptr()));
            let insert_after = if always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            let _ = SetWindowPos(
                child_hwnd,
                Some(insert_after),
                x_phys,
                y_phys,
                w_phys,
                h_phys,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            if maximized {
                let _ = ShowWindow(child_hwnd, SW_MAXIMIZE);
            } else {
                let _ = ShowWindow(child_hwnd, SW_SHOWNA);
            }
        }
        Ok(SwappedPlacement {
            screen_x: f64::from(x_phys) / scale,
            screen_y: f64::from(y_phys) / scale,
            width: f64::from(w_phys) / scale,
            height: f64::from(h_phys) / scale,
            always_on_top,
            maximized,
        })
    }

    /// 刷新前将活跃独立子窗口登记为占位窗（保留在屏幕上显示加载动画），其余空闲窗口直接销毁。
    pub fn mark_reloading(parent_label: &str, entries: Vec<(String, String)>) {
        cancel_active_drag();
        let keep_tokens: std::collections::HashSet<String> =
            entries.iter().map(|(_, tok)| tok.clone()).collect();

        let mut placeholders = Vec::new();
        let mut to_destroy = Vec::new();
        if let Ok(map) = registry().records.lock() {
            for (win_id, tok) in entries {
                if let Some(rec) = map.get(&tok) {
                    if rec.parent_label == parent_label {
                        let hwnd = hwnd_from_isize(rec.child_hwnd);
                        let mut rect = RECT::default();
                        let maximized = unsafe {
                            let _ = GetWindowRect(hwnd, &mut rect);
                            IsZoomed(hwnd).as_bool()
                        };
                        placeholders.push((
                            (parent_label.to_string(), win_id),
                            ReloadPlaceholder {
                                old_token: tok,
                                rect,
                                always_on_top: rec.always_on_top,
                                maximized,
                            },
                        ));
                    }
                }
            }
            for (tok, rec) in map.iter() {
                if rec.parent_label == parent_label && !keep_tokens.contains(tok) {
                    to_destroy.push(hwnd_from_isize(rec.child_hwnd));
                }
            }
        }

        if let Ok(mut rmap) = registry().reloading.lock() {
            rmap.retain(|(pl, _), _| pl != parent_label);
            for (k, v) in placeholders {
                rmap.insert(k, v);
            }
        }
        for hwnd in to_destroy {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_APP_DESTROY_TEAROFF, WPARAM(0), LPARAM(0));
            }
        }
    }

    /// 刷新后新页面加载完毕：把新创建的独立窗口精确摆到旧占位窗原位并显示，同一瞬间销毁旧占位窗。
    pub fn swap_into_reloading(
        parent_label: &str,
        window_id: String,
        new_token: String,
        title: String,
    ) -> Result<Option<SwappedPlacement>, String> {
        let placeholder = registry()
            .reloading
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&(parent_label.to_string(), window_id)));
        let Some(ph) = placeholder else {
            return Ok(None);
        };

        let (new_hwnd, parent_hwnd, old_hwnd) = {
            let mut map = registry()
                .records
                .lock()
                .map_err(|_| "tearoff registry poisoned".to_string())?;
            let old_hwnd = map.get(&ph.old_token).map(|r| hwnd_from_isize(r.child_hwnd));
            let rec = map
                .get_mut(&new_token)
                .ok_or_else(|| format!("tearoff window not found: {new_token}"))?;
            rec.always_on_top = ph.always_on_top;
            rec.fullscreen = None;
            (
                hwnd_from_isize(rec.child_hwnd),
                hwnd_from_isize(rec.parent_hwnd),
                old_hwnd,
            )
        };

        // 读取旧占位窗此刻最新的位置（防止用户在加载期间拖动了它）
        let mut live_rect = ph.rect;
        let mut live_max = ph.maximized;
        if let Some(oh) = old_hwnd {
            unsafe {
                let _ = GetWindowRect(oh, &mut live_rect);
                live_max = IsZoomed(oh).as_bool();
            }
        }

        let (x_phys, y_phys, w_phys, h_phys) = clamp_rect_to_available_screen(
            live_rect.left,
            live_rect.top,
            live_rect.right - live_rect.left,
            live_rect.bottom - live_rect.top,
        );
        let scale = dpi_scale(parent_hwnd);

        if let Ok(mut map) = registry().records.lock() {
            if let Some(rec) = map.get_mut(&new_token) {
                rec.normal_width_phys = w_phys;
                rec.normal_height_phys = h_phys;
            }
        }

        let wide_title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            set_corner_preference(new_hwnd, true);
            let _ = SetWindowTextW(new_hwnd, PCWSTR(wide_title.as_ptr()));
            let insert_after = if ph.always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            let _ = SetWindowPos(
                new_hwnd,
                Some(insert_after),
                x_phys,
                y_phys,
                w_phys,
                h_phys,
                SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            if live_max {
                let _ = ShowWindow(new_hwnd, SW_MAXIMIZE);
            } else {
                let _ = ShowWindow(new_hwnd, SW_SHOWNA);
            }
            // 新窗口已覆盖到位，立即销毁旧的加载占位窗口
            if let Some(oh) = old_hwnd {
                let _ = PostMessageW(Some(oh), WM_APP_DESTROY_TEAROFF, WPARAM(0), LPARAM(0));
            }
        }

        Ok(Some(SwappedPlacement {
            screen_x: f64::from(x_phys) / scale,
            screen_y: f64::from(y_phys) / scale,
            width: f64::from(w_phys) / scale,
            height: f64::from(h_phys) / scale,
            always_on_top: ph.always_on_top,
            maximized: live_max,
        }))
    }

    /// 清理所有未被新页面接管的刷新占位窗口。
    pub fn cleanup_reloading(parent_label: &str) {
        let mut stale_tokens = Vec::new();
        if let Ok(mut rmap) = registry().reloading.lock() {
            rmap.retain(|(pl, _), ph| {
                if pl == parent_label {
                    stale_tokens.push(ph.old_token.clone());
                    false
                } else {
                    true
                }
            });
        }
        let hwnds: Vec<HWND> = registry()
            .records
            .lock()
            .map(|map| {
                stale_tokens
                    .iter()
                    .filter_map(|tok| map.get(tok).map(|r| hwnd_from_isize(r.child_hwnd)))
                    .collect()
            })
            .unwrap_or_default();
        for hwnd in hwnds {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_APP_DESTROY_TEAROFF, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub fn begin_drag(
        app: &AppHandle,
        token: String,
        grab_x_css: f64,
        grab_y_css: f64,
    ) -> Result<(), String> {
        let record = registry()
            .records
            .lock()
            .map_err(|_| "tearoff registry poisoned".to_string())?
            .get(&token)
            .cloned()
            .ok_or_else(|| format!("tearoff window not found: {token}"))?;

        if record.fullscreen.is_some() {
            return Ok(());
        }

        let child_hwnd = hwnd_from_isize(record.child_hwnd);
        let mut effective_grab_x = grab_x_css;
        let mut effective_grab_y = grab_y_css;

        // 若窗口正处于最大化状态，先还原回正常尺寸并按水平比例把标题栏贴回光标下方
        unsafe {
            if IsZoomed(child_hwnd).as_bool() {
                let mut cur_rect = RECT::default();
                let _ = GetWindowRect(child_hwnd, &mut cur_rect);
                let scale = dpi_scale(child_hwnd);
                let cur_w_css = f64::from((cur_rect.right - cur_rect.left).max(1)) / scale;
                let ratio = (grab_x_css / cur_w_css).clamp(0.1, 0.9);
                let restore_w_phys = record.normal_width_phys.max(280);
                let restore_h_phys = record.normal_height_phys.max(200);
                let restore_w_css = f64::from(restore_w_phys) / scale;
                effective_grab_x = ratio * restore_w_css;
                effective_grab_y = grab_y_css.min(28.0);
                let _ = ShowWindow(child_hwnd, SW_RESTORE);
                let mut pt = POINT::default();
                if GetCursorPos(&mut pt).is_ok() {
                    let x = pt.x - (effective_grab_x * scale).round() as i32;
                    let y = pt.y - (effective_grab_y * scale).round() as i32;
                    let _ = SetWindowPos(
                        child_hwnd,
                        None,
                        x,
                        y,
                        restore_w_phys,
                        restore_h_phys,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
            }
        }

        start_drag_loop(app.clone(), token, record, effective_grab_x, effective_grab_y);
        Ok(())
    }

    pub fn begin_resize(token: String, edge: String) -> Result<(), String> {
        let record = registry()
            .records
            .lock()
            .map_err(|_| "tearoff registry poisoned".to_string())?
            .get(&token)
            .cloned()
            .ok_or_else(|| format!("tearoff window not found: {token}"))?;
        if record.fullscreen.is_some() {
            return Ok(());
        }
        let child_hwnd = hwnd_from_isize(record.child_hwnd);
        if unsafe { IsZoomed(child_hwnd).as_bool() } {
            return Ok(());
        }
        let ht = match edge.as_str() {
            "n" => HTTOP,
            "s" => HTBOTTOM,
            "e" => HTRIGHT,
            "w" => HTLEFT,
            "ne" => HTTOPRIGHT,
            "nw" => HTTOPLEFT,
            "se" => HTBOTTOMRIGHT,
            "sw" => HTBOTTOMLEFT,
            _ => return Err(format!("invalid resize edge: {edge}")),
        };
        unsafe {
            let _ = ReleaseCapture();
            let _ = PostMessageW(
                Some(child_hwnd),
                WM_NCLBUTTONDOWN,
                WPARAM(ht as usize),
                LPARAM(0),
            );
        }
        Ok(())
    }

    pub fn minimize(token: String) -> Result<(), String> {
        let child_hwnd = registry()
            .records
            .lock()
            .map_err(|_| "tearoff registry poisoned".to_string())?
            .get(&token)
            .map(|r| hwnd_from_isize(r.child_hwnd))
            .ok_or_else(|| format!("tearoff window not found: {token}"))?;
        unsafe {
            let _ = ShowWindow(child_hwnd, SW_MINIMIZE);
        }
        Ok(())
    }

    pub fn toggle_maximize(token: String) -> Result<bool, String> {
        let child_hwnd = registry()
            .records
            .lock()
            .map_err(|_| "tearoff registry poisoned".to_string())?
            .get(&token)
            .map(|r| hwnd_from_isize(r.child_hwnd))
            .ok_or_else(|| format!("tearoff window not found: {token}"))?;
        unsafe {
            if IsZoomed(child_hwnd).as_bool() {
                let _ = ShowWindow(child_hwnd, SW_RESTORE);
                Ok(false)
            } else {
                let _ = ShowWindow(child_hwnd, SW_MAXIMIZE);
                Ok(true)
            }
        }
    }

    pub fn set_fullscreen(app: &AppHandle, token: String, fullscreen: bool) -> Result<(), String> {
        let (child_hwnd, parent_label, restore_info) = {
            let mut map = registry()
                .records
                .lock()
                .map_err(|_| "tearoff registry poisoned".to_string())?;
            let rec = map
                .get_mut(&token)
                .ok_or_else(|| format!("tearoff window not found: {token}"))?;
            let hwnd = hwnd_from_isize(rec.child_hwnd);
            if fullscreen {
                if rec.fullscreen.is_some() {
                    return Ok(());
                }
                let mut rect = RECT::default();
                let was_maximized = unsafe {
                    let _ = GetWindowRect(hwnd, &mut rect);
                    IsZoomed(hwnd).as_bool()
                };
                rec.fullscreen = Some(FullscreenRestore {
                    rect,
                    was_maximized,
                    was_always_on_top: rec.always_on_top,
                });
                (hwnd, rec.parent_label.clone(), None)
            } else {
                let Some(prev) = rec.fullscreen.take() else {
                    return Ok(());
                };
                (hwnd, rec.parent_label.clone(), Some(prev))
            }
        };

        if fullscreen {
            unsafe {
                if IsZoomed(child_hwnd).as_bool() {
                    let _ = ShowWindow(child_hwnd, SW_RESTORE);
                }
                set_corner_preference(child_hwnd, false);
                let monitor = MonitorFromWindow(child_hwnd, MONITOR_DEFAULTTONEAREST);
                let mut mi = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetMonitorInfoW(monitor, &mut mi).as_bool() {
                    let rc = mi.rcMonitor;
                    let _ = SetWindowPos(
                        child_hwnd,
                        Some(HWND_TOP),
                        rc.left,
                        rc.top,
                        rc.right - rc.left,
                        rc.bottom - rc.top,
                        SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                    );
                }
            }
        } else if let Some(prev) = restore_info {
            unsafe {
                set_corner_preference(child_hwnd, true);
                let insert_after = if prev.was_always_on_top {
                    HWND_TOPMOST
                } else {
                    HWND_NOTOPMOST
                };
                let _ = SetWindowPos(
                    child_hwnd,
                    Some(insert_after),
                    prev.rect.left,
                    prev.rect.top,
                    (prev.rect.right - prev.rect.left).max(240),
                    (prev.rect.bottom - prev.rect.top).max(160),
                    SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                );
                if prev.was_maximized {
                    let _ = ShowWindow(child_hwnd, SW_MAXIMIZE);
                }
            }
        }

        emit_to_parent(
            app,
            &parent_label,
            "gandi://tearoff-fullscreen",
            TearoffFullscreenPayload { token, fullscreen },
        );
        Ok(())
    }

    pub fn set_merge_policy(auto_merge: bool, no_merge_when_pinned: bool) {
        registry().auto_merge.store(auto_merge, Ordering::SeqCst);
        registry()
            .no_merge_when_pinned
            .store(no_merge_when_pinned, Ordering::SeqCst);
    }

    pub fn set_always_on_top(token: String, always_on_top: bool) -> Result<(), String> {
        let child_hwnd = {
            let mut map = registry()
                .records
                .lock()
                .map_err(|_| "tearoff registry poisoned".to_string())?;
            let rec = map
                .get_mut(&token)
                .ok_or_else(|| format!("tearoff window not found: {token}"))?;
            rec.always_on_top = always_on_top;
            hwnd_from_isize(rec.child_hwnd)
        };
        unsafe {
            let insert_after = if always_on_top {
                HWND_TOPMOST
            } else {
                HWND_NOTOPMOST
            };
            let _ = SetWindowPos(
                child_hwnd,
                Some(insert_after),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
        Ok(())
    }

    pub fn hide(token: String) -> Result<(), String> {
        cancel_active_drag();
        let child_hwnd = {
            let mut map = registry()
                .records
                .lock()
                .map_err(|_| "tearoff registry poisoned".to_string())?;
            let Some(rec) = map.get_mut(&token) else {
                return Ok(());
            };
            rec.always_on_top = false;
            rec.fullscreen = None;
            hwnd_from_isize(rec.child_hwnd)
        };
        unsafe {
            set_corner_preference(child_hwnd, true);
            if IsZoomed(child_hwnd).as_bool() {
                let _ = ShowWindow(child_hwnd, SW_RESTORE);
            }
            let _ = SetWindowPos(
                child_hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            let _ = ShowWindow(child_hwnd, SW_HIDE);
        }
        Ok(())
    }

    pub fn destroy(token: String) -> Result<(), String> {
        cancel_active_drag();
        let child_hwnd = registry()
            .records
            .lock()
            .ok()
            .and_then(|map| map.get(&token).map(|r| hwnd_from_isize(r.child_hwnd)));
        if let Some(hwnd) = child_hwnd {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_APP_DESTROY_TEAROFF, WPARAM(0), LPARAM(0));
            }
        }
        Ok(())
    }

    pub fn destroy_all_for_parent(parent_label: &str) {
        cancel_active_drag();
        let targets: Vec<HWND> = registry()
            .records
            .lock()
            .map(|map| {
                map.values()
                    .filter(|r| r.parent_label == parent_label)
                    .map(|r| hwnd_from_isize(r.child_hwnd))
                    .collect()
            })
            .unwrap_or_default();
        for hwnd in targets {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_APP_DESTROY_TEAROFF, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use serde::Serialize;
    use tauri::{AppHandle, WebviewWindow};

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SwappedPlacement {
        pub screen_x: f64,
        pub screen_y: f64,
        pub width: f64,
        pub height: f64,
        pub always_on_top: bool,
        pub maximized: bool,
    }

    pub fn start_native_window_drag(win: &WebviewWindow) -> Result<(), String> {
        win.start_dragging().map_err(|e| e.to_string())
    }

    pub fn install_on_editor_window(_app: &AppHandle, _win: &WebviewWindow) {}

    pub fn show_and_drag(
        _app: &AppHandle,
        _token: String,
        _title: String,
        _width_css: f64,
        _height_css: f64,
        _grab_x_css: f64,
        _grab_y_css: f64,
        _always_on_top: bool,
    ) -> Result<(), String> {
        Err("tearoff window is only supported on Windows".to_string())
    }

    pub fn show_at(
        _token: String,
        _title: String,
        _screen_x_css: f64,
        _screen_y_css: f64,
        _width_css: f64,
        _height_css: f64,
        _always_on_top: bool,
        _maximized: bool,
    ) -> Result<SwappedPlacement, String> {
        Err("tearoff window is only supported on Windows".to_string())
    }

    pub fn mark_reloading(_parent_label: &str, _entries: Vec<(String, String)>) {}

    pub fn swap_into_reloading(
        _parent_label: &str,
        _window_id: String,
        _new_token: String,
        _title: String,
    ) -> Result<Option<SwappedPlacement>, String> {
        Ok(None)
    }

    pub fn cleanup_reloading(_parent_label: &str) {}

    pub fn begin_drag(
        _app: &AppHandle,
        _token: String,
        _grab_x_css: f64,
        _grab_y_css: f64,
    ) -> Result<(), String> {
        Err("tearoff window is only supported on Windows".to_string())
    }

    pub fn begin_resize(_token: String, _edge: String) -> Result<(), String> {
        Ok(())
    }

    pub fn minimize(_token: String) -> Result<(), String> {
        Ok(())
    }

    pub fn toggle_maximize(_token: String) -> Result<bool, String> {
        Ok(false)
    }

    pub fn set_fullscreen(
        _app: &AppHandle,
        _token: String,
        _fullscreen: bool,
    ) -> Result<(), String> {
        Ok(())
    }

    pub fn set_merge_policy(_auto_merge: bool, _no_merge_when_pinned: bool) {}

    pub fn set_always_on_top(_token: String, _always_on_top: bool) -> Result<(), String> {
        Ok(())
    }

    pub fn hide(_token: String) -> Result<(), String> {
        Ok(())
    }

    pub fn destroy(_token: String) -> Result<(), String> {
        Ok(())
    }

    pub fn destroy_all_for_parent(_parent_label: &str) {}
}

pub use imp::{
    begin_drag, begin_resize, cleanup_reloading, destroy, destroy_all_for_parent, hide,
    install_on_editor_window, mark_reloading, minimize, set_always_on_top, set_fullscreen,
    set_merge_policy, show_and_drag, show_at, start_native_window_drag, swap_into_reloading,
    toggle_maximize,
    SwappedPlacement,
};
