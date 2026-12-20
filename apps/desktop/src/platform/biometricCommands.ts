/**
 * Tauri command names for the biometric unlock gate and secret store.
 * macOS uses dedicated Touch ID + Login Keychain commands; other platforms
 * keep the existing cross-platform entry points.
 */
export function biometricCommands(platformName: string): {
  status: string;
  authenticate: string;
  cancel: string;
  getSecret: string;
  setSecret: string;
  deleteSecret: string;
} {
  if (platformName === "macos") {
    return {
      status: "touchid_status",
      authenticate: "touchid_authenticate",
      cancel: "touchid_cancel",
      getSecret: "login_keychain_get",
      setSecret: "login_keychain_set",
      deleteSecret: "login_keychain_delete",
    };
  }
  return {
    status: "biometric_status",
    authenticate: "biometric_authenticate",
    cancel: "biometric_cancel",
    getSecret: "get_secret",
    setSecret: "set_secret",
    deleteSecret: "delete_secret",
  };
}
