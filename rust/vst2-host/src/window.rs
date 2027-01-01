// A real window for plugins that only finish loading behind their own editor.
//
// A VST2 plugin that is a ROMpler may accept its whole state through effSetChunk and still render
// the patch it happened to hold, because the part that turns a preset into voices lives on the GUI
// thread. That thread exists only after effEditOpen hands the plugin an HWND, and it only runs when
// someone pumps messages for it. Nexus 3 is exactly that: the state round-trips (the readback
// differs from what was sent), the audio does not change, and the crash on a raw chunk is the plugin
// dereferencing something the editor would have built.
//
// So this is one window, hidden until asked otherwise, plus a bounded message pump. Nothing here is
// realtime: create() is called once, pump() is called between blocks, and the window is destroyed on
// drop. The window is created visible only because a plugin is entitled to refuse to build itself in
// a window that is not shown; --window-hidden asks for the other behaviour.
//
// No crate is used for the same reason the rest of this host has none: these are six functions and
// two structs, and a wrapper would add a build script and a C toolchain.

#![allow(non_snake_case, non_camel_case_types)]

use std::ffi::c_void;
use std::ptr;

type HWND = *mut c_void;
type HINSTANCE = *mut c_void;
type HMENU = *mut c_void;
type HICON = *mut c_void;
type HCURSOR = *mut c_void;
type HBRUSH = *mut c_void;
type WPARAM = usize;
type LPARAM = isize;
type LRESULT = isize;
type UINT = u32;
type DWORD = u32;

type WndProc = unsafe extern "system" fn(HWND, UINT, WPARAM, LPARAM) -> LRESULT;

#[repr(C)]
struct WndClassW {
    style: UINT,
    lpfnWndProc: Option<WndProc>,
    cbClsExtra: i32,
    cbWndExtra: i32,
    hInstance: HINSTANCE,
    hIcon: HICON,
    hCursor: HCURSOR,
    hbrBackground: HBRUSH,
    lpszMenuName: *const u16,
    lpszClassName: *const u16,
}

#[repr(C)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
struct Msg {
    hwnd: HWND,
    message: UINT,
    wParam: WPARAM,
    lParam: LPARAM,
    time: DWORD,
    pt: Point,
}

const WS_OVERLAPPEDWINDOW: DWORD = 0x00CF_0000;
const CW_USEDEFAULT: i32 = -0x8000_0000;
const SW_HIDE: i32 = 0;
const SW_SHOW: i32 = 5;
const PM_REMOVE: UINT = 0x0001;

#[link(name = "user32")]
extern "system" {
    fn RegisterClassW(class: *const WndClassW) -> u16;
    fn CreateWindowExW(
        ex_style: DWORD,
        class_name: *const u16,
        window_name: *const u16,
        style: DWORD,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: HWND,
        menu: HMENU,
        instance: HINSTANCE,
        param: *mut c_void,
    ) -> HWND;
    fn DestroyWindow(hwnd: HWND) -> i32;
    fn DefWindowProcW(hwnd: HWND, msg: UINT, wparam: WPARAM, lparam: LPARAM) -> LRESULT;
    fn PeekMessageW(msg: *mut Msg, hwnd: HWND, min: UINT, max: UINT, remove: UINT) -> i32;
    fn TranslateMessage(msg: *const Msg) -> i32;
    fn DispatchMessageW(msg: *const Msg) -> LRESULT;
    fn ShowWindow(hwnd: HWND, cmd: i32) -> i32;
    fn UpdateWindow(hwnd: HWND) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: *const u16) -> HINSTANCE;
}

// UTF-16 with a terminator, built at run time so no literal has to be const-evaluated.
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: UINT, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

/// A window whose only purpose is to give a plugin a parent to build its editor in.
pub struct Window {
    hwnd: HWND,
}

impl Window {
    /// Create the window. `visible` decides whether it is shown; a plugin may build anyway when it
    /// is hidden, but it may also wait for its first paint, which a hidden window never gets.
    pub fn create(title: &str, visible: bool) -> Result<Window, String> {
        unsafe {
            let instance = GetModuleHandleW(ptr::null());
            if instance.is_null() {
                return Err("GetModuleHandleW returned null".to_string());
            }
            let class_name = wide("KIDVST2HostWindow");
            let window_name = wide(title);
            let class = WndClassW {
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: instance,
                hIcon: ptr::null_mut(),
                hCursor: ptr::null_mut(),
                hbrBackground: ptr::null_mut(),
                lpszMenuName: ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            // A class that is already registered is not an error: two hosts in one process, or a
            // second run after a crash inside the same process, both land here.
            RegisterClassW(&class);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                window_name.as_ptr(),
                WS_OVERLAPPEDWINDOW,
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                420,
                300,
                ptr::null_mut(),
                ptr::null_mut(),
                instance,
                ptr::null_mut(),
            );
            if hwnd.is_null() {
                return Err("CreateWindowExW returned null".to_string());
            }
            let window = Window { hwnd };
            // The window exists either way; showing it is a separate call, and the plugin sees the
            // difference between "created" and "painted".
            ShowWindow(hwnd, if visible { SW_SHOW } else { SW_HIDE });
            UpdateWindow(hwnd);
            window.pump(64);
            Ok(window)
        }
    }

    pub fn hwnd(&self) -> HWND {
        self.hwnd
    }

    /// Drain the queue, up to `budget` messages, and return how many were dispatched. A bounded
    /// pump is what keeps a plugin that posts continuously from starving the render loop.
    pub fn pump(&self, budget: usize) -> usize {
        unsafe {
            let mut dispatched = 0usize;
            let mut msg: Msg = std::mem::zeroed();
            while dispatched < budget
                && PeekMessageW(&mut msg, ptr::null_mut(), 0, 0, PM_REMOVE) != 0
            {
                if msg.message == 0x0012 {
                    // WM_QUIT: the window was asked to close. DestroyWindow runs on drop, so this
                    // only stops the pump rather than tearing anything down mid-render.
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
                dispatched += 1;
            }
            dispatched
        }
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        unsafe {
            if !self.hwnd.is_null() {
                DestroyWindow(self.hwnd);
            }
        }
    }
}
