import { describe, expect, it } from "vitest";
import { biometricCommands } from "./biometricCommands.js";

describe("biometricCommands", () => {
  it("uses Touch ID and Login Keychain commands on macOS", () => {
    expect(biometricCommands("macos")).toEqual({
      status: "touchid_status",
      authenticate: "touchid_authenticate",
      cancel: "touchid_cancel",
      getSecret: "login_keychain_get",
      setSecret: "login_keychain_set",
      deleteSecret: "login_keychain_delete",
    });
  });

  it("keeps the cross-platform commands on Windows and Linux", () => {
    for (const platform of ["windows", "linux", "ios", "android"]) {
      expect(biometricCommands(platform).status).toBe("biometric_status");
      expect(biometricCommands(platform).authenticate).toBe("biometric_authenticate");
      expect(biometricCommands(platform).getSecret).toBe("get_secret");
    }
  });
});
