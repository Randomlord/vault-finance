//! macOS Login Keychain storage for Vault Finance secrets.
//!
//! Refresh tokens, device identity, and biometric device keys live here.
//! The implementation talks to the **legacy file-based Login Keychain**
//! (`SecKeychain` / generic-password items in the user domain). That API
//! works for locally built, ad-hoc signed apps (`codesign --sign -`) and
//! does **not** need a paid Apple Developer account, a provisioning
//! profile, or Data Protection Keychain entitlements.
//!
//! The Data Protection Keychain (`kSecUseDataProtectionKeychain`) is never
//! requested. That API returns `errSecMissingEntitlement` (-34018) when the
//! binary has no `application-identifier` / `keychain-access-groups`
//! entitlements, which ad-hoc signatures cannot carry.
//!
//! Service and account names match the previous `keyring` entries
//! (`com.vault-finance.desktop` + the secret key) so an upgrade keeps
//! existing Login Keychain items.

// Helpers and the public API are exercised on macOS and in unit tests.
// The Linux/Windows library build keeps the stubs so the commands stay
// registered, which otherwise looks unused to rustc.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

/// Keychain service name. Same value the earlier `keyring` path used.
pub const SERVICE: &str = "com.vault-finance.desktop";

/// `errSecMissingEntitlement` — Data Protection Keychain without entitlements.
pub const ERR_SEC_MISSING_ENTITLEMENT: i32 = -34018;
/// `errSecItemNotFound`
pub const ERR_SEC_ITEM_NOT_FOUND: i32 = -25300;
/// `errSecDuplicateItem`
pub const ERR_SEC_DUPLICATE_ITEM: i32 = -25299;
/// `errSecAuthFailed` / user denied a Login Keychain prompt.
pub const ERR_SEC_AUTH_FAILED: i32 = -25293;
/// `errSecUserCanceled`
pub const ERR_SEC_USER_CANCELED: i32 = -128;
/// `errSecInteractionNotAllowed` — keychain locked, no UI allowed.
pub const ERR_SEC_INTERACTION_NOT_ALLOWED: i32 = -25308;

#[derive(Debug, thiserror::Error)]
pub enum KeychainError {
    #[error("secret key must not be empty")]
    EmptyKey,
    #[error(
        "macOS refused Data Protection Keychain access (errSecMissingEntitlement). Vault Finance stores secrets in the Login Keychain instead; rebuild with the Login Keychain path."
    )]
    MissingEntitlement,
    #[error("the Login Keychain is locked or unavailable: {0}")]
    Unavailable(String),
    #[error("Login Keychain error: {0}")]
    Other(String),
}

/// True when a Security.framework status is the entitlement error ad-hoc
/// builds hit if anything asks for the Data Protection Keychain.
pub fn is_missing_entitlement(code: i32) -> bool {
    code == ERR_SEC_MISSING_ENTITLEMENT
}

pub fn is_not_found(code: i32) -> bool {
    code == ERR_SEC_ITEM_NOT_FOUND
}

fn reject_empty(key: &str) -> Result<(), KeychainError> {
    if key.is_empty() {
        Err(KeychainError::EmptyKey)
    } else {
        Ok(())
    }
}

pub fn map_status(code: i32, message: impl Into<String>) -> KeychainError {
    if is_missing_entitlement(code) {
        KeychainError::MissingEntitlement
    } else if matches!(
        code,
        ERR_SEC_AUTH_FAILED | ERR_SEC_USER_CANCELED | ERR_SEC_INTERACTION_NOT_ALLOWED
    ) {
        KeychainError::Unavailable(message.into())
    } else {
        KeychainError::Other(format!("{} ({code})", message.into()))
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};
    use security_framework::os::macos::passwords::find_generic_password;

    fn user_keychain() -> Result<SecKeychain, KeychainError> {
        // User domain == the Login Keychain of the signed-in macOS account.
        SecKeychain::default_for_domain(SecPreferencesDomain::User)
            .map_err(|e| map_status(e.code(), format!("couldn't open the Login Keychain: {e}")))
    }

    fn find(key: &str) -> Result<Option<String>, KeychainError> {
        reject_empty(key)?;
        let keychain = user_keychain()?;
        match find_generic_password(Some(&[keychain]), SERVICE, key) {
            Ok((bytes, _)) => {
                let value = String::from_utf8(bytes.to_vec()).map_err(|_| {
                    KeychainError::Other("Login Keychain item is not valid UTF-8".into())
                })?;
                Ok(Some(value))
            }
            Err(e) if is_not_found(e.code()) => Ok(None),
            Err(e) => Err(map_status(e.code(), e.to_string())),
        }
    }

    pub fn get(key: &str) -> Result<Option<String>, KeychainError> {
        find(key)
    }

    pub fn set(key: &str, value: &str) -> Result<(), KeychainError> {
        reject_empty(key)?;
        let keychain = user_keychain()?;
        match keychain.set_generic_password(SERVICE, key, value.as_bytes()) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == ERR_SEC_DUPLICATE_ITEM => {
                // Replace: delete the old generic-password item, then add.
                delete(key)?;
                keychain
                    .set_generic_password(SERVICE, key, value.as_bytes())
                    .map_err(|e| map_status(e.code(), e.to_string()))
            }
            Err(e) => Err(map_status(e.code(), e.to_string())),
        }
    }

    pub fn delete(key: &str) -> Result<(), KeychainError> {
        reject_empty(key)?;
        let keychain = user_keychain()?;
        match find_generic_password(Some(&[keychain]), SERVICE, key) {
            Ok((_, item)) => {
                item.delete();
                Ok(())
            }
            Err(e) if is_not_found(e.code()) => Ok(()),
            Err(e) => Err(map_status(e.code(), e.to_string())),
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    use super::*;

    pub fn get(_key: &str) -> Result<Option<String>, KeychainError> {
        Err(KeychainError::Unavailable(
            "the Login Keychain is only available on macOS".into(),
        ))
    }

    pub fn set(_key: &str, _value: &str) -> Result<(), KeychainError> {
        Err(KeychainError::Unavailable(
            "the Login Keychain is only available on macOS".into(),
        ))
    }

    pub fn delete(_key: &str) -> Result<(), KeychainError> {
        Err(KeychainError::Unavailable(
            "the Login Keychain is only available on macOS".into(),
        ))
    }
}

pub fn get(key: &str) -> Result<Option<String>, KeychainError> {
    imp::get(key)
}

pub fn set(key: &str, value: &str) -> Result<(), KeychainError> {
    imp::set(key, value)
}

pub fn delete(key: &str) -> Result<(), KeychainError> {
    imp::delete(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_entitlement_is_minus_34018() {
        assert!(is_missing_entitlement(-34018));
        assert!(!is_missing_entitlement(-25300));
        match map_status(-34018, "SecItemAdd") {
            KeychainError::MissingEntitlement => {}
            other => panic!("expected MissingEntitlement, got {other:?}"),
        }
    }

    #[test]
    fn item_not_found_is_recognized() {
        assert!(is_not_found(-25300));
        assert!(!is_not_found(0));
    }

    #[test]
    fn empty_keys_are_rejected() {
        assert!(matches!(reject_empty(""), Err(KeychainError::EmptyKey)));
        assert!(reject_empty("session:https://192.168.4.44:8443").is_ok());
    }

    #[test]
    fn locked_keychain_is_unavailable() {
        match map_status(ERR_SEC_INTERACTION_NOT_ALLOWED, "locked") {
            KeychainError::Unavailable(_) => {}
            other => panic!("expected Unavailable, got {other:?}"),
        }
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn stubs_refuse_off_macos() {
        assert!(get("session").is_err());
        assert!(set("session", "x").is_err());
        assert!(delete("session").is_err());
    }
}
