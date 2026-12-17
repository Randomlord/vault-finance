mod biometric;
mod commands;
mod lockwatch;
mod netbird;
mod tailscale;
mod tls;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_process::init());
    // Auto-update and the one-copy rule are desktop-only; iOS installs the
    // app itself and never starts a second copy.
    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            // Second launch focuses the existing window instead of a new process.
            .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }));
    }
    // Face ID / Touch ID, and Safari for outside links. Only the Rust side
    // calls these plugins, so the webview gets no permissions for them.
    #[cfg(target_os = "ios")]
    {
        builder = builder
            .plugin(tauri_plugin_biometric::init())
            .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build());
    }
    // Android: outside links and the NetBird app handoff open through the
    // system, the same way.
    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build());
    }
    builder
        .invoke_handler(tauri::generate_handler![
            commands::http_request,
            commands::http_request_stream,
            commands::cancel_stream,
            commands::probe_server,
            commands::get_secret,
            commands::set_secret,
            commands::delete_secret,
            commands::open_admin_window,
            commands::tailscale_status,
            commands::tailscale_up,
            commands::tailscale_down,
            commands::netbird_status,
            commands::netbird_up,
            commands::netbird_down,
            commands::netbird_install,
            commands::open_external,
            commands::external_updater_available,
            commands::run_external_updater,
            biometric::biometric_status,
            biometric::biometric_authenticate,
            biometric::biometric_cancel,
        ])
        .setup(|app| {
            // Lock the app when the screen locks or the computer sleeps.
            lockwatch::start(app.handle().clone());
            #[cfg(target_os = "ios")]
            if let Some(window) = app.get_webview_window("main") {
                full_bleed_webview(&window);
            }
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                enable_media_stream(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window quits: nothing keeps running in the
            // background (no tray), and the next start is locked.
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    window.app_handle().exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// iPhone: let the page fill the whole screen. By default the WKWebView's
/// scroll view insets its content by the safe areas (notch + home bar), which
/// shrinks the page by ~96pt and leaves the bare web-view background showing
/// at the bottom. The stylesheet already pads with `env(safe-area-inset-*)`
/// (index.html sets `viewport-fit=cover`), so turn the automatic inset off.
#[cfg(target_os = "ios")]
fn full_bleed_webview(window: &tauri::WebviewWindow) {
    use objc2::{msg_send, runtime::AnyObject};
    // UIScrollViewContentInsetAdjustmentBehavior.never
    const NEVER: isize = 2;
    let result = window.with_webview(|webview| unsafe {
        let wk = webview.inner() as *mut AnyObject;
        let scroll: *mut AnyObject = msg_send![wk, scrollView];
        let _: () = msg_send![scroll, setContentInsetAdjustmentBehavior: NEVER];
    });
    if let Err(e) = result {
        eprintln!("couldn't make the web view full screen: {e}");
    }
}

/// Linux: WebKitGTK ships with getUserMedia off; the voice assistant needs the microphone.
#[cfg(target_os = "linux")]
fn enable_media_stream(window: &tauri::WebviewWindow) {
    let result = window.with_webview(|webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_media_stream(true);
        }
    });
    if let Err(e) = result {
        eprintln!("couldn't turn on the microphone for voice: {e}");
    }
}
