import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore, whenHubTokenRestored } from "../settingsStore";
import { DEFAULT_SETTINGS } from "../../types/settings";
import { mockPlatformCapabilities, mockPlatformCredentials, mockPlatformSettings } from "../../test-setup";

const SETTINGS_KEY = "application-settings";

function savedHub(): { rememberLogin: boolean; sessionToken: string | null } {
  return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}").hub;
}

function storeSaved(hub: Partial<typeof DEFAULT_SETTINGS.hub>): void {
  localStorage.setItem(
    SETTINGS_KEY,
    JSON.stringify({ ...DEFAULT_SETTINGS, hub: { ...DEFAULT_SETTINGS.hub, url: "https://hub.example", ...hub } })
  );
}

describe("Hub sign-in and Remember login", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockPlatformCredentials.getHubToken.mockResolvedValue(null);
    mockPlatformCredentials.setHubToken.mockResolvedValue(undefined);
    mockPlatformCapabilities.secureStorage = false;
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, loaded: false, hubTokenInSettings: false });
  });

  describe("with Remember login off", () => {
    it("keeps the token for this session only", async () => {
      await useSettingsStore.getState().updateHubSessionToken("t1");

      expect(useSettingsStore.getState().hub.sessionToken).toBe("t1");
      expect(savedHub().sessionToken).toBeNull();
    });

    it("clears any token in the keychain", async () => {
      mockPlatformCapabilities.secureStorage = true;
      await useSettingsStore.getState().updateHubSessionToken("t1");

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith(null);
      expect(savedHub().sessionToken).toBeNull();
    });

    it("drops a token an older Studio saved, and does not sign in with it", async () => {
      storeSaved({ rememberLogin: false, sessionToken: "old" });

      await useSettingsStore.getState().loadSettings();

      expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
      expect(savedHub().sessionToken).toBeNull();
    });
  });

  describe("with Remember login on", () => {
    beforeEach(() => {
      useSettingsStore.setState({ hub: { ...DEFAULT_SETTINGS.hub, rememberLogin: true } });
    });

    it("keeps the token in the keychain, not the settings file", async () => {
      mockPlatformCapabilities.secureStorage = true;
      await useSettingsStore.getState().updateHubSessionToken("t1");

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith("t1");
      expect(savedHub().sessionToken).toBeNull();
      expect(useSettingsStore.getState().hub.sessionToken).toBe("t1");
    });

    it("saves the token with the settings where there is no keychain", async () => {
      await useSettingsStore.getState().updateHubSessionToken("t1");

      expect(mockPlatformCredentials.setHubToken).not.toHaveBeenCalled();
      expect(savedHub().sessionToken).toBe("t1");
    });

    it("falls back to the settings file when the keychain refuses the token", async () => {
      mockPlatformCapabilities.secureStorage = true;
      mockPlatformCredentials.setHubToken.mockRejectedValueOnce(new Error("locked"));

      await useSettingsStore.getState().updateHubSessionToken("t1");

      expect(savedHub().sessionToken).toBe("t1");
    });

    it("signing out forgets the remembered token", async () => {
      mockPlatformCapabilities.secureStorage = true;
      await useSettingsStore.getState().updateHubSessionToken("t1");
      await useSettingsStore.getState().updateHubSessionToken(null);

      expect(mockPlatformCredentials.setHubToken).toHaveBeenLastCalledWith(null);
      expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
    });

    it("turning it off forgets the saved token but stays signed in", async () => {
      await useSettingsStore.getState().updateHubSessionToken("t1");
      expect(savedHub().sessionToken).toBe("t1");

      await useSettingsStore.getState().updateHubRememberLogin(false);

      expect(savedHub()).toMatchObject({ rememberLogin: false, sessionToken: null });
      expect(useSettingsStore.getState().hub.sessionToken).toBe("t1");
    });

    it("turning it on remembers the current sign-in", async () => {
      useSettingsStore.setState({ hub: { ...DEFAULT_SETTINGS.hub, rememberLogin: false, sessionToken: "t1" } });
      mockPlatformCapabilities.secureStorage = true;

      await useSettingsStore.getState().updateHubRememberLogin(true);

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith("t1");
    });

    it("other settings changes keep the token where it is", async () => {
      await useSettingsStore.getState().updateHubSessionToken("t1");
      await useSettingsStore.getState().updateAuthor("Ada");
      expect(savedHub().sessionToken).toBe("t1");
    });
  });

  describe("after a restart", () => {
    it("reads a remembered token back from the keychain", async () => {
      mockPlatformCapabilities.secureStorage = true;
      mockPlatformCredentials.getHubToken.mockResolvedValue("kept");
      storeSaved({ rememberLogin: true, sessionToken: null });

      await useSettingsStore.getState().loadSettings();
      await whenHubTokenRestored();

      expect(useSettingsStore.getState().hub.sessionToken).toBe("kept");
    });

    it("moves a token saved in the settings file into the keychain", async () => {
      mockPlatformCapabilities.secureStorage = true;
      storeSaved({ rememberLogin: true, sessionToken: "plain" });

      await useSettingsStore.getState().loadSettings();
      expect(useSettingsStore.getState().hub.sessionToken).toBe("plain");
      await whenHubTokenRestored();

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith("plain");
      expect(savedHub().sessionToken).toBeNull();
      expect(useSettingsStore.getState().hub.sessionToken).toBe("plain");
    });

    it("uses the token from the settings file where there is no keychain", async () => {
      storeSaved({ rememberLogin: true, sessionToken: "plain" });

      await useSettingsStore.getState().loadSettings();
      await whenHubTokenRestored();

      expect(useSettingsStore.getState().hub.sessionToken).toBe("plain");
      expect(mockPlatformCredentials.getHubToken).not.toHaveBeenCalled();
      expect(mockPlatformSettings.setSettings).not.toHaveBeenCalled();
    });
  });
});
