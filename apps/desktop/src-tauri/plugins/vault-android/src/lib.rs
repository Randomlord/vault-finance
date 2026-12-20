//! Android host plugin: WindowInsets → CSS safe areas, and
//! EncryptedSharedPreferences for Vault Finance secrets.

use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager, Runtime,
};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Plugin(String),
}

#[cfg(mobile)]
impl From<tauri::plugin::mobile::PluginInvokeError> for Error {
    fn from(value: tauri::plugin::mobile::PluginInvokeError) -> Self {
        Error::Plugin(value.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WindowInsets {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
    pub ime: f64,
}

#[cfg(mobile)]
#[derive(Debug, Deserialize)]
struct SecretValue {
    value: Option<String>,
}

#[cfg(mobile)]
#[derive(Serialize)]
struct SecretKey<'a> {
    key: &'a str,
}

#[cfg(mobile)]
#[derive(Serialize)]
struct SecretSet<'a> {
    key: &'a str,
    value: &'a str,
}

pub struct VaultAndroid<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> VaultAndroid<R> {
    pub fn get_insets(&self) -> Result<WindowInsets> {
        #[cfg(mobile)]
        {
            return self
                .0
                .run_mobile_plugin("getInsets", ())
                .map_err(Into::into);
        }
        #[cfg(not(mobile))]
        {
            Err(Error::Plugin(
                "Android window insets are only available on Android.".into(),
            ))
        }
    }

    pub fn secret_get(&self, key: &str) -> Result<Option<String>> {
        #[cfg(mobile)]
        {
            let got: SecretValue = self
                .0
                .run_mobile_plugin("secretGet", SecretKey { key })
                .map_err(Error::from)?;
            return Ok(got.value);
        }
        #[cfg(not(mobile))]
        {
            let _ = key;
            Err(Error::Plugin(
                "Encrypted Android storage is only available on Android.".into(),
            ))
        }
    }

    pub fn secret_set(&self, key: &str, value: &str) -> Result<()> {
        #[cfg(mobile)]
        {
            return self
                .0
                .run_mobile_plugin("secretSet", SecretSet { key, value })
                .map_err(Into::into);
        }
        #[cfg(not(mobile))]
        {
            let _ = (key, value);
            Err(Error::Plugin(
                "Encrypted Android storage is only available on Android.".into(),
            ))
        }
    }

    pub fn secret_delete(&self, key: &str) -> Result<()> {
        #[cfg(mobile)]
        {
            return self
                .0
                .run_mobile_plugin("secretDelete", SecretKey { key })
                .map_err(Into::into);
        }
        #[cfg(not(mobile))]
        {
            let _ = key;
            Err(Error::Plugin(
                "Encrypted Android storage is only available on Android.".into(),
            ))
        }
    }
}

pub trait VaultAndroidExt<R: Runtime> {
    fn vault_android(&self) -> &VaultAndroid<R>;
}

impl<R: Runtime, T: Manager<R>> VaultAndroidExt<R> for T {
    fn vault_android(&self) -> &VaultAndroid<R> {
        self.state::<VaultAndroid<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("vault-android")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            {
                let handle =
                    api.register_android_plugin("com.vaultfinance.android", "VaultAndroidPlugin")?;
                app.manage(VaultAndroid(handle));
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = (app, api);
            }
            Ok(())
        })
        .build()
}
