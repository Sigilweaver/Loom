import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ThemeProvider } from "@contexts/ThemeContext";
import { useUIStore } from "@state/uiStore";
import DataTable from "../DataTable";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, i) => ({ index: i, start: i * 33, size: 33, key: i })),
    getTotalSize: () => count * 33,
  }),
}));

const renderTable = () =>
  render(
    <ThemeProvider>
      <DataTable />
    </ThemeProvider>
  );

describe("DataTable search and profiler", () => {
  beforeEach(() => {
    useUIStore.setState({
      previewState: {
        toolId: "t1",
        socketId: "output",
        socketDirection: "output",
        data: [
          { city: "Oslo", n: 1 },
          { city: "Lima", n: 3 },
          { city: "Oslo", n: null },
        ],
        schema: [
          { name: "city", dtype: "String", nullable: false },
          { name: "n", dtype: "Int64", nullable: true },
        ],
        loading: false,
        error: null,
      },
    });
  });

  it("filters rows with the search box", () => {
    renderTable();
    fireEvent.change(screen.getByLabelText("Search rows"), { target: { value: "lima" } });
    expect(screen.getByText(/of 3 rows/)).toBeInTheDocument();
    expect(screen.queryAllByText("Oslo")).toHaveLength(0);
  });

  it("opens the column profile from the header", () => {
    renderTable();
    fireEvent.click(screen.getByLabelText("Profile column n"));
    const dialog = screen.getByRole("dialog", { name: "Profile of n" });
    expect(dialog).toHaveTextContent("1 (33.3%)");
    expect(dialog).toHaveTextContent("Median");
  });
});
