#![windows_subsystem = "windows"]
mod core;
mod ui;
use core::*;
use serde_json::json;
use std::{fs, mem::zeroed, ptr::null_mut as nil};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::{LibraryLoader::GetModuleHandleW, Threading::*},
    UI::{Input::KeyboardAndMouse::EnableWindow, Shell::*, WindowsAndMessaging::*},
};
const APP: &str = "Cline Remote";
const CLASS: &str = "ClineRemote.Tray.Manager.v1";
const ICON: u32 = WM_APP + 10;
const OPEN: u32 = ICON + 1;
const SHOW: u32 = ICON + 2;
const EXIT: u32 = ICON + 3;
const NIN_KEYSELECT: u32 = NIN_SELECT | 1;
const MENU: u32 = ICON + 4;
const ACTION: u32 = ICON + 5;
const ROLES: [&str; 2] = ["Website", "Relay"];
struct App {
    h: HWND,
    panel: HWND,
    c: Config,
    workers: [Option<Worker>; 2],
    status: [String; 2],
    want: [bool; 2],
    password: String,
    pair: bool,
    visible: bool,
    quitting: bool,
    failed: [bool; 2],
    ready: bool,
}
unsafe fn msg(h: HWND, s: &str, flags: u32) -> i32 {
    MessageBoxW(h, wide(s).as_ptr(), wide(APP).as_ptr(), flags)
}
unsafe fn shell(s: &str) {
    ShellExecuteW(
        nil(),
        wide("open").as_ptr(),
        wide(s).as_ptr(),
        nil(),
        nil(),
        SW_SHOWNORMAL,
    );
}
unsafe fn field(h: HWND, id: i32) -> String {
    let mut buf = vec![0u16; 4096];
    let n = GetDlgItemTextW(h, id, buf.as_mut_ptr(), 4096);
    String::from_utf16_lossy(&buf[..n as usize])
}
unsafe fn put(h: HWND, id: i32, s: &str) {
    SetDlgItemTextW(h, id, wide(s).as_ptr());
}
unsafe fn ticked(h: HWND, id: i32) -> bool {
    GetWindowLongPtrW(GetDlgItem(h, id), GWLP_USERDATA) != 0
}
unsafe fn tick(h: HWND, id: i32, b: bool) {
    let child = GetDlgItem(h, id);
    if !child.is_null() && ticked(h, id) != b {
        SetWindowLongPtrW(child, GWLP_USERDATA, b as _);
        InvalidateRect(child, nil(), 0);
    }
}
impl App {
    unsafe fn form(&self) -> [HFONT; 3] {
        let h = self.h;
        let font = |size: i32, weight| {
            CreateFontW(
                -size,
                0,
                0,
                0,
                weight,
                0,
                0,
                0,
                1,
                0,
                0,
                5,
                0,
                wide("Segoe UI").as_ptr(),
            )
        };
        let body = font(15, 400);
        let bold = font(16, 600);
        let heading = font(22, 600);
        let control = |f: HFONT, kind: &str, t: &str, id: i32, x, y, w, flags: u32| {
            let child = CreateWindowExW(
                0,
                wide(kind).as_ptr(),
                wide(t).as_ptr(),
                WS_CHILD
                    | WS_VISIBLE
                    | flags
                    | if kind == "STATIC" {
                        windows_sys::Win32::System::SystemServices::SS_OWNERDRAW
                    } else {
                        0
                    },
                x,
                y,
                w,
                if kind == "BUTTON" { 34 } else { 22 },
                h,
                id as _,
                nil(),
                nil(),
            );
            if kind == "BUTTON" {
                ui::hover(child);
            }
            SendMessageW(child, WM_SETFONT, f as usize, 1);
        };
        let label = |id, t: &str, y, f| control(f, "STATIC", t, id, 24, y, 544, 0);
        let check = |t: &str, id, x, y| {
            control(
                body,
                "BUTTON",
                t,
                id,
                x,
                y,
                176,
                WS_TABSTOP | BS_OWNERDRAW as u32,
            )
        };

        label(50, "Website: Stopped     |     Relay: Stopped", 57, body);
        for (i, t) in ["General", "Network", "Remote pairing"].iter().enumerate() {
            control(
                bold,
                "BUTTON",
                t,
                90 + i as i32,
                24 + i as i32 * 182,
                88,
                178,
                WS_TABSTOP | BS_OWNERDRAW as u32,
            );
        }
        label(100, "Run on this PC", 145, bold);
        check("Website", 10, 24, 171);
        check("Relay", 11, 205, 171);
        label(
            101,
            "Enter a password for setup or pairing. Leave blank to keep it.",
            250,
            body,
        );
        label(
            103,
            "Choose a workspace when you start a session in Cline Remote.",
            326,
            body,
        );
        label(102, "Start at Windows sign-in", 367, bold);
        for (i, t) in ["Tray icon", "Website", "Relay"].iter().enumerate() {
            check(t, 30 + i as i32, 24 + i as i32 * 181, 402);
        }
        label(110, "Website connection", 145, bold);
        check("Trust reverse proxy", 12, 24, 392);
        label(120, "Connect the relay to another website", 145, bold);
        label(
            121,
            "For automatic local pairing, leave both fields blank.",
            176,
            body,
        );
        label(
            122,
            "Get a token from Machines → Add on the other website.",
            316,
            body,
        );
        for (id, t, y) in [
            (25, "Admin password", 214),
            (26, "PC name", 290),
            (20, "Listen address", 174),
            (21, "Website port", 216),
            (22, "Public HTTPS URL", 258),
            (23, "Certificate file", 300),
            (24, "Private key file", 342),
            (28, "Website URL", 216),
            (29, "Pairing token", 258),
        ] {
            control(body, "STATIC", t, id + 200, 24, y + 2, 155, 0);
            control(
                body,
                "EDIT",
                "",
                id,
                190,
                y,
                364,
                WS_TABSTOP
                    | ES_AUTOHSCROLL as u32
                    | if matches!(id, 25 | 29) {
                        ES_PASSWORD as u32
                    } else {
                        0
                    },
            );
            SendDlgItemMessageW(h, id, 0xd3, 3, 6 | (6 << 16)); // EM_SETMARGINS
        }
        for (id, t, x, w) in [
            (61, "Open website", 24, 134),
            (62, "View logs", 168, 104),
            (64, "Hide", 306, 84),
            (60, "Save and start", 400, 164),
        ] {
            control(
                if id == 60 { bold } else { body },
                "BUTTON",
                t,
                id,
                x,
                476,
                w,
                WS_TABSTOP | BS_OWNERDRAW as u32,
            );
        }
        self.fill();
        self.page(90);
        [body, bold, heading]
    }
    unsafe fn page(&self, selected: i32) {
        InvalidateRect(self.h, nil(), 0);
        let pages: [&[i32]; 3] = [
            &[100, 101, 102, 103, 10, 11, 25, 26, 30, 31, 32],
            &[110, 12, 20, 21, 22, 23, 24],
            &[120, 121, 122, 28, 29],
        ];
        for (i, ids) in pages.iter().enumerate() {
            let active = selected == 90 + i as i32;
            tick(self.h, 90 + i as i32, active);
            let mode = if active { SW_SHOWNA } else { SW_HIDE };
            for &id in *ids {
                ShowWindow(GetDlgItem(self.h, id), mode);
                if (20..30).contains(&id) {
                    ShowWindow(GetDlgItem(self.h, id + 200), mode);
                }
            }
        }
    }
    unsafe fn fill(&self) {
        let c = &self.c;
        for (id, s) in (20..=26).chain([28, 29]).zip([
            c.host.as_str(),
            &c.port,
            &c.url,
            &c.cert,
            &c.key,
            "",
            &c.name,
            &c.remote,
            "",
        ]) {
            put(self.h, id, s)
        }
        for (i, v) in c.enabled.iter().enumerate() {
            tick(self.h, 10 + i as i32, *v)
        }
        tick(self.h, 12, c.proxy);
        self.sync_checks();
        self.mode();
    }
    unsafe fn sync_checks(&self) {
        for i in 0..3 {
            tick(self.h, 30 + i as i32, self.c.auto[i])
        }
    }
    unsafe fn mode(&self) {
        for id in [12, 20, 21, 22, 23, 24, 25, 31] {
            EnableWindow(GetDlgItem(self.h, id), ticked(self.h, 10) as i32);
        }
        for id in [26, 28, 29, 32] {
            EnableWindow(GetDlgItem(self.h, id), ticked(self.h, 11) as i32);
        }
    }
    unsafe fn save(&mut self) -> Result<(), String> {
        let h = self.h;
        let get = |i| field(h, i).trim().to_string();
        let mut c = self.c.clone();
        c.enabled = [ticked(h, 10), ticked(h, 11)];
        c.auto = [
            ticked(h, 30),
            c.enabled[0] && ticked(h, 31),
            c.enabled[1] && ticked(h, 32),
        ];
        c.proxy = ticked(h, 12);
        c.host = get(20);
        c.port = get(21);
        c.url = get(22);
        c.cert = get(23);
        c.key = get(24);
        c.name = get(26);
        c.remote = get(28);
        if c.remote != self.c.remote {
            c.secret.clear();
            c.id.clear();
        }
        if !get(29).is_empty() {
            c.token(&get(29))?
        }
        let password = field(h, 25);
        if c.enabled[1] && !c.enabled[0] && c.remote.is_empty() && c.secret.is_empty() {
            self.page(92);
            return Err(
                "For relay-only setup, enter the other website URL and pairing token.".into(),
            );
        }
        c.validate()?;
        if c.enabled[0]
            && password.is_empty()
            && (!home().join("website/cline-remote.db").exists()
                || c.enabled[1] && c.secret.is_empty())
        {
            self.page(90);
            return Err("Enter the admin password to finish setup".into());
        }
        let restart_site = self.c.host != c.host
            || self.c.port != c.port
            || self.c.url != c.url
            || self.c.proxy != c.proxy
            || self.c.cert != c.cert
            || self.c.key != c.key;
        let restart_agent =
            self.c.name != c.name || self.c.address() != c.address() || self.c.secret != c.secret;
        if (restart_site || !c.enabled[0])
            && self.workers[0].is_some()
            && msg(h, "Restart website and disconnect clients?", MB_YESNO) != IDYES
        {
            return Ok(());
        }
        c.persist()?;
        startup(&c)?;
        self.c = c;
        self.ready = true;
        self.password = password;
        self.pair = false;
        self.fill();
        for (i, restart) in [restart_site, restart_agent].into_iter().enumerate() {
            self.want[i] = self.c.enabled[i];
            self.failed[i] = false;
            if restart || !self.want[i] {
                self.stop(i)
            }
        }
        if self.visible {
            ShowWindow(h, SW_HIDE);
        }
        Ok(())
    }

    fn stop(&mut self, i: usize) {
        if let Some(w) = &mut self.workers[i] {
            w.stop();
            self.status[i] = "Stopping".into();
        }
    }
    fn fail(&mut self, i: usize, reason: &str) {
        self.want[i] = false;
        self.failed[i] = true;
        self.status[i] = reason.into();
        let text = format!("{}: {}. Open Settings to resolve.", ROLES[i], reason);
        log(&text);
        notify(text);
    }
    fn event(&mut self, i: usize, v: serde_json::Value) {
        let s = v["status"].as_str().unwrap_or("Startup failed");
        log(&format!("{}: {s}", ROLES[i]));
        match s {
            "Paired" => {
                self.pair = false;
                let mut c = self.c.clone();
                c.id = v["id"].as_str().unwrap_or_default().into();
                if c.token(v["token"].as_str().unwrap_or_default())
                    .and_then(|_| c.persist())
                    .is_ok()
                {
                    self.c = c;
                } else {
                    self.fail(1, "Unable to save pairing");
                }
            }
            "Admin login failed" | "Pairing failed" => {
                self.pair = false;
                self.fail(1, s)
            }
            "Running" | "Connected" | "Reconnecting" => self.status[i] = s.into(),
            _ => {
                if s == "Pairing rejected" && self.c.remote.is_empty() && !self.c.id.is_empty() {
                    self.c.secret.clear();
                    let _ = self.c.persist();
                }
                self.fail(i, s)
            }
        }
    }
    unsafe fn update(&mut self) {
        for i in 0..2 {
            if let Some(w) = &mut self.workers[i] {
                let stopping = w.stopping.is_some();
                let (ended, events) = w.poll();
                if !stopping {
                    for event in events {
                        self.event(i, event)
                    }
                }
                if ended {
                    self.workers[i] = None;
                    if i == 0 {
                        self.pair = false;
                    }
                    if !stopping && !self.failed[i] {
                        self.fail(i, "Unexpected exit")
                    }
                    if !self.failed[i] {
                        self.status[i] = "Stopped".into();
                    }
                }
            }
        }
        if self.quitting {
            if self.workers[1].is_none() {
                self.stop(0);
                if self.workers[0].is_none() {
                    self.icon(false);
                    DestroyWindow(self.h);
                }
            }
            return;
        }
        for i in 0..2 {
            if !self.want[i] || self.workers[i].is_some() {
                continue;
            }
            if i == 1 && self.c.remote.is_empty() {
                if self.want[0] && self.status[0] != "Running" {
                    self.status[1] = "Waiting for website".into();
                    continue;
                }
                if self.c.secret.is_empty() {
                    if !self.want[0] || self.password.is_empty() && !self.pair {
                        self.fail(1, "Enter admin password to pair");
                        continue;
                    }
                    if !self.pair {
                        let cfg = json!({"pair":true,"password":self.password,"name":self.c.name,"id":self.c.id});
                        self.password.clear();
                        if self.workers[0]
                            .as_mut()
                            .is_some_and(|w| w.send(cfg).is_ok())
                        {
                            self.pair = true;
                            self.status[1] = "Pairing".into();
                        } else {
                            self.fail(1, "Pairing failed");
                        }
                    }
                    continue;
                }
            }
            match Worker::launch(&self.c, i == 0, &self.password) {
                Ok(w) => {
                    self.workers[i] = Some(w);
                    self.status[i] = "Starting".into();
                }
                Err(_) => self.fail(i, "Could not launch worker"),
            }
        }
        if !self.want[1] || !self.c.secret.is_empty() {
            self.password.clear();
        }
        let title = format!(
            "Website: {}     |     Relay: {}",
            self.status[0], self.status[1]
        );
        if field(self.h, 50) != title {
            put(self.h, 50, &title);
            if self.visible {
                self.icon(true)
            }
        }
    }
    unsafe fn icon(&mut self, show: bool) {
        let mut data: NOTIFYICONDATAW = zeroed();
        data.cbSize = size_of::<NOTIFYICONDATAW>() as _;
        data.hWnd = self.h;
        data.uID = 1;
        data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        data.uCallbackMessage = ICON;
        data.hIcon = SendMessageW(self.h, WM_GETICON, ICON_BIG as usize, 0) as _;
        if data.hIcon.is_null() {
            data.hIcon = LoadIconW(nil(), IDI_APPLICATION);
        }
        let tip = wide(&format!(
            "Cline Remote\nWebsite: {}\nRelay: {}",
            self.status[0], self.status[1]
        ));
        for (d, s) in data.szTip.iter_mut().take(126).zip(tip) {
            *d = s
        }
        let result = Shell_NotifyIconW(
            if !show {
                NIM_DELETE
            } else if self.visible {
                NIM_MODIFY
            } else {
                NIM_ADD
            },
            &data,
        );
        self.visible = show && result != 0;
    }
    unsafe fn show(&mut self) {
        if !self.visible {
            self.icon(true)
        }
        ShowWindow(self.h, SW_RESTORE);
        SetForegroundWindow(self.h);
    }
    unsafe fn quit(&mut self) {
        self.quitting = true;
        self.want = [false; 2];
        self.stop(1);
    }
    unsafe fn command(&mut self, id: usize) {
        if self.quitting {
            return;
        }
        let h = if matches!(id,70..=72|80..=83) && IsWindowVisible(self.panel) != 0 {
            self.panel
        } else {
            self.h
        };
        match id {
            10..=12 | 30..=32 => {
                tick(self.h, id as i32, !ticked(self.h, id as i32));
                self.mode()
            }
            90..=92 => self.page(id as i32),
            60 => {
                if let Err(e) = self.save() {
                    msg(h, &e, MB_ICONERROR);
                }
            }
            61 => {
                let url = if self.c.enabled[0] {
                    self.c.web()
                } else {
                    self.c.remote.clone()
                };
                if url.starts_with("http://") || url.starts_with("https://") {
                    shell(&url)
                }
            }
            62 => {
                log("Opened logs");
                shell(&home().join("events.log").to_string_lossy())
            }
            63 => {
                if msg(
                    h,
                    "Quit and stop the website and relay managed by this app?",
                    MB_YESNO,
                ) == IDYES
                {
                    self.quit()
                }
            }
            64 => {
                if !self.visible {
                    self.icon(true)
                }
                if self.visible {
                    ShowWindow(h, SW_HIDE);
                }
            }
            65 => self.show(),
            70..=72 => {
                let i = id - 70;
                if !self.ready || i > 0 && !self.c.enabled[i - 1] {
                    self.show();
                    return;
                }
                let mut next = self.c.clone();
                next.auto[i] = !next.auto[i];
                if let Err(e) = next.persist().and_then(|_| startup(&next)) {
                    let _ = self.c.persist();
                    msg(h, &e, MB_ICONERROR);
                } else {
                    self.c = next;
                    self.sync_checks();
                }
            }
            80..=83 => {
                let i = id % 2;
                if !self.ready || !self.c.enabled[i] {
                    self.show();
                    return;
                }
                let active = self.workers[i].is_some() || self.want[i];
                if i == 0
                    && active
                    && msg(
                        h,
                        "This will disconnect clients from the website. Continue?",
                        MB_YESNO,
                    ) != IDYES
                {
                    return;
                }
                self.want[i] = !active || id >= 82;
                self.failed[i] = false;
                self.stop(i)
            }
            _ => {}
        }
    }
}

unsafe extern "system" fn proc(h: HWND, m: u32, w: usize, l: isize) -> isize {
    if let Some(value) = ui::common(h, m, l, false) {
        return value;
    }
    match m {
        WM_CTLCOLORSTATIC | WM_CTLCOLOREDIT => {
            let dc = w as HDC;
            let id = GetDlgCtrlID(l as HWND);
            SetTextColor(
                dc,
                if matches!(id, 50 | 101 | 121 | 122) {
                    0x685e56
                } else {
                    0x27201c
                },
            );
            SetBkMode(dc, TRANSPARENT as i32);
            SetDCBrushColor(dc, if id == 50 { 0xfafafa } else { 0xffffff });
            GetStockObject(DC_BRUSH) as isize
        }
        // Explorer may send callbacks directly. Defer tracking the menu until after returning.
        ICON => {
            if matches!(
                l as u32 & 0xffff,
                WM_LBUTTONUP | WM_RBUTTONUP | WM_CONTEXTMENU | NIN_SELECT | NIN_KEYSELECT
            ) {
                PostMessageW(h, MENU, 0, 0);
            }
            0
        }
        WM_COMMAND if w >> 16 == 0 => {
            PostMessageW(h, ACTION, w, l);
            0
        }
        WM_CLOSE => {
            PostMessageW(h, ACTION, 64, 0);
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(h, m, w, l),
    }
}
fn main() {
    unsafe {
        let _ = fs::create_dir_all(home());
        let args: Vec<_> = std::env::args().collect();
        let login = args.iter().any(|a| a == "--signin");
        let exit = args.iter().any(|a| a == "--shutdown");
        if args.iter().any(|a| a == "--upgrade") {
            if let Ok(c) = Config::load() {
                if startup(&c).is_err() {
                    log("Unable to update startup shortcut")
                }
            }
            return;
        }
        let mutex = CreateMutexW(nil(), 1, wide("Local\\ClineRemote.Manager.v1").as_ptr());
        if mutex.is_null() {
            return;
        }
        if GetLastError() == ERROR_ALREADY_EXISTS {
            for _ in 0..50 {
                let h = FindWindowW(wide(CLASS).as_ptr(), nil());
                if !h.is_null() {
                    PostMessageW(
                        h,
                        if exit {
                            EXIT
                        } else if login {
                            OPEN
                        } else {
                            SHOW
                        },
                        0,
                        0,
                    );
                    if exit && WaitForSingleObject(mutex, 25000) == WAIT_TIMEOUT {
                        std::process::exit(1)
                    }
                    return;
                }
                Sleep(50)
            }
            return;
        }
        if exit {
            return;
        }
        let loaded = Config::load();
        let ready = loaded.is_ok();
        let c = loaded.unwrap_or_default();
        if login && ready && !c.auto.contains(&true) {
            return;
        }
        let _graphics = ui::GraphicsSession::start();
        let instance = GetModuleHandleW(nil());
        let class = wide(CLASS);
        let logo = LoadImageW(
            nil(),
            wide(&exe().with_file_name("cline.ico").to_string_lossy()).as_ptr(),
            IMAGE_ICON,
            32,
            32,
            LR_LOADFROMFILE,
        );
        let wc = WNDCLASSW {
            lpfnWndProc: Some(proc),
            hInstance: instance,
            lpszClassName: class.as_ptr(),
            hbrBackground: (COLOR_BTNFACE + 1) as _,
            hCursor: LoadCursorW(nil(), IDC_ARROW),
            hIcon: logo,
            ..zeroed()
        };
        RegisterClassW(&wc);
        let h = CreateWindowExW(
            0,
            class.as_ptr(),
            wide("Cline Remote Settings").as_ptr(),
            WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            604,
            572,
            nil(),
            nil(),
            instance,
            nil(),
        );
        if h.is_null() {
            return;
        }
        let mut bounds = RECT {
            left: 0,
            top: 0,
            right: 588,
            bottom: 534,
        };
        AdjustWindowRect(&mut bounds, WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX, 0);
        SetWindowPos(
            h,
            nil(),
            0,
            0,
            bounds.right - bounds.left,
            bounds.bottom - bounds.top,
            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
        );
        SendMessageW(h, WM_SETICON, ICON_BIG as usize, logo as isize);
        let mut app = App {
            h,
            panel: ui::create(h),
            c,
            workers: [None, None],
            status: ["Stopped".into(), "Stopped".into()],
            want: [false; 2],
            password: String::new(),
            pair: false,
            visible: false,
            quitting: false,
            failed: [false; 2],
            ready,
        };
        let fonts = app.form();
        let explorer = RegisterWindowMessageW(wide("TaskbarCreated").as_ptr());
        let mut signed = false;
        if ready && args.iter().any(|a| a == "--launch") {
            app.icon(true);
            app.want = app.c.enabled;
            if !app.visible {
                app.show()
            }
        } else if login {
            PostMessageW(h, OPEN, 0, 0);
        } else {
            app.show()
        }
        SetTimer(h, 1, 300, None);
        let mut m: MSG = zeroed();
        while GetMessageW(&mut m, nil(), 0, 0) > 0 {
            if m.hwnd == h {
                match m.message {
                    OPEN if !signed && app.ready => {
                        signed = true;
                        if app.c.auto[0] {
                            app.icon(true)
                        }
                        for (i, start) in app.c.sign_in().into_iter().enumerate() {
                            app.want[i] |= start;
                        }
                    }
                    OPEN if !app.ready => app.show(),
                    SHOW => app.show(),
                    EXIT => app.quit(),
                    MENU => app.menu(),
                    WM_TIMER => app.update(),
                    ACTION => app.command(m.wParam & 65535),
                    x if x == explorer && app.visible => {
                        app.visible = false;
                        app.icon(true)
                    }
                    _ => {}
                }
            }
            if m.hwnd == h
                && matches!(m.message, WM_TIMER | ACTION | OPEN)
                && IsWindowVisible(app.panel) != 0
            {
                app.refresh_panel();
            }
            let panel_open = IsWindowVisible(app.panel) != 0;
            if panel_open && m.message == WM_KEYDOWN && m.wParam == 27 {
                ShowWindow(app.panel, SW_HIDE);
                continue;
            }
            if IsDialogMessageW(if panel_open { app.panel } else { h }, &m) == 0 {
                TranslateMessage(&m);
                DispatchMessageW(&m);
            }
        }
        for f in fonts {
            DeleteObject(f);
        }
        if !logo.is_null() {
            DestroyIcon(logo);
        }
    }
}

#[cfg(test)]
mod window_tests {
    use super::*;
    #[test]
    fn shell_callbacks_and_settings_pages() {
        unsafe {
            let _graphics = ui::GraphicsSession::start();
            let instance = GetModuleHandleW(nil());
            let class = wide("ClineRemote.TestWindow");
            let wc = WNDCLASSW {
                lpfnWndProc: Some(proc),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                ..zeroed()
            };
            assert_ne!(RegisterClassW(&wc), 0);
            let h = CreateWindowExW(
                0,
                class.as_ptr(),
                nil(),
                WS_CAPTION,
                0,
                0,
                604,
                572,
                nil(),
                nil(),
                instance,
                nil(),
            );
            assert!(!h.is_null());
            let mut message: MSG = zeroed();
            for event in [
                WM_LBUTTONUP,
                WM_RBUTTONUP,
                WM_CONTEXTMENU,
                NIN_SELECT,
                NIN_KEYSELECT,
            ] {
                SendMessageW(h, ICON, 1, event as isize);
                assert_ne!(PeekMessageW(&mut message, h, MENU, MENU, PM_REMOVE), 0);
                assert_eq!(PeekMessageW(&mut message, h, MENU, MENU, PM_REMOVE), 0);
            }
            SendMessageW(h, ICON, 1, WM_MOUSEMOVE as isize);
            assert_eq!(PeekMessageW(&mut message, h, MENU, MENU, PM_REMOVE), 0);
            let mut app = App {
                h,
                panel: ui::create(h),
                c: Config::default(),
                workers: [None, None],
                status: Default::default(),
                want: [false; 2],
                password: String::new(),
                pair: false,
                visible: false,
                quitting: false,
                failed: [false; 2],
                ready: false,
            };
            let fonts = app.form();
            assert!(!app.panel.is_null());
            app.ready = true;
            app.status = ["Running".into(), "Connected".into()];
            app.want = [true, true];
            app.refresh_panel();
            assert_eq!(field(app.panel, 80), "Stop");
            assert_eq!(field(app.panel, 51), "Connected");
            assert!(ticked(app.panel, 70));
            app.command(10);
            assert!(!ticked(h, 10));
            app.command(10);
            assert!(ticked(h, 10));
            ShowWindow(app.panel, SW_SHOWNOACTIVATE);
            for id in [70, 71, 72, 80, 81, 82, 83] {
                SendMessageW(GetDlgItem(app.panel, id), BM_CLICK, 0, 0);
                assert_ne!(IsWindowVisible(app.panel), 0);
                assert_ne!(PeekMessageW(&mut message, h, ACTION, ACTION, PM_REMOVE), 0);
                assert_eq!(message.wParam, id as usize);
            }
            let dialog = CreateWindowExW(
                0,
                wide("STATIC").as_ptr(),
                nil(),
                WS_POPUP,
                0,
                0,
                1,
                1,
                app.panel,
                nil(),
                instance,
                nil(),
            );
            assert!(!dialog.is_null());
            SendMessageW(
                app.panel,
                WM_ACTIVATE,
                WA_INACTIVE as usize,
                dialog as isize,
            );
            assert_ne!(IsWindowVisible(app.panel), 0);
            DestroyWindow(dialog);
            SendMessageW(app.panel, WM_ACTIVATE, WA_INACTIVE as usize, 0);
            assert_eq!(IsWindowVisible(app.panel), 0);
            ShowWindow(app.panel, SW_SHOWNOACTIVATE);
            SendMessageW(GetDlgItem(app.panel, 65), BM_CLICK, 0, 0);
            assert_eq!(IsWindowVisible(app.panel), 0);
            while PeekMessageW(&mut message, h, ACTION, ACTION, PM_REMOVE) != 0
                && message.wParam != 65
            {}
            assert_eq!(message.wParam, 65);
            assert!(GetDlgItem(h, 27).is_null());
            put(h, 26, "Test PC");
            for tab in [90, 91, 92, 90] {
                app.command(tab);
                for (idx, id) in [26, 21, 29].into_iter().enumerate() {
                    assert!(!GetDlgItem(h, id).is_null());
                    assert_eq!(
                        GetWindowLongW(GetDlgItem(h, id), GWL_STYLE) as u32 & WS_VISIBLE != 0,
                        tab == 90 + idx
                    );
                    assert_eq!(ticked(h, 90 + idx as i32), tab == 90 + idx);
                }
                assert_eq!(field(h, 26), "Test PC");
            }
            DestroyWindow(h);
            for f in fonts {
                DeleteObject(f);
            }
        }
    }
}
