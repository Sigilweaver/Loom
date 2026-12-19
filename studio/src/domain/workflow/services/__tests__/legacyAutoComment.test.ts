import { describe, expect, it } from "vitest";
import type { ToolConfig } from "@domain/workflow/entities/workflow";
import { ownComment } from "../commentGenerator";
import { isLegacyAutoComment, legacyAutoComment } from "../legacyAutoComment";

const sort: ToolConfig = { sortColumns: [{ column: "Region", direction: "asc" }] };
const select: ToolConfig = {
  columnConfigs: [
    { column: "a", selected: true },
    { column: "b", selected: true },
    { column: "c", selected: false },
  ],
};
const sample: ToolConfig = { mode: "FirstN", n: 100 };

describe("legacy auto comments", () => {
  it("reproduces what older versions saved as the comment", () => {
    expect(legacyAutoComment("Sort", sort)).toBe("by Region ASC");
    expect(legacyAutoComment("Select", select)).toBe("3 columns");
    expect(legacyAutoComment("Sample", sample)).toBe("First 100 rows");
    expect(legacyAutoComment("Bin", { column: "s", method: "quantile", count: 4 })).toBe("Bin s into 4 tiles");
  });

  it("recognises a saved comment equal to the old text for the tool's config", () => {
    expect(isLegacyAutoComment("Sort", sort, "by Region ASC")).toBe(true);
    expect(isLegacyAutoComment("Sort", sort, "  by Region ASC ")).toBe(true);
    expect(isLegacyAutoComment("Select", select, "3 columns")).toBe(true);
    expect(isLegacyAutoComment("Sample", sample, "First 100 rows")).toBe(true);
  });

  it("keeps a comment the user wrote, or one for another config or tool type", () => {
    expect(isLegacyAutoComment("Sort", sort, "Newest first")).toBe(false);
    expect(isLegacyAutoComment("Sort", { sortColumns: [{ column: "Amount" }] }, "by Region ASC")).toBe(false);
    expect(isLegacyAutoComment("Unique", sort, "by Region ASC")).toBe(false);
    expect(isLegacyAutoComment("Sort", sort, "")).toBe(false);
    expect(isLegacyAutoComment("Sort", sort, undefined)).toBe(false);
    expect(isLegacyAutoComment("Sort", undefined, "by Region ASC")).toBe(false);
    // The old generator said nothing for an empty Sort, so it saved nothing.
    expect(isLegacyAutoComment("Sort", {}, "")).toBe(false);
  });

  it("does not throw on a config the old generator could not read", () => {
    const odd = { sortColumns: "oops", operations: 5 } as unknown as ToolConfig;
    expect(isLegacyAutoComment("Formula", odd, "x")).toBe(false);
  });
});

describe("ownComment", () => {
  it("treats old generated text as no comment of the user's own", () => {
    expect(ownComment({ type: "Sort", config: sort, comment: "by Region ASC" })).toBeUndefined();
  });

  it("keeps the user's comment, a cleared comment and no comment as they are", () => {
    expect(ownComment({ type: "Sort", config: sort, comment: "Newest first" })).toBe("Newest first");
    expect(ownComment({ type: "Sort", config: sort, comment: "" })).toBe("");
    expect(ownComment({ type: "Sort", config: sort })).toBeUndefined();
  });
});
