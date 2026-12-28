use super::*;
use windows_sys::Win32::UI::Controls::{
    BeginBufferedPaint, BufferedPaintInit, BufferedPaintUnInit, EndBufferedPaint,
    BPBF_COMPATIBLEBITMAP, DRAWITEMSTRUCT, ODS_DISABLED, ODS_FOCUS, ODS_NOFOCUSRECT, ODS_SELECTED,
    ODT_STATIC,
};

use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT,
};

unsafe extern "system" fn hover_proc(
    h: HWND,
    m: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> isize {
    match m {
        WM_MOUSEMOVE => {
            let mut event = TRACKMOUSEEVENT {
                cbSize: size_of::<TRACKMOUSEEVENT>() as _,
                dwFlags: TME_LEAVE,
                hwndTrack: h,
                dwHoverTime: 0,
            };
            TrackMouseEvent(&mut event);
            InvalidateRect(h, nil(), 0);
        }
        0x02a3 => {
            InvalidateRect(h, nil(), 0);
        } // WM_MOUSELEAVE
        WM_NCDESTROY => {
            RemoveWindowSubclass(h, Some(hover_proc), id);
        }
        _ => {}
    }
    DefSubclassProc(h, m, w, l)
}
pub unsafe fn hover(child: HWND) {
    SetWindowSubclass(child, Some(hover_proc), 1, 0);
}

// Keep site/style.css colors in RGB order and convert to Win32 COLORREF.
const fn rgb(hex: u32) -> u32 {
    hex.swap_bytes() >> 8
}

const BACKGROUND: u32 = rgb(0x050b16);
pub const CARD: u32 = rgb(0x0b1424);
pub const INK: u32 = rgb(0xf6f9ff);
const MUTED: u32 = rgb(0xacbbd0);
const LINE: u32 = rgb(0x202c40);
const BORDER: u32 = rgb(0x344058);
const MINT: u32 = rgb(0x48ffcb);
const MINT_HOVER: u32 = rgb(0x91ffde);
const ON_MINT: u32 = rgb(0x021813);
const BUTTON: u32 = rgb(0x0c1423);
const WIDTH: i32 = 340;
const HEIGHT: i32 = 440;

unsafe fn shape(dc: HDC, r: RECT, radius: i32, color: u32, border: u32) {
    let brush = CreateSolidBrush(color);
    let pen = CreatePen(PS_SOLID, 1, border);
    let old = SelectObject(dc, brush);
    let previous = SelectObject(dc, pen);
    RoundRect(dc, r.left, r.top, r.right, r.bottom, radius * 2, radius * 2);
    SelectObject(dc, previous);
    SelectObject(dc, old);
    DeleteObject(brush);
    DeleteObject(pen);
}
fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
    RECT {
        left,
        top,
        right,
        bottom,
    }
}
use windows_sys::Win32::Graphics::GdiPlus as gp;

// Explicit grayscale antialiasing also works on displays with ClearType turned off.
pub struct GraphicsSession {
    token: usize,
    buffered: bool,
}
impl GraphicsSession {
    pub unsafe fn start() -> Self {
        let mut token = 0;
        let input = gp::GdiplusStartupInput {
            GdiplusVersion: 1,
            ..zeroed()
        };
        if gp::GdiplusStartup(&mut token, &input, nil()) != 0 {
            token = 0;
        }
        Self {
            token,
            buffered: BufferedPaintInit() >= 0,
        }
    }
}
impl Drop for GraphicsSession {
    fn drop(&mut self) {
        if self.buffered {
            unsafe {
                BufferedPaintUnInit();
            }
        }
        if self.token != 0 {
            unsafe { gp::GdiplusShutdown(self.token) }
        }
    }
}

unsafe fn smooth_text(
    dc: HDC,
    r: RECT,
    value: &[u16],
    font: HFONT,
    color: u32,
    center: bool,
) -> bool {
    let mut lf: LOGFONTW = zeroed();
    if GetObjectW(font, size_of::<LOGFONTW>() as _, &mut lf as *mut _ as _) == 0 {
        return false;
    }
    let mut graphics = nil();
    if gp::GdipCreateFromHDC(dc, &mut graphics) != 0 {
        return false;
    }
    let mut typeface = nil();
    let mut format = nil();
    let mut brush = nil();
    let argb = 0xff000000 | ((color & 255) << 16) | (color & 0xff00) | (color >> 16);
    let layout = gp::RectF {
        X: r.left as _,
        Y: r.top as _,
        Width: (r.right - r.left) as _,
        Height: (r.bottom - r.top) as _,
    };
    let drawn = gp::GdipCreateFontFromLogfontW(dc, &lf, &mut typeface) == 0
        && gp::GdipCreateSolidFill(argb, &mut brush) == 0
        && gp::GdipCreateStringFormat(gp::StringFormatFlagsNoWrap, 0, &mut format) == 0
        && gp::GdipSetTextRenderingHint(graphics, gp::TextRenderingHintAntiAliasGridFit) == 0
        && gp::GdipSetStringFormatLineAlign(format, gp::StringAlignmentCenter) == 0
        && gp::GdipSetStringFormatAlign(
            format,
            if center {
                gp::StringAlignmentCenter
            } else {
                gp::StringAlignmentNear
            },
        ) == 0
        && gp::GdipSetStringFormatTrimming(format, gp::StringTrimmingEllipsisCharacter) == 0
        && gp::GdipDrawString(
            graphics,
            value.as_ptr(),
            -1,
            typeface,
            &layout,
            format,
            brush.cast(),
        ) == 0;
    if !format.is_null() {
        gp::GdipDeleteStringFormat(format);
    }
    if !brush.is_null() {
        gp::GdipDeleteBrush(brush.cast());
    }
    if !typeface.is_null() {
        gp::GdipDeleteFont(typeface);
    }
    gp::GdipDeleteGraphics(graphics);
    drawn
}

unsafe fn text(dc: HDC, mut r: RECT, s: &str, size: i32, weight: i32, color: u32, center: bool) {
    let face = if (0xe000..=0xf8ff).contains(&(s.chars().next().unwrap_or_default() as u32)) {
        "Segoe MDL2 Assets"
    } else {
        "Segoe UI"
    };
    let font = CreateFontW(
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
        wide(face).as_ptr(),
    );
    let value = wide(s);
    if smooth_text(dc, r, &value, font, color, center) {
        DeleteObject(font);
        return;
    }
    let old = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT as i32);
    SetTextColor(dc, color);
    DrawTextW(
        dc,
        value.as_ptr(),
        -1,
        &mut r,
        DT_SINGLELINE
            | DT_VCENTER
            | DT_NOPREFIX
            | DT_END_ELLIPSIS
            | if center { DT_CENTER } else { 0 },
    );
    SelectObject(dc, old);
    DeleteObject(font);
}
unsafe fn brand(dc: HDC, x: i32, y: i32, size: i32) {
    let icon = LoadImageW(GetModuleHandleW(nil()), LOGO, IMAGE_ICON, size, size, 0);
    if !icon.is_null() {
        DrawIconEx(dc, x, y, icon, size, size, 0, nil(), DI_NORMAL);
        DestroyIcon(icon);
    }
}

pub unsafe fn dark_title_bar(h: HWND) {
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
    let enabled = 1i32;
    DwmSetWindowAttribute(
        h,
        DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
        (&enabled as *const i32).cast(),
        size_of::<i32>() as u32,
    );
}

unsafe fn draw(d: &DRAWITEMSTRUCT, panel: bool) {
    let dc = d.hDC;
    let r = d.rcItem;
    let id = d.CtlID;
    if d.CtlType == ODT_STATIC {
        let surface = if id == 50 { BACKGROUND } else { CARD };
        SetDCBrushColor(dc, surface);
        FillRect(dc, &r, GetStockObject(DC_BRUSH));
        let heading = matches!(id, 100 | 102 | 110 | 120);
        let color = if heading { INK } else { MUTED };
        text(
            dc,
            r,
            &field(GetParent(d.hwndItem), id as i32),
            16,
            if heading { 600 } else { 400 },
            color,
            false,
        );
        return;
    }
    let checked = GetWindowLongPtrW(d.hwndItem, GWLP_USERDATA) != 0;
    let mut p = zeroed();
    GetCursorPos(&mut p);
    ScreenToClient(d.hwndItem, &mut p);
    let hot = PtInRect(&r, p) != 0 || d.itemState & ODS_SELECTED != 0;
    let disabled = d.itemState & ODS_DISABLED != 0;
    let ink = if disabled { MUTED } else { INK };
    let primary = !disabled && (id == 60 || panel && id == 61);
    let mint = if hot { MINT_HOVER } else { MINT };
    let mut buf = [0u16; 256];
    let n = GetWindowTextW(d.hwndItem, buf.as_mut_ptr(), 256);
    let title = String::from_utf16_lossy(&buf[..n as usize]);
    let bg = if panel || matches!(id,60..=64|90..=92) {
        BACKGROUND
    } else {
        CARD
    };
    let brush = CreateSolidBrush(bg);
    FillRect(dc, &r, brush);
    DeleteObject(brush);
    let hover = if hot && !disabled { LINE } else { bg };
    let mid = r.bottom / 2;
    match id {
        10..=12 | 30..=32 | 70..=72 => {
            shape(dc, r, 6, hover, hover);
            let track = if disabled {
                LINE
            } else if checked {
                MINT
            } else {
                MUTED
            };
            let x = if checked { 22 } else { 6 };
            shape(dc, rect(3, mid - 9, 39, mid + 10), 10, track, track);
            shape(
                dc,
                rect(x, mid - 6, x + 14, mid + 8),
                7,
                BACKGROUND,
                BACKGROUND,
            );
            text(
                dc,
                rect(48, 0, r.right, r.bottom),
                &title,
                15,
                400,
                MUTED,
                false,
            );
        }
        61..=65 if panel => {
            let fill = if primary { mint } else { hover };
            let label = if primary { ON_MINT } else { ink };
            shape(dc, r, 8, fill, fill);
            let glyph = match id {
                61 => "\u{e8a7}",
                62 => "\u{e8a5}",
                63 => "\u{e7e8}",
                _ => "\u{e713}",
            };
            text(dc, rect(8, 0, 30, r.bottom), glyph, 16, 400, label, true);
            text(
                dc,
                rect(41, 0, r.right, r.bottom),
                &title,
                16,
                if primary { 600 } else { 400 },
                label,
                false,
            );
        }
        _ => {
            let tab = (90..=92).contains(&id);
            let fill = if primary {
                mint
            } else if tab && checked {
                ON_MINT
            } else if tab {
                hover
            } else {
                BUTTON
            };
            let border = if primary {
                fill
            } else if tab && checked || hot && !disabled {
                MINT
            } else if tab {
                fill
            } else {
                BORDER
            };
            shape(dc, r, 8, fill, border);
            let fg = if primary {
                ON_MINT
            } else if !disabled && tab && checked {
                MINT
            } else {
                ink
            };
            text(dc, r, &title, if panel { 15 } else { 16 }, 600, fg, true);
        }
    }
    if d.itemState & ODS_FOCUS != 0 && d.itemState & ODS_NOFOCUSRECT == 0 {
        DrawFocusRect(dc, &rect(2, 2, r.right - 2, r.bottom - 2));
    }
}

unsafe fn paint(h: HWND, panel: bool) {
    let mut ps = zeroed();
    let dc = BeginPaint(h, &mut ps);
    let mut bounds = zeroed();
    GetClientRect(h, &mut bounds);
    let brush = CreateSolidBrush(BACKGROUND);
    FillRect(dc, &bounds, brush);
    DeleteObject(brush);
    if panel {
        shape(dc, bounds, 11, BACKGROUND, LINE);
        brand(dc, 18, 15, 24);
        text(dc, rect(52, 10, 313, 43), APP, 16, 600, INK, false);
        for (i, title) in ["Website", "Relay"].iter().enumerate() {
            let y = 88 + i as i32 * 94;
            shape(dc, rect(10, y, 330, y + 86), 9, CARD, LINE);
            text(dc, rect(22, y + 8, 182, y + 30), title, 15, 600, INK, false);
            let s = field(h, 50 + i as i32);
            let color = match s.as_str() {
                "Running" | "Connected" => MINT,
                "Stopped" => MUTED,
                _ => rgb(0x90baff),
            };
            shape(dc, rect(23, y + 35, 31, y + 43), 4, color, color);
            let detail = if i == 0 && s == "Running" {
                format!("Running \u{b7} Port {}", field(h, 52))
            } else {
                s
            };
            text(
                dc,
                rect(37, y + 28, 185, y + 50),
                &detail,
                13,
                400,
                MUTED,
                false,
            );
        }
        for y in [277, 391] {
            shape(dc, rect(15, y, 325, y + 1), 0, LINE, LINE);
        }
    } else {
        brand(dc, 24, 20, 32);
        text(
            dc,
            rect(68, 16, 558, 54),
            "Cline Remote",
            22,
            600,
            INK,
            false,
        );
        shape(dc, rect(16, 134, 572, 460), 10, CARD, LINE);
        for id in 20..30 {
            let item = GetDlgItem(h, id);
            if !item.is_null() && GetWindowLongW(item, GWL_STYLE) as u32 & WS_VISIBLE != 0 {
                let mut r = zeroed();
                GetWindowRect(item, &mut r);
                MapWindowPoints(nil(), h, &mut r as *mut RECT as _, 2);
                InflateRect(&mut r, 7, 5);
                shape(dc, r, 5, CARD, BORDER);
            }
        }
    }
    EndPaint(h, &ps);
}

pub unsafe fn common(h: HWND, m: u32, l: isize, panel: bool) -> Option<isize> {
    match m {
        WM_DRAWITEM => {
            // Commit the hover background, icon and label together.
            let mut item = *(l as *const DRAWITEMSTRUCT);
            let mut back = nil();
            let buffer = BeginBufferedPaint(
                item.hDC,
                &item.rcItem,
                BPBF_COMPATIBLEBITMAP,
                nil(),
                &mut back,
            );
            if buffer != 0 {
                item.hDC = back;
            }
            draw(&item, panel);
            if buffer != 0 {
                EndBufferedPaint(buffer, 1);
            }
            Some(1)
        }
        WM_ERASEBKGND => Some(1),
        WM_PAINT => {
            paint(h, panel);
            Some(0)
        }

        _ => None,
    }
}
unsafe extern "system" fn panel_proc(h: HWND, m: u32, w: usize, l: isize) -> isize {
    if let Some(v) = common(h, m, l, true) {
        return v;
    }
    match m {
        // An owned confirmation temporarily takes focus during Stop or Restart.
        WM_ACTIVATE
            if w & 65535 == 0
                && (l == 0 || GetWindow(l as HWND, GW_OWNER) != h)
                && windows_sys::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled(h) != 0 =>
        {
            ShowWindow(h, SW_HIDE);
            0
        }
        WM_CLOSE => {
            ShowWindow(h, SW_HIDE);
            0
        }
        WM_COMMAND if w >> 16 == 0 => {
            let id = w & 65535;
            if matches!(id, 61..=65) {
                ShowWindow(h, SW_HIDE);
            }
            PostMessageW(GetWindow(h, GW_OWNER), ACTION, id, 0);
            0
        }
        WM_DESTROY => 0,
        _ => DefWindowProcW(h, m, w, l),
    }
}
pub unsafe fn create(owner: HWND) -> HWND {
    let class = wide("ClineRemote.Panel");
    let instance = GetModuleHandleW(nil());
    let wc = WNDCLASSW {
        lpfnWndProc: Some(panel_proc),
        hInstance: instance,
        lpszClassName: class.as_ptr(),
        hCursor: LoadCursorW(nil(), IDC_ARROW),
        style: CS_DROPSHADOW,
        ..zeroed()
    };
    RegisterClassW(&wc);
    let panel = CreateWindowExW(
        WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
        class.as_ptr(),
        wide(APP).as_ptr(),
        WS_POPUP | WS_CLIPCHILDREN,
        0,
        0,
        WIDTH,
        HEIGHT,
        owner,
        nil(),
        instance,
        nil(),
    );
    if panel.is_null() {
        return panel;
    }
    SetWindowRgn(
        panel,
        CreateRoundRectRgn(0, 0, WIDTH + 1, HEIGHT + 1, 22, 22),
        1,
    );
    let button = |id: i32, t: &str, x, y, w, height| {
        let child = CreateWindowExW(
            0,
            wide("BUTTON").as_ptr(),
            wide(t).as_ptr(),
            WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_OWNERDRAW as u32,
            x,
            y,
            w,
            height,
            panel,
            id as _,
            nil(),
            nil(),
        );
        hover(child);
    };
    CreateWindowExW(
        0,
        wide("STATIC").as_ptr(),
        nil(),
        WS_CHILD,
        0,
        0,
        0,
        0,
        panel,
        52 as _,
        nil(),
        nil(),
    );
    button(70, "Show tray icon at Windows sign-in", 14, 45, 312, 34);
    for i in 0..2 {
        let y = 88 + i * 94;
        CreateWindowExW(
            0,
            wide("STATIC").as_ptr(),
            nil(),
            WS_CHILD,
            0,
            0,
            0,
            0,
            panel,
            (50 + i) as _,
            nil(),
            nil(),
        );
        button(82 + i, "Restart", 186, y + 12, 76, 32);
        button(80 + i, "Start", 266, y + 12, 56, 32);
        button(71 + i, "Start at Windows sign-in", 17, y + 51, 304, 30);
    }
    for (id, t, y) in [
        (61, "Open Cline Remote", 282),
        (65, "Settings", 317),
        (62, "View logs", 352),
        (63, "Quit Cline Remote", 397),
    ] {
        button(id, t, 8, y, 324, 34);
    }
    panel
}
impl App {
    pub unsafe fn refresh_panel(&self) {
        let h = self.panel;
        if h.is_null() {
            return;
        }
        if field(h, 52) != self.c.port {
            put(h, 52, &self.c.port);
            InvalidateRect(h, nil(), 0);
        }
        for i in 0..3 {
            tick(h, 70 + i, self.c.auto[i as usize]);
        }
        for i in 0..2 {
            let active = self.workers[i].is_some() || self.want[i];
            let id = i as i32;
            let title = if active { "Stop" } else { "Start" };
            if field(h, 80 + id) != title {
                put(h, 80 + id, title);
            }
            let restart = GetDlgItem(h, 82 + id);
            if (GetWindowLongW(restart, GWL_STYLE) as u32 & WS_VISIBLE != 0) != active {
                ShowWindow(restart, if active { SW_SHOWNA } else { SW_HIDE });
            }
            EnableWindow(GetDlgItem(h, 82 + id), active as i32);
            if field(h, 50 + id) != self.status[i] {
                put(h, 50 + id, &self.status[i]);
                InvalidateRect(h, nil(), 0);
            }
        }
    }
    pub unsafe fn menu(&mut self) {
        let h = self.panel;
        if h.is_null() {
            self.show();
            return;
        }
        if IsWindowVisible(h) != 0 {
            ShowWindow(h, SW_HIDE);
            return;
        }
        self.refresh_panel();
        let mut p = zeroed();
        GetCursorPos(&mut p);
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as _,
            ..zeroed()
        };
        GetMonitorInfoW(MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST), &mut info);
        let a = info.rcWork;
        let x = (p.x - WIDTH + 25).min(a.right - WIDTH - 8).max(a.left + 8);
        let y = if p.y - HEIGHT - 8 >= a.top {
            p.y - HEIGHT - 8
        } else {
            (p.y + 8).min(a.bottom - HEIGHT - 8).max(a.top + 8)
        };
        SetWindowPos(h, HWND_TOPMOST, x, y, WIDTH, HEIGHT, SWP_SHOWWINDOW);
        SetForegroundWindow(h);
        windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus(GetDlgItem(h, 70));
    }
}
