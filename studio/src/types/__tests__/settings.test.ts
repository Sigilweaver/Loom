import { describe, expect, it } from "vitest";
import { mergeWithDefaults, DEFAULT_SETTINGS, initialExecutionMode } from "../settings";

describe("mergeWithDefaults", () => {
  it("returns DEFAULT_SETTINGS when stored object is empty", () => {
    const result = mergeWithDefaults({});
    expect(result).toEqual(DEFAULT_SETTINGS);
  });

  it("preserves top-level scalar overrides", () => {
    const result = mergeWithDefaults({ author: "Alice" });
    expect(result.author).toBe("Alice");
    expect(result.executionMode).toBe(DEFAULT_SETTINGS.executionMode);
  });

  it("deep-merges nested objects instead of replacing them", () => {
    // Simulate stored settings from before showBlockingIndicators existed
    const oldUi = {
      snapToGrid: false,
      minimapVisible: false,
      minimapPosition: "top-left",
      edgeStyle: "straight",
      // showBlockingIndicators is missing - should default to true
    };

    const result = mergeWithDefaults({ ui: oldUi });

    // Stored values preserved
    expect(result.ui.snapToGrid).toBe(false);
    expect(result.ui.minimapVisible).toBe(false);
    expect(result.ui.minimapPosition).toBe("top-left");
    expect(result.ui.edgeStyle).toBe("straight");

    // New field gets its default
    expect(result.ui.showBlockingIndicators).toBe(true);
  });

  it("deep-merges multiple nested objects independently", () => {
    const result = mergeWithDefaults({
      backend: { url: "http://custom:9999" },
      comments: { visible: false },
    });

    // Stored overrides applied
    expect(result.backend.url).toBe("http://custom:9999");
    expect(result.comments.visible).toBe(false);

    // Other fields in those objects get defaults
    expect(result.backend.autoStart).toBe(true);
    expect(result.backend.previewRows).toBe(100);
    expect(result.comments.alignment).toBe("center");
    expect(result.comments.maxWidth).toBe(150);
  });

  it("does not merge arrays or null values as objects", () => {
    const result = mergeWithDefaults({
      hub: { sessionToken: null, url: "https://hub.example.com" },
    });
    expect(result.hub.sessionToken).toBeNull();
    expect(result.hub.url).toBe("https://hub.example.com");
    expect(result.hub.rememberLogin).toBe(false);
  });

  it("handles a complete stored settings object without data loss", () => {
    const stored = { ...DEFAULT_SETTINGS, author: "Bob" };
    const result = mergeWithDefaults(stored as Record<string, unknown>);
    expect(result.author).toBe("Bob");
    expect(result.ui).toEqual(DEFAULT_SETTINGS.ui);
  });

  it("turns settings summaries on for settings saved before they existed", () => {
    const stored = { ui: { snapToGrid: false, minimapVisible: true, minimapPosition: "top-left", edgeStyle: "step", showBlockingIndicators: false } };
    const merged = mergeWithDefaults(stored);
    expect(merged.ui.showToolSummaries).toBe(true);
    expect(merged.ui.snapToGrid).toBe(false);
    expect(mergeWithDefaults({ ui: { showToolSummaries: false } }).ui.showToolSummaries).toBe(false);
  });

  it("starts with summaries off when comments were hidden before summaries existed", () => {
    const merged = mergeWithDefaults({ comments: { visible: false } });
    expect(merged.ui.showToolSummaries).toBe(false);
    expect(merged.ui.showBlockingIndicators).toBe(true);
    expect(merged.comments.visible).toBe(false);

    // Also with an older ui object that has no summary setting yet.
    expect(
      mergeWithDefaults({ ui: { snapToGrid: true }, comments: { visible: false } }).ui.showToolSummaries
    ).toBe(false);

    // A saved summary setting always wins.
    expect(
      mergeWithDefaults({ ui: { showToolSummaries: true }, comments: { visible: false } }).ui.showToolSummaries
    ).toBe(true);

    // Comments shown: summaries start on.
    expect(mergeWithDefaults({ comments: { visible: true } }).ui.showToolSummaries).toBe(true);
    // DEFAULT_SETTINGS itself is untouched.
    expect(DEFAULT_SETTINGS.ui.showToolSummaries).toBe(true);
  });
});

describe("initialExecutionMode", () => {
  it("starts a shell without a bundled Server in External mode", () => {
    expect(initialExecutionMode("bundled", false)).toBe("external");
  });

  it("keeps Bundled where the shell has a bundled Server", () => {
    expect(initialExecutionMode("bundled", true)).toBe("bundled");
  });

  it("never overrides a chosen External or Hub mode", () => {
    for (const hasBundledServer of [true, false]) {
      expect(initialExecutionMode("external", hasBundledServer)).toBe("external");
      expect(initialExecutionMode("hub", hasBundledServer)).toBe("hub");
    }
  });
});
