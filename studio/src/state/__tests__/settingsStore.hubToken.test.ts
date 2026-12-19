import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesReady } from "@platform";
import { useSettingsStore, resetHubTokenStorageState, whenHubTokenRestored } from "../settingsStore";
import { clearHubClient, hasHubClient, initHubClient } from "../../api/hub";
import { useUIStore } from "../uiStore";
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
    resetHubTokenStorageState();
    clearHubClient();
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, loaded: false, hubTokenInSettings: false });
    useUIStore.setState({ notification: { message: "", type: "info", isVisible: false, duration: 4000 } });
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

    it("leaves the keychain alone once it is known to hold nothing", async () => {
      mockPlatformCapabilities.secureStorage = true;
      await useSettingsStore.getState().updateHubSessionToken("t1");
      await useSettingsStore.getState().updateHubSessionToken("t2");
      await useSettingsStore.getState().updateHubSessionToken(null);

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledTimes(1);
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
      useSettingsStore.setState({ hub: { ...DEFAULT_SETTINGS.hub, url: "https://hub.example/", rememberLogin: true } });
    });

    it("keeps the token in the keychain, not the settings file", async () => {
      mockPlatformCapabilities.secureStorage = true;
      await useSettingsStore.getState().updateHubSessionToken("t1");

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith({ hubUrl: "https://hub.example", token: "t1" });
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
      expect(useUIStore.getState().notification.message).toContain("keychain could not store your Hub sign-in");
    });

    it("says only once that the keychain refused the sign-in", async () => {
      mockPlatformCapabilities.secureStorage = true;
      mockPlatformCredentials.setHubToken.mockRejectedValue(new Error("locked"));
      const notify = vi.spyOn(useUIStore.getState(), "showNotification");

      await useSettingsStore.getState().updateHubSessionToken("t1");
      await useSettingsStore.getState().updateHubSessionToken("t2");

      expect(notify).toHaveBeenCalledTimes(1);
      notify.mockRestore();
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
      useSettingsStore.setState({
        hub: { ...DEFAULT_SETTINGS.hub, url: "https://hub.example", rememberLogin: false, sessionToken: "t1" },
      });
      mockPlatformCapabilities.secureStorage = true;

      await useSettingsStore.getState().updateHubRememberLogin(true);

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith({ hubUrl: "https://hub.example", token: "t1" });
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
      mockPlatformCredentials.getHubToken.mockResolvedValue({ hubUrl: "https://hub.example", token: "kept" });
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

      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith({ hubUrl: "https://hub.example", token: "plain" });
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
  describe("a remembered sign-in after a restart", () => {
    beforeEach(() => {
      mockPlatformCapabilities.secureStorage = true;
    });

    /** Hold back the keychain probe until the test answers it. */
    function slowKeychain(): () => void {
      let answer: () => void = () => {};
      vi.mocked(capabilitiesReady).mockReturnValueOnce(new Promise<void>((resolve) => (answer = resolve)));
      return () => answer();
    }

    it("is not used for another Hub", async () => {
      mockPlatformCredentials.getHubToken.mockResolvedValue({ hubUrl: "https://other.example", token: "kept" });
      storeSaved({ rememberLogin: true, sessionToken: null });

      await useSettingsStore.getState().loadSettings();
      await whenHubTokenRestored();

      expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
    });

    it("does not replace a sign-in made while it was read back", async () => {
      mockPlatformCredentials.getHubToken.mockResolvedValue({ hubUrl: "https://hub.example", token: "kept" });
      storeSaved({ rememberLogin: true, sessionToken: null });
      const answer = slowKeychain();

      await useSettingsStore.getState().loadSettings();
      const signingIn = useSettingsStore.getState().updateHubSessionToken("fresh");
      answer();
      await Promise.all([signingIn, whenHubTokenRestored()]);

      expect(useSettingsStore.getState().hub.sessionToken).toBe("fresh");
    });

    it("does not come back after a sign-out made while it was read back", async () => {
      mockPlatformCredentials.getHubToken.mockResolvedValue({ hubUrl: "https://hub.example", token: "kept" });
      storeSaved({ rememberLogin: true, sessionToken: null });
      const answer = slowKeychain();

      await useSettingsStore.getState().loadSettings();
      const signingOut = useSettingsStore.getState().updateHubSessionToken(null);
      answer();
      await Promise.all([signingOut, whenHubTokenRestored()]);

      expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
    });

    it("is not moved into the keychain after a sign-out made meanwhile", async () => {
      storeSaved({ rememberLogin: true, sessionToken: "plain" });
      const answer = slowKeychain();

      await useSettingsStore.getState().loadSettings();
      const signingOut = useSettingsStore.getState().updateHubSessionToken(null);
      answer();
      await Promise.all([signingOut, whenHubTokenRestored()]);

      expect(mockPlatformCredentials.setHubToken).not.toHaveBeenCalledWith(expect.objectContaining({ token: "plain" }));
      expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
      expect(savedHub().sessionToken).toBeNull();
    });
  });

  describe("changing the Hub URL", () => {
    beforeEach(() => {
      useSettingsStore.setState({
        hub: { url: "https://hub.example", rememberLogin: true, sessionToken: "t1" },
      });
      initHubClient({ url: "https://hub.example", sessionToken: "t1" });
    });

    it("signs out and forgets the remembered sign-in", async () => {
      mockPlatformCapabilities.secureStorage = true;

      await useSettingsStore.getState().updateHubUrl("https://other.example");

      expect(useSettingsStore.getState().hub).toMatchObject({ url: "https://other.example", sessionToken: null });
      expect(hasHubClient()).toBe(false);
      expect(mockPlatformCredentials.setHubToken).toHaveBeenCalledWith(null);
    });

    it("drops a token saved with the settings", async () => {
      useSettingsStore.setState({ hubTokenInSettings: true });

      await useSettingsStore.getState().updateHubUrl("https://other.example");

      expect(savedHub().sessionToken).toBeNull();
    });

    it("keeps the sign-in when only the spelling changes", async () => {
      await useSettingsStore.getState().updateHubUrl("https://hub.example/");

      expect(useSettingsStore.getState().hub.sessionToken).toBe("t1");
      expect(hasHubClient()).toBe(true);
    });
  });
});
