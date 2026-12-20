mod biometric;
mod commands;
mod lockwatch;
mod login_keychain;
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
        builder = builder.plugin(tauri_plugin_biometric::init()).plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        );
    }
    // Android: BiometricPrompt, encrypted secret storage, edge-to-edge
    // insets, and outside links / the NetBird app handoff.
    #[cfg(target_os = "android")]
    {
        builder = builder
            .plugin(tauri_plugin_biometric::init())
            .plugin(tauri_plugin_vault_android::init())
            .plugin(
                tauri_plugin_opener::Builder::new()
                    .open_js_links_on_click(false)
                    .build(),
            );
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
            biometric::touchid_status,
            biometric::touchid_authenticate,
            biometric::touchid_cancel,
            commands::login_keychain_get,
            commands::login_keychain_set,
            commands::login_keychain_delete,
            commands::android_window_insets,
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
                allow_microphone(&window);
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

/// Linux: WebKitGTK ships with media capture off and denies permission
/// requests nobody answers. Meetings record from the microphone, so turn
/// capture on and grant microphone requests (the page only asks for audio,
/// and only when someone presses Record). Camera requests stay denied.
#[cfg(target_os = "linux")]
fn allow_microphone(window: &tauri::WebviewWindow) {
    use webkit2gtk::glib::Cast;
    use webkit2gtk::{
        PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt,
    };
    let result = window.with_webview(|webview| {
        let view = webview.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
        }
        view.connect_permission_request(|_, request| {
            match request.downcast_ref::<UserMediaPermissionRequest>() {
                Some(media) if media.is_for_audio_device() && !media.is_for_video_device() => {
                    request.allow();
                    true
                }
                _ => false,
            }
        });
    });
    if let Err(e) = result {
        eprintln!("couldn't enable the microphone in the web view: {e}");
    }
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

