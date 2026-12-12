import { describe, expect, it } from "vitest";
import { collectPages, csvField, exportFilename, toCsv } from "./exportData";

describe("exportData", () => {
  it("quotes fields that need it and defuses formulas", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("line\nbreak")).toBe('"line\nbreak"');
    expect(csvField("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvField(null)).toBe("");
    expect(csvField(0)).toBe("0");
  });

  it("writes a header row and one row per item", () => {
    const csv = toCsv([{ a: 1, b: "x" }], [
      { header: "A", value: (r) => r.a },
      { header: "B", value: (r) => r.b },
    ]);
    expect(csv).toBe("A,B\r\n1,x\r\n");
  });

  it("walks pages until the list ends", async () => {
    const all = Array.from({ length: 450 }, (_, i) => i);
    const calls: Array<[number, number]> = [];
    const result = await collectPages(async (offset, limit) => {
      calls.push([offset, limit]);
      return { items: all.slice(offset, offset + limit), total: all.length };
    });
    expect(result.rows).toHaveLength(450);
    expect(result.truncated).toBe(false);
    expect(calls).toEqual([
      [0, 200],
      [200, 200],
      [400, 200],
    ]);
  });

  it("stops at the cap and says so", async () => {
    const result = await collectPages(
      async (offset, limit) => ({ items: Array.from({ length: limit }, (_, i) => offset + i), total: 1000 }),
      { pageSize: 100, cap: 250 }
    );
    expect(result.rows).toHaveLength(250);
    expect(result.truncated).toBe(true);
  });

  it("stamps file names with the local date and time", () => {
    expect(exportFilename("runs", "json", new Date(2026, 2, 4, 9, 5))).toBe("runs-2026-03-04T0905.json");
  });
});
