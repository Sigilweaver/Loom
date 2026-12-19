import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "../settingsStore";
import { DEFAULT_SETTINGS } from "../../types/settings";
import {
  mockPlatform,
  mockPlatformCapabilities,
  mockPlatformSettings,
} from "../../test-setup";

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] || null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(window, "localStorage", { value: localStorageMock });

describe("SettingsStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();

    // Default to browser mode for most tests
    mockPlatform.name = 'web';
    mockPlatformCapabilities.secureStorage = false;
    mockPlatformCapabilities.nativeDialogs = false;

    // Reset the store state before each test
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      loaded: false,
    });
  });

  describe("Initial State", () => {
    it("has correct default state", () => {
      const state = useSettingsStore.getState();

      expect(state.author).toBe(DEFAULT_SETTINGS.author);
      expect(state.backend).toEqual(DEFAULT_SETTINGS.backend);
      expect(state.theme).toEqual(DEFAULT_SETTINGS.theme);
      expect(state.ui).toEqual(DEFAULT_SETTINGS.ui);
      expect(state.loaded).toBe(false);
    });

    it("default settings have expected structure", () => {
      expect(DEFAULT_SETTINGS.author).toBe("User");
      expect(DEFAULT_SETTINGS.backend.url).toBe("http://localhost:25811");
      expect(DEFAULT_SETTINGS.backend.autoStart).toBe(true);
      expect(DEFAULT_SETTINGS.theme.id).toBe("sigilweaver-signature");
      expect(DEFAULT_SETTINGS.ui.snapToGrid).toBe(true);
      expect(DEFAULT_SETTINGS.ui.minimapVisible).toBe(true);
      expect(DEFAULT_SETTINGS.ui.minimapPosition).toBe("bottom-right");
    });
  });

  describe("loadSettings (browser mode)", () => {
    it("loads default settings when localStorage is empty", async () => {
      await useSettingsStore.getState().loadSettings();

      const state = useSettingsStore.getState();
      expect(state.loaded).toBe(true);
      expect(state.author).toBe(DEFAULT_SETTINGS.author);
      expect(state.backend).toEqual(DEFAULT_SETTINGS.backend);
    });

    it("loads settings from localStorage when available", async () => {
      const storedSettings = {
        ...DEFAULT_SETTINGS,
        author: "John Doe",
        theme: { id: "dark" },
      };
      localStorageMock.setItem(
        "application-settings",
        JSON.stringify(storedSettings)
      );

      await useSettingsStore.getState().loadSettings();

      const state = useSettingsStore.getState();
      expect(state.loaded).toBe(true);
      expect(state.author).toBe("John Doe");
      expect(state.theme.id).toBe("dark");
    });

    it("handles corrupted localStorage gracefully", async () => {
      localStorageMock.setItem("application-settings", "not valid json{{{");

      // Should not throw
      await useSettingsStore.getState().loadSettings();

      const state = useSettingsStore.getState();
      expect(state.loaded).toBe(true);
      // Should fall back to defaults
      expect(state.author).toBe(DEFAULT_SETTINGS.author);
    });

    it("merges partial settings with defaults", async () => {
      // Only store some settings
      localStorageMock.setItem(
        "application-settings",
        JSON.stringify({ author: "Partial User" })
      );

      await useSettingsStore.getState().loadSettings();

      const state = useSettingsStore.getState();
      expect(state.author).toBe("Partial User");
      // Other settings should be defaults
      expect(state.backend).toEqual(DEFAULT_SETTINGS.backend);
      expect(state.ui).toEqual(DEFAULT_SETTINGS.ui);
    });
  });

  describe("updateAuthor", () => {
    it("updates author and persists to localStorage", async () => {
      await useSettingsStore.getState().updateAuthor("Jane Smith");

      const state = useSettingsStore.getState();
      expect(state.author).toBe("Jane Smith");

      // Check localStorage was called
      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        "application-settings",
        expect.stringContaining("Jane Smith")
      );
    });

    it("preserves other settings when updating author", async () => {
      // First set some non-default values
      useSettingsStore.setState({
        theme: { id: "dark" },
        backend: { url: "http://custom:9000", autoStart: false, previewRows: 200 },
      });

      await useSettingsStore.getState().updateAuthor("New Author");

      const state = useSettingsStore.getState();
      expect(state.author).toBe("New Author");
      expect(state.theme.id).toBe("dark");
      expect(state.backend.url).toBe("http://custom:9000");
    });
  });

  describe("updateBackendUrl", () => {
    it("updates backend URL and persists", async () => {
      await useSettingsStore.getState().updateBackendUrl("http://api.example.com:8080");

      const state = useSettingsStore.getState();
      expect(state.backend.url).toBe("http://api.example.com:8080");
      // autoStart should remain unchanged
      expect(state.backend.autoStart).toBe(DEFAULT_SETTINGS.backend.autoStart);
    });

    it("handles empty URL", async () => {
      await useSettingsStore.getState().updateBackendUrl("");

      const state = useSettingsStore.getState();
      expect(state.backend.url).toBe("");
    });
  });

  describe("updateBackendAutoStart", () => {
    it("updates autoStart setting", async () => {
      expect(useSettingsStore.getState().backend.autoStart).toBe(true);

      await useSettingsStore.getState().updateBackendAutoStart(false);

      expect(useSettingsStore.getState().backend.autoStart).toBe(false);
    });

    it("preserves URL when updating autoStart", async () => {
      await useSettingsStore.getState().updateBackendUrl("http://custom:8000");
      await useSettingsStore.getState().updateBackendAutoStart(false);

      const state = useSettingsStore.getState();
      expect(state.backend.url).toBe("http://custom:8000");
      expect(state.backend.autoStart).toBe(false);
    });
  });

  describe("updateBackendPreviewRows", () => {
    it("updates previewRows setting", async () => {
      expect(useSettingsStore.getState().backend.previewRows).toBe(100);

      await useSettingsStore.getState().updateBackendPreviewRows(500);

      expect(useSettingsStore.getState().backend.previewRows).toBe(500);
    });

    it("preserves other backend settings when updating previewRows", async () => {
      await useSettingsStore.getState().updateBackendUrl("http://custom:8000");
      await useSettingsStore.getState().updateBackendAutoStart(false);
      await useSettingsStore.getState().updateBackendPreviewRows(200);

      const state = useSettingsStore.getState();
      expect(state.backend.url).toBe("http://custom:8000");
      expect(state.backend.autoStart).toBe(false);
      expect(state.backend.previewRows).toBe(200);
    });
  });

  describe("updateTheme", () => {
    it("updates theme ID", async () => {
      await useSettingsStore.getState().updateTheme("dark");

      expect(useSettingsStore.getState().theme.id).toBe("dark");
    });

    it("persists theme to storage", async () => {
      await useSettingsStore.getState().updateTheme("light");

      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        "application-settings",
        expect.stringContaining('"id":"light"')
      );
    });
  });

  describe("updateSnapToGrid", () => {
    it("updates snapToGrid setting", async () => {
      expect(useSettingsStore.getState().ui.snapToGrid).toBe(true);

      await useSettingsStore.getState().updateSnapToGrid(false);

      expect(useSettingsStore.getState().ui.snapToGrid).toBe(false);
    });

    it("preserves other UI settings when updating snapToGrid", async () => {
      await useSettingsStore.getState().updateMinimapPosition("top-left");
      await useSettingsStore.getState().updateSnapToGrid(false);

      const state = useSettingsStore.getState();
      expect(state.ui.snapToGrid).toBe(false);
      expect(state.ui.minimapPosition).toBe("top-left");
    });
  });

  describe("updateMinimapVisible", () => {
    it("updates minimapVisible setting", async () => {
      expect(useSettingsStore.getState().ui.minimapVisible).toBe(true);

      await useSettingsStore.getState().updateMinimapVisible(false);

      expect(useSettingsStore.getState().ui.minimapVisible).toBe(false);
    });
  });

  describe("updateShowToolSummaries", () => {
    it("is on by default, and turns off and on again, saving each time", async () => {
      expect(useSettingsStore.getState().ui.showToolSummaries).toBe(true);

      await useSettingsStore.getState().updateShowToolSummaries(false);
      expect(useSettingsStore.getState().ui.showToolSummaries).toBe(false);
      const calls = mockPlatformSettings.setSettings.mock.calls;
      const saved = calls[calls.length - 1]?.[0] as typeof DEFAULT_SETTINGS;
      expect(saved.ui.showToolSummaries).toBe(false);
      // Other canvas settings are kept.
      expect(saved.ui.minimapVisible).toBe(DEFAULT_SETTINGS.ui.minimapVisible);

      await useSettingsStore.getState().updateShowToolSummaries(true);
      expect(useSettingsStore.getState().ui.showToolSummaries).toBe(true);
    });
  });

  describe("updateMinimapPosition", () => {
    it("updates minimap position", async () => {
      await useSettingsStore.getState().updateMinimapPosition("top-left");

      expect(useSettingsStore.getState().ui.minimapPosition).toBe("top-left");
    });

    it("accepts all valid positions", async () => {
      const positions: Array<"top-left" | "top-right" | "bottom-left" | "bottom-right"> = [
        "top-left",
        "top-right",
        "bottom-left",
        "bottom-right",
      ];

      for (const position of positions) {
        await useSettingsStore.getState().updateMinimapPosition(position);
        expect(useSettingsStore.getState().ui.minimapPosition).toBe(position);
      }
    });
  });

  describe("resetToDefaults", () => {
    it("resets all settings to defaults", async () => {
      // First change various settings
      await useSettingsStore.getState().updateAuthor("Custom Author");
      await useSettingsStore.getState().updateTheme("dark");
      await useSettingsStore.getState().updateBackendUrl("http://custom:9000");
      await useSettingsStore.getState().updateSnapToGrid(false);

      await useSettingsStore.getState().resetToDefaults();

      const state = useSettingsStore.getState();
      expect(state.author).toBe(DEFAULT_SETTINGS.author);
      expect(state.theme).toEqual(DEFAULT_SETTINGS.theme);
      expect(state.backend).toEqual(DEFAULT_SETTINGS.backend);
      expect(state.ui).toEqual(DEFAULT_SETTINGS.ui);
    });

    it("sets loaded to true after reset", async () => {
      useSettingsStore.setState({ loaded: false });

      await useSettingsStore.getState().resetToDefaults();

      expect(useSettingsStore.getState().loaded).toBe(true);
    });

    it("persists defaults to storage", async () => {
      await useSettingsStore.getState().resetToDefaults();

      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        "application-settings",
        JSON.stringify(DEFAULT_SETTINGS)
      );
    });
  });

  describe("Persistence", () => {
    it("saves complete settings object to localStorage", async () => {
      await useSettingsStore.getState().updateAuthor("Test User");

      const lastCall = localStorageMock.setItem.mock.calls[
        localStorageMock.setItem.mock.calls.length - 1
      ];
      expect(lastCall).toBeDefined();
      const savedData = JSON.parse(lastCall![1]);

      // Verify all required fields are present
      expect(savedData).toHaveProperty("author");
      expect(savedData).toHaveProperty("backend");
      expect(savedData).toHaveProperty("theme");
      expect(savedData).toHaveProperty("ui");

      // Verify nested structure
      expect(savedData.backend).toHaveProperty("url");
      expect(savedData.backend).toHaveProperty("autoStart");
      expect(savedData.ui).toHaveProperty("snapToGrid");
      expect(savedData.ui).toHaveProperty("minimapVisible");
      expect(savedData.ui).toHaveProperty("minimapPosition");
    });
  });

  describe("Desktop Mode", () => {
    beforeEach(() => {
      // Switch to desktop mode for these tests
      mockPlatform.name = 'tauri';
      mockPlatformCapabilities.secureStorage = true;
      mockPlatformCapabilities.nativeDialogs = true;
    });

    it("uses platform settings when in desktop mode for loading", async () => {
      // Override the default localStorage-based mock with a direct value mock
      mockPlatformSettings.getSettings.mockResolvedValueOnce({
        ...DEFAULT_SETTINGS,
        author: "Desktop User",
      });

      await useSettingsStore.getState().loadSettings();

      expect(mockPlatformSettings.getSettings).toHaveBeenCalled();
      expect(useSettingsStore.getState().author).toBe("Desktop User");
    });

    it("uses platform settings when in desktop mode for saving", async () => {
      // Use a direct mock that doesn't go through localStorage
      const setSettingsMock = vi.fn().mockResolvedValue(undefined);
      mockPlatformSettings.setSettings.mockImplementationOnce(setSettingsMock);

      await useSettingsStore.getState().updateAuthor("Desktop Author");

      expect(mockPlatformSettings.setSettings).toHaveBeenCalled();
    });
  });
});

describe("SettingsStore custom themes", () => {
  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState({ ...DEFAULT_SETTINGS, loaded: true });
  });

  const def = (id: string, name = id) => ({
    id,
    name,
    baseThemeId: "nord",
    overrides: { accent: "#ff0000" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  it("starts with no custom themes", () => {
    expect(useSettingsStore.getState().customThemes).toEqual([]);
  });

  it("adds, replaces and persists a custom theme", async () => {
    await useSettingsStore.getState().saveCustomTheme(def("custom-a", "First"));
    await useSettingsStore.getState().saveCustomTheme(def("custom-a", "Renamed"));
    const themes = useSettingsStore.getState().customThemes;
    expect(themes).toHaveLength(1);
    expect(themes[0]!.name).toBe("Renamed");
    const stored = JSON.parse(localStorage.getItem("application-settings") ?? "{}");
    expect(stored.customThemes[0].name).toBe("Renamed");
  });

  it("switches to the base theme when the active custom theme is deleted", async () => {
    await useSettingsStore.getState().saveCustomTheme(def("custom-a"));
    await useSettingsStore.getState().updateTheme("custom-a");
    await useSettingsStore.getState().deleteCustomTheme("custom-a");
    const state = useSettingsStore.getState();
    expect(state.customThemes).toEqual([]);
    expect(state.theme.id).toBe("nord");
  });

  it("keeps the active theme when another custom theme is deleted", async () => {
    await useSettingsStore.getState().addCustomThemes([def("custom-a"), def("custom-b")]);
    await useSettingsStore.getState().updateTheme("custom-b");
    await useSettingsStore.getState().deleteCustomTheme("custom-a");
    const state = useSettingsStore.getState();
    expect(state.customThemes.map((t) => t.id)).toEqual(["custom-b"]);
    expect(state.theme.id).toBe("custom-b");
  });

  it("drops malformed custom themes when loading", async () => {
    localStorage.setItem(
      "application-settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, customThemes: [def("custom-ok"), { id: "bad" }, 3] }),
    );
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().customThemes.map((t) => t.id)).toEqual(["custom-ok"]);
  });
});

describe("SettingsStore starting execution mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      loaded: false,
      bundledServer: null,
      executionModeDefaulted: false,
    });
  });

  function storedSettings(): Record<string, unknown> {
    const calls = localStorageMock.setItem.mock.calls;
    return JSON.parse(calls[calls.length - 1]![1] as string) as Record<string, unknown>;
  }

  it("starts in External mode when the shell has no bundled Server (reported before load)", async () => {
    useSettingsStore.getState().setBundledServer(false);
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().executionMode).toBe("external");
    expect(useSettingsStore.getState().executionModeDefaulted).toBe(true);
  });

  it("starts in External mode when the shell reports after load", async () => {
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().executionMode).toBe("bundled");
    useSettingsStore.getState().setBundledServer(false);
    expect(useSettingsStore.getState().executionMode).toBe("external");
  });

  it("keeps Bundled in a shell with a bundled Server", async () => {
    useSettingsStore.getState().setBundledServer(true);
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().executionMode).toBe("bundled");
    expect(useSettingsStore.getState().executionModeDefaulted).toBe(false);
  });

  it("keeps a saved Hub or External choice", async () => {
    localStorageMock.setItem(
      "application-settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, executionMode: "hub" })
    );
    useSettingsStore.getState().setBundledServer(false);
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().executionMode).toBe("hub");
    expect(useSettingsStore.getState().executionModeDefaulted).toBe(false);
  });

  it("saves the default mode, not the stand-in, until the user chooses", async () => {
    useSettingsStore.getState().setBundledServer(false);
    await useSettingsStore.getState().loadSettings();
    await useSettingsStore.getState().updateAuthor("Ada");
    expect(storedSettings().executionMode).toBe("bundled");

    await useSettingsStore.getState().updateExecutionMode("external");
    expect(useSettingsStore.getState().executionModeDefaulted).toBe(false);
    expect(storedSettings().executionMode).toBe("external");
  });

  it("applies the starting mode again after a reset", async () => {
    useSettingsStore.getState().setBundledServer(false);
    await useSettingsStore.getState().loadSettings();
    await useSettingsStore.getState().updateExecutionMode("hub");
    await useSettingsStore.getState().resetToDefaults();
    expect(useSettingsStore.getState().executionMode).toBe("external");
    expect(storedSettings().executionMode).toBe("bundled");
  });

  it("ignores a repeat report of the same answer", async () => {
    await useSettingsStore.getState().loadSettings();
    useSettingsStore.getState().setBundledServer(false);
    const listener = vi.fn();
    const unsubscribe = useSettingsStore.subscribe(listener);
    useSettingsStore.getState().setBundledServer(false);
    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
  });

  it("counts typing a Server URL as choosing External", async () => {
    useSettingsStore.getState().setBundledServer(false);
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState().executionModeDefaulted).toBe(true);

    await useSettingsStore.getState().updateBackendUrl("http://team-server:25811");
    expect(useSettingsStore.getState().executionModeDefaulted).toBe(false);
    expect(storedSettings().executionMode).toBe("external");
  });
});
