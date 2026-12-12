import { describe, expect, it } from "vitest";
import { composite, contrastRatio, ensureContrast, mix, parseColor, readableOn, withAlpha } from "./contrast";

describe("contrast helpers", () => {
  it("parses hex and rgb forms", () => {
    expect(parseColor("#fff")).toEqual([255, 255, 255, 1]);
    expect(parseColor("#7c3aed")).toEqual([124, 58, 237, 1]);
    expect(parseColor("rgba(139, 92, 246, 0.18)")).toEqual([139, 92, 246, 0.18]);
    expect(() => parseColor("violet")).toThrow();
  });

  it("matches the WCAG reference ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  it("composites translucent colors before measuring", () => {
    expect(composite("rgba(0, 0, 0, 0.5)", "#ffffff")).toBe("#808080");
    expect(contrastRatio("#000000", withAlpha("#000000", 0), "#ffffff")).toBeCloseTo(21, 5);
  });

  it("mixes and picks readable text", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(readableOn("#ffff00")).not.toBe("#ffffff");
    expect(readableOn("#000080")).toBe("#ffffff");
  });

  it("nudges a color only as far as needed", () => {
    expect(ensureContrast("#000000", ["#ffffff"], 4.5)).toBe("#000000");
    const fixed = ensureContrast("#a78bfa", ["#ffffff"], 4.5);
    expect(contrastRatio(fixed, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    const onMidTone = ensureContrast("#aaaaaa", ["#999999"], 4.5);
    expect(contrastRatio(onMidTone, "#999999")).toBeGreaterThanOrEqual(4.5);
  });
});
