//! Biometric user-presence check: Windows Hello, Touch ID, a fingerprint
//! reader via fprintd on Linux, Face ID on iPhone, or BiometricPrompt on
//! Android.
//!
//! This is a local gate only — it answers "is the device owner here right
//! now?". The credential it unlocks (a per-device sign-in key issued by the
//! server) lives in the OS keychain next to the refresh tokens, and the server
//! can revoke it at any time. Nothing biometric ever leaves the OS.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BiometricStatus {
    pub available: bool,
    /// What to call it in the UI: "Windows Hello", "Touch ID", "Fingerprint".
    pub label: String,
    /// Why it's unavailable, in words the user can act on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum BiometricError {
    #[error("cancelled")]
    Cancelled,
    /// The system or the app called it off (iOS: the app left the screen
    /// mid-prompt), not the person. Callers retry once the app is back.
    #[allow(dead_code)] // only iOS produces it
    #[error("interrupted")]
    Interrupted,
    #[error("not recognized")]
    Failed,
    #[error("{0}")]
    Unavailable(String),
}

impl Serialize for BiometricError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        // The frontend switches on these prefixes, not free text.
        s.serialize_str(&match self {
            BiometricError::Cancelled => "cancelled".to_string(),
            BiometricError::Interrupted => "interrupted".to_string(),
            BiometricError::Failed => "failed".to_string(),
            BiometricError::Unavailable(why) => format!("unavailable: {why}"),
        })
    }
}

#[tauri::command]
pub async fn biometric_status(#[allow(unused_variables)] app: tauri::AppHandle) -> BiometricStatus {
    // The iOS / Android plugin lives on the app handle; the desktop APIs are global.
    #[cfg(any(target_os = "ios", target_os = "android"))]
    return imp::status_for(&app).await;
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    imp::status().await
}

#[tauri::command]
pub async fn biometric_authenticate(
    window: tauri::WebviewWindow,
    reason: String,
) -> Result<(), BiometricError> {
    imp::authenticate(&window, &reason).await
}

/// Abort an in-progress fingerprint scan (Linux only — Windows Hello and
/// Touch ID draw their own dialog with a Cancel button).
#[tauri::command]
pub fn biometric_cancel() {
    #[cfg(target_os = "linux")]
    imp::CANCEL.notify(usize::MAX);
}

/// Touch ID availability. macOS uses LocalAuthentication; every other
/// platform returns a safe stub so Linux/Windows checks stay green.
#[tauri::command]
pub async fn touchid_status(#[allow(unused_variables)] app: tauri::AppHandle) -> BiometricStatus {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        return imp::status().await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        unavailable("Touch ID", "Touch ID is only available on macOS.")
    }
}

/// Prompt for Touch ID. Cancel / fallback / unavailable all leave the
/// password sign-in path open in the UI.
#[tauri::command]
pub async fn touchid_authenticate(
    window: tauri::WebviewWindow,
    reason: String,
) -> Result<(), BiometricError> {
    #[cfg(target_os = "macos")]
    {
        return imp::authenticate(&window, &reason).await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, reason);
        Err(BiometricError::Unavailable(
            "Touch ID is only available on macOS.".into(),
        ))
    }
}

/// Touch ID draws its own Cancel button; nothing to abort from the UI.
#[tauri::command]
pub fn touchid_cancel() {}

/// Map a LocalAuthentication `LAError` code to the result the UI already
/// understands. Compiled on every platform so Linux CI can unit-test it.
///
/// Codes from `<LocalAuthentication/LAError.h>`:
/// -1 authenticationFailed, -2 userCancel, -3 userFallback, -4 systemCancel,
/// -5 passcodeNotSet, -6 biometryNotAvailable, -7 biometryNotEnrolled,
/// -8 biometryLockout, -9 appCancel.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn map_la_error(code: isize) -> BiometricError {
    match code {
        -2 | -3 | -4 | -9 => BiometricError::Cancelled,
        -1 => BiometricError::Failed,
        -5 => {
            BiometricError::Unavailable("Set a password on this Mac before using Touch ID.".into())
        }
        -6 => BiometricError::Unavailable("This Mac doesn't have Touch ID available.".into()),
        -7 => BiometricError::Unavailable(
            "Touch ID isn't set up — add a fingerprint in System Settings → Touch ID & Password."
                .into(),
        ),
        -8 => BiometricError::Unavailable(
            "Touch ID is locked. Unlock it with your Mac password, then try again.".into(),
        ),
        _ => BiometricError::Failed,
    }
}

/// Human-readable reason when `canEvaluatePolicy` fails, for Settings.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn la_unavailable_reason(code: isize) -> String {
    match map_la_error(code) {
        BiometricError::Unavailable(why) => why,
        BiometricError::Cancelled => "Touch ID was cancelled.".into(),
        BiometricError::Failed | BiometricError::Interrupted => {
            "This Mac doesn't have Touch ID available.".into()
        }
    }
}

fn unavailable(label: &str, reason: impl Into<String>) -> BiometricStatus {
    BiometricStatus {
        available: false,
        label: label.into(),
        reason: Some(reason.into()),
    }
}

fn available(label: &str) -> BiometricStatus {
    BiometricStatus {
        available: true,
        label: label.into(),
        reason: None,
    }
}

// ── Windows: Windows Hello (face, fingerprint, or PIN) ──

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::{factory, HSTRING};
    use windows::Security::Credentials::UI::{
        UserConsentVerificationResult, UserConsentVerifier, UserConsentVerifierAvailability,
    };
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows_future::IAsyncOperation;

    const LABEL: &str = "Windows Hello";

    pub async fn status() -> BiometricStatus {
        tauri::async_runtime::spawn_blocking(|| {
            let availability = UserConsentVerifier::CheckAvailabilityAsync()
                .and_then(|op| op.get())
                .unwrap_or(UserConsentVerifierAvailability::DeviceNotPresent);
            match availability {
                UserConsentVerifierAvailability::Available => available(LABEL),
                UserConsentVerifierAvailability::NotConfiguredForUser => unavailable(
                    LABEL,
                    "Windows Hello isn't set up — add a face, fingerprint or PIN in Settings → Accounts → Sign-in options.",
                ),
                UserConsentVerifierAvailability::DisabledByPolicy => {
                    unavailable(LABEL, "Windows Hello is disabled by your organization's policy.")
                }
                _ => unavailable(LABEL, "No Windows Hello device found on this PC."),
            }
        })
        .await
        .unwrap_or_else(|_| unavailable(LABEL, "Couldn't check Windows Hello."))
    }

    pub async fn authenticate(
        window: &tauri::WebviewWindow,
        reason: &str,
    ) -> Result<(), BiometricError> {
        // Parent the prompt to our window; the plain RequestVerificationAsync
        // often opens behind the app with no taskbar entry.
        let hwnd = window
            .hwnd()
            .map_err(|e| BiometricError::Unavailable(e.to_string()))?
            .0 as isize;
        let reason = reason.to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>()
                .map_err(|e| BiometricError::Unavailable(e.message().to_string()))?;
            let op: IAsyncOperation<UserConsentVerificationResult> = unsafe {
                interop.RequestVerificationForWindowAsync(HWND(hwnd as _), &HSTRING::from(reason))
            }
            .map_err(|e| BiometricError::Unavailable(e.message().to_string()))?;
            match op.get() {
                Ok(UserConsentVerificationResult::Verified) => Ok(()),
                Ok(UserConsentVerificationResult::Canceled) => Err(BiometricError::Cancelled),
                Ok(UserConsentVerificationResult::RetriesExhausted) => Err(BiometricError::Failed),
                Ok(_) => Err(BiometricError::Unavailable(
                    "Windows Hello isn't available right now.".into(),
                )),
                Err(e) => Err(BiometricError::Unavailable(e.message().to_string())),
            }
        })
        .await
        .map_err(|e| BiometricError::Unavailable(e.to_string()))?
    }
}

// ── macOS: Touch ID via LocalAuthentication (LAContext) ──
//
// The prompt is a system dialog. It does not need a paid Apple Developer
// account, Hardened Runtime, or Data Protection Keychain entitlements.
// After a successful check the frontend reads the device key from the
// Login Keychain (login_keychain.rs).

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};
    use std::any::Any;
    use std::cell::RefCell;
    use std::sync::mpsc;

    const LABEL: &str = "Touch ID";
    const POLICY: LAPolicy = LAPolicy::DeviceOwnerAuthenticationWithBiometrics;

    // LAContext and the reply block are not Send. They are created, stored,
    // and dropped only on the AppKit main thread. The reply itself arrives
    // on a LocalAuthentication private queue and only sends a channel message.
    // The block's concrete closure type is stored behind `Any` so we do not
    // have to name it.
    thread_local! {
        static LIVE_PROMPT: RefCell<Option<Box<dyn Any>>> = const { RefCell::new(None) };
    }

    fn release_live_prompt() {
        LIVE_PROMPT.with(|slot| slot.borrow_mut().take());
    }

    fn store_live_prompt(ctx: Retained<LAContext>, reply: impl Any + 'static) {
        LIVE_PROMPT.with(|slot| *slot.borrow_mut() = Some(Box::new((ctx, reply))));
    }

    #[allow(unused_unsafe)]
    pub async fn status() -> BiometricStatus {
        // canEvaluatePolicy does not present UI, so a worker thread is fine.
        tauri::async_runtime::spawn_blocking(|| {
            let ctx = unsafe { LAContext::new() };
            match unsafe { ctx.canEvaluatePolicy_error(POLICY) } {
                Ok(()) => available(LABEL),
                Err(err) => unavailable(LABEL, la_unavailable_reason(err.code())),
            }
        })
        .await
        .unwrap_or_else(|_| unavailable(LABEL, "Couldn't check Touch ID."))
    }

    fn start_prompt(reason: String, tx: mpsc::Sender<Result<(), BiometricError>>) {
        // Must run on the main thread: LocalAuthentication presents AppKit UI.
        release_live_prompt();
        let ctx = unsafe { LAContext::new() };
        unsafe {
            // Shown after a failed match. Choosing it reports userFallback,
            // which we treat as cancel so the Vault password field stays up.
            ctx.setLocalizedFallbackTitle(Some(&NSString::from_str("Use Password")));
        }
        if let Err(err) = unsafe { ctx.canEvaluatePolicy_error(POLICY) } {
            let _ = tx.send(Err(map_la_error(err.code())));
            return;
        }
        let reply = RcBlock::new(move |ok: Bool, err: *mut NSError| {
            let outcome = if ok.as_bool() {
                Ok(())
            } else {
                match unsafe { err.as_ref() }.map(|e| e.code()) {
                    Some(code) => Err(map_la_error(code)),
                    None => Err(BiometricError::Failed),
                }
            };
            let _ = tx.send(outcome);
        });
        // Keep both alive until the reply fires; dropping LAContext cancels
        // the evaluation (Apple: "keep a strong reference to the context").
        let ctx_for_eval = ctx.clone();
        store_live_prompt(ctx, reply.clone());
        unsafe {
            ctx_for_eval.evaluatePolicy_localizedReason_reply(
                POLICY,
                &NSString::from_str(&reason),
                &reply,
            )
        };
    }

    #[allow(unused_unsafe)]
    pub async fn authenticate(
        window: &tauri::WebviewWindow,
        reason: &str,
    ) -> Result<(), BiometricError> {
        let reason = if reason.trim().is_empty() {
            "Sign in to Vault Finance".to_string()
        } else {
            reason.to_owned()
        };
        let (tx, rx) = mpsc::channel::<Result<(), BiometricError>>();
        let window_for_prompt = window.clone();
        window
            .run_on_main_thread(move || {
                start_prompt(reason, tx);
            })
            .map_err(|e| BiometricError::Unavailable(e.to_string()))?;

        let outcome = tauri::async_runtime::spawn_blocking(move || {
            rx.recv().unwrap_or(Err(BiometricError::Unavailable(
                "Touch ID stopped responding.".into(),
            )))
        })
        .await
        .map_err(|e| BiometricError::Unavailable(e.to_string()))?;

        // Drop the retained context on the same thread that created it.
        let _ = window_for_prompt.run_on_main_thread(release_live_prompt);
        outcome
    }
}

// ── Linux: fingerprint reader via fprintd (net.reactivated.Fprint on the system bus) ──

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use event_listener::Event;
    use futures_lite::{future, StreamExt};
    use std::time::Duration;
    use zbus::zvariant::OwnedObjectPath;
    use zbus::{Connection, Proxy};

    const LABEL: &str = "Fingerprint";
    const DEST: &str = "net.reactivated.Fprint";
    const DEVICE_IFACE: &str = "net.reactivated.Fprint.Device";
    /// fprintd itself never times out; don't leave the reader claimed forever.
    const SCAN_TIMEOUT: Duration = Duration::from_secs(30);

    pub static CANCEL: Event = Event::new();

    async fn device(conn: &Connection) -> Result<Proxy<'static>, String> {
        let manager = Proxy::new(
            conn,
            DEST,
            "/net/reactivated/Fprint/Manager",
            "net.reactivated.Fprint.Manager",
        )
        .await
        .map_err(|e| e.to_string())?;
        let path: OwnedObjectPath = manager
            .call("GetDefaultDevice", &())
            .await
            .map_err(|_| "No supported fingerprint reader found.".to_string())?;
        Proxy::new(conn, DEST, path, DEVICE_IFACE)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn status() -> BiometricStatus {
        let Ok(conn) = Connection::system().await else {
            return unavailable(LABEL, "Can't reach the system bus.");
        };
        let dev = match device(&conn).await {
            Ok(d) => d,
            Err(_) => {
                return unavailable(
                    LABEL,
                    "No supported fingerprint reader found (needs fprintd and a libfprint-supported reader).",
                )
            }
        };
        // "" = the user this process runs as.
        match dev.call::<_, _, Vec<String>>("ListEnrolledFingers", &("",)).await {
            Ok(fingers) if !fingers.is_empty() => available(LABEL),
            _ => unavailable(
                LABEL,
                "No fingerprints enrolled — add one in your desktop's user settings (or `fprintd-enroll`).",
            ),
        }
    }

    pub async fn authenticate(
        _window: &tauri::WebviewWindow,
        _reason: &str,
    ) -> Result<(), BiometricError> {
        let conn = Connection::system()
            .await
            .map_err(|e| BiometricError::Unavailable(e.to_string()))?;
        let dev = device(&conn).await.map_err(BiometricError::Unavailable)?;
        dev.call::<_, _, ()>("Claim", &("",))
            .await
            .map_err(|e| BiometricError::Unavailable(format!("fingerprint reader is busy: {e}")))?;

        let scan = async {
            // Subscribe before starting so the first status can't be missed.
            let mut statuses = dev
                .receive_signal("VerifyStatus")
                .await
                .map_err(|e| BiometricError::Unavailable(e.to_string()))?;
            dev.call::<_, _, ()>("VerifyStart", &("any",))
                .await
                .map_err(|e| BiometricError::Unavailable(e.to_string()))?;
            while let Some(msg) = statuses.next().await {
                let Ok((result, done)) = msg.body().deserialize::<(String, bool)>() else {
                    continue;
                };
                match result.as_str() {
                    "verify-match" => return Ok(()),
                    "verify-no-match" => return Err(BiometricError::Failed),
                    // verify-retry-scan / -swipe-too-short / -finger-not-centered /
                    // -remove-and-retry: the reader keeps going.
                    _ if !done => continue,
                    _ => {
                        return Err(BiometricError::Unavailable(format!(
                            "fingerprint reader error ({result})"
                        )))
                    }
                }
            }
            Err(BiometricError::Unavailable(
                "fingerprint reader went away".into(),
            ))
        };
        let cancelled = async {
            CANCEL.listen().await;
            Err(BiometricError::Cancelled)
        };
        let timed_out = async {
            async_io::Timer::after(SCAN_TIMEOUT).await;
            Err(BiometricError::Cancelled)
        };
        let outcome = future::or(scan, future::or(cancelled, timed_out)).await;

        // Always hand the reader back, whatever happened above.
        let _ = dev.call::<_, _, ()>("VerifyStop", &()).await;
        let _ = dev.call::<_, _, ()>("Release", &()).await;
        outcome
    }
}

// ── iOS / Android: Face ID, Touch ID, or BiometricPrompt via tauri-plugin-biometric ──

/// Is our own Face ID prompt on screen? It makes iOS mark the app inactive,
/// which the lock watcher (lockwatch.rs) must not mistake for the person
/// leaving: no privacy cover, no "app left" lock signal.
#[cfg(target_os = "ios")]
pub fn prompting() -> bool {
    imp::PROMPTING.load(std::sync::atomic::Ordering::SeqCst)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
mod imp {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::plugin::mobile::PluginInvokeError;
    use tauri::Manager;
    use tauri_plugin_biometric::{AuthOptions, BiometricExt, BiometryType};

    pub(super) static PROMPTING: AtomicBool = AtomicBool::new(false);
    /// Clears PROMPTING however the prompt ends.
    struct Prompting;
    impl Drop for Prompting {
        fn drop(&mut self) {
            PROMPTING.store(false, Ordering::SeqCst);
        }
    }

    // LAError / BiometricPrompt names the native side rejects with: the
    // person backed out...
    const CANCEL_CODES: [&str; 3] = ["userCancel", "userFallback", "negativeButton"];
    // ...or the OS / the app called it off, e.g. the app left the screen
    // mid-prompt or wasn't in front to show it.
    const INTERRUPT_CODES: [&str; 3] = ["systemCancel", "appCancel", "notInteractive"];

    fn label(kind: &BiometryType) -> &'static str {
        #[cfg(target_os = "android")]
        {
            let _ = kind;
            "Biometric unlock"
        }
        #[cfg(target_os = "ios")]
        {
            match kind {
                BiometryType::TouchID => "Touch ID",
                _ => "Face ID",
            }
        }
    }

    fn unavailable_setup() -> &'static str {
        #[cfg(target_os = "android")]
        {
            "Biometric unlock isn't set up — add a fingerprint or face in Android Settings → Security."
        }
        #[cfg(target_os = "ios")]
        {
            "Face ID isn't set up — turn it on in Settings → Face ID & Passcode."
        }
    }

    fn unavailable_missing() -> &'static str {
        #[cfg(target_os = "android")]
        {
            "Biometric unlock isn't available on this phone."
        }
        #[cfg(target_os = "ios")]
        {
            "Face ID isn't available on this iPhone."
        }
    }

    pub async fn status_for(app: &tauri::AppHandle) -> BiometricStatus {
        match app.biometric().status() {
            Ok(s) if s.is_available => available(label(&s.biometry_type)),
            Ok(s) if s.error_code.as_deref() == Some("biometryNotEnrolled") => {
                unavailable(label(&s.biometry_type), unavailable_setup())
            }
            Ok(s) => unavailable(
                label(&s.biometry_type),
                s.error.unwrap_or_else(|| unavailable_missing().into()),
            ),
            Err(e) => unavailable(label(&BiometryType::None), e.to_string()),
        }
    }

    pub async fn authenticate(
        window: &tauri::WebviewWindow,
        reason: &str,
    ) -> Result<(), BiometricError> {
        let options = AuthOptions {
            // Biometrics only — the device PIN fallback would let anyone who
            // has watched the PIN being typed sign in.
            allow_device_credential: false,
            // A way out to the app's own password sign-in (reported as
            // userFallback, i.e. a cancel: the sign-in page shows).
            fallback_title: Some("Use Password".into()),
            cancel_title: Some("Use password".into()),
            title: Some("Vault Finance".into()),
            subtitle: Some(reason.to_owned()),
            ..Default::default()
        };
        PROMPTING.store(true, Ordering::SeqCst);
        let _prompting = Prompting;
        match window
            .app_handle()
            .biometric()
            .authenticate(reason.to_owned(), options)
        {
            Ok(()) => Ok(()),
            Err(tauri_plugin_biometric::Error::PluginInvoke(
                PluginInvokeError::InvokeRejected(rejected),
            )) if rejected
                .code
                .as_deref()
                .is_some_and(|c| CANCEL_CODES.contains(&c)) =>
            {
                Err(BiometricError::Cancelled)
            }
            Err(tauri_plugin_biometric::Error::PluginInvoke(
                PluginInvokeError::InvokeRejected(rejected),
            )) if rejected
                .code
                .as_deref()
                .is_some_and(|c| INTERRUPT_CODES.contains(&c)) =>
            {
                Err(BiometricError::Interrupted)
            }
            Err(tauri_plugin_biometric::Error::PluginInvoke(
                PluginInvokeError::InvokeRejected(rejected),
            )) if rejected.code.as_deref() == Some("authenticationFailed") => {
                Err(BiometricError::Failed)
            }
            Err(e) => Err(BiometricError::Unavailable(e.to_string())),
        }
    }
}

// ── Anything else ──

#[cfg(not(any(
    windows,
    target_os = "macos",
    target_os = "linux",
    target_os = "ios",
    target_os = "android"
)))]
mod imp {
    use super::*;

    pub async fn status() -> BiometricStatus {
        unavailable("Biometrics", "Not supported on this platform yet.")
    }

    pub async fn authenticate(
        _window: &tauri::WebviewWindow,
        _reason: &str,
    ) -> Result<(), BiometricError> {
        Err(BiometricError::Unavailable(
            "Not supported on this platform yet.".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_and_password_fallback_are_cancelled() {
        assert!(matches!(map_la_error(-2), BiometricError::Cancelled));
        assert!(matches!(map_la_error(-3), BiometricError::Cancelled));
        assert!(matches!(map_la_error(-4), BiometricError::Cancelled));
        assert!(matches!(map_la_error(-9), BiometricError::Cancelled));
    }

    #[test]
    fn failed_match_is_failed() {
        assert!(matches!(map_la_error(-1), BiometricError::Failed));
    }

    #[test]
    fn missing_hardware_and_enrollment_are_unavailable() {
        match map_la_error(-6) {
            BiometricError::Unavailable(why) => {
                assert!(why.contains("Touch ID"));
            }
            other => panic!("expected Unavailable, got {other:?}"),
        }
        match map_la_error(-7) {
            BiometricError::Unavailable(why) => {
                assert!(why.contains("isn't set up"));
            }
            other => panic!("expected Unavailable, got {other:?}"),
        }
        match map_la_error(-8) {
            BiometricError::Unavailable(why) => {
                assert!(why.contains("locked"));
            }
            other => panic!("expected Unavailable, got {other:?}"),
        }
    }

    #[test]
    fn unavailable_reason_is_actionable() {
        assert!(la_unavailable_reason(-7).contains("fingerprint"));
        assert!(la_unavailable_reason(-6).contains("doesn't have Touch ID"));
    }
}
