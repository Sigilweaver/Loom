import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useClientPage } from "./useClientPage";

const items = Array.from({ length: 25 }, (_, i) => i);

describe("useClientPage", () => {
  it("returns one page of items", () => {
    const { result } = renderHook(() => useClientPage(items, 10, ""));
    expect(result.current.pageItems).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    act(() => result.current.setPage(2));
    expect(result.current.pageItems).toEqual([20, 21, 22, 23, 24]);
  });

  it("goes back to the first page when the search changes", () => {
    const { result, rerender } = renderHook(
      ({ key }) => useClientPage(items, 10, key),
      {
        initialProps: { key: "a" },
      },
    );
    act(() => result.current.setPage(2));
    rerender({ key: "ab" });
    expect(result.current.page).toBe(0);
  });

  it("stays in range when items are removed", () => {
    const { result, rerender } = renderHook(
      ({ list }) => useClientPage(list, 10, ""),
      {
        initialProps: { list: items },
      },
    );
    act(() => result.current.setPage(2));
    rerender({ list: items.slice(0, 15) });
    expect(result.current.page).toBe(1);
    expect(result.current.pageItems).toEqual([10, 11, 12, 13, 14]);
  });
});
