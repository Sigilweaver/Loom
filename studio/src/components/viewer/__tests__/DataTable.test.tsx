import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ThemeProvider } from "@contexts/ThemeContext";
import { useUIStore } from "@state/uiStore";
import DataTable from "../DataTable";

// jsdom's ResizeObserver mock never reports a real size, so the virtualizer
// would otherwise measure a zero-height viewport and render no rows. Mock it
// to report every row as visible so these tests exercise real DOM output.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, i) => ({
        index: i,
        start: i * 33,
        size: 33,
        key: i,
      })),
    getTotalSize: () => count * 33,
  }),
}));

describe("DataTable", () => {
  beforeEach(() => {
    // Clear preview state before each test
    useUIStore.setState({ previewState: null });
  });

  it("renders empty state when no data is provided", () => {
    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    expect(
      screen.getByText(/Click a socket on the canvas/i)
    ).toBeInTheDocument();
  });

  it("renders loading state", () => {
    useUIStore.setState({
      previewState: {
        toolId: "tool1",
        socketId: 'output',
        socketDirection: "output",
        data: [],
        schema: [],
        loading: true,
        error: null,
      },
    });

    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    expect(screen.getByText(/Loading preview/i)).toBeInTheDocument();
  });

  it("renders error state", () => {
    useUIStore.setState({
      previewState: {
        toolId: "tool1",
        socketId: 'output',
        socketDirection: "output",
        data: [],
        schema: [],
        loading: false,
        error: "Connection failed",
      },
    });

    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    expect(screen.getByText(/Error: Connection failed/i)).toBeInTheDocument();
  });

  it("renders schema and data correctly", () => {
    useUIStore.setState({
      previewState: {
        toolId: "tool1",
        socketId: 'output',
        socketDirection: "output",
        schema: [
          { name: "id", dtype: "Int64", nullable: false },
          { name: "name", dtype: "Utf8", nullable: true },
        ],
        data: [
          { id: 1, name: "Alice" },
          { id: 2, name: "Bob" },
        ],
        loading: false,
        error: null,
      },
    });

    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    // Check header
    expect(screen.getByText("id")).toBeInTheDocument();
    expect(screen.getByText("name")).toBeInTheDocument();
    expect(screen.getByText("Int64")).toBeInTheDocument();
    expect(screen.getByText("Utf8")).toBeInTheDocument();

    // Check data
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Bob")).toBeInTheDocument();

    // Check header exists with row/column info
    const headers = screen.getAllByText((_content, element) => {
      return element?.textContent === "2 rows × 2 columns";
    });
    expect(headers.length).toBeGreaterThan(0);
  });

  it("shows the columns and 0 rows for an empty result", () => {
    useUIStore.setState({
      previewState: {
        toolId: "tool1",
        socketId: 'output',
        socketDirection: "output",
        schema: [
          { name: "id", dtype: "Int64", nullable: false },
          { name: "name", dtype: "Utf8", nullable: true },
        ],
        data: [],
        loading: false,
        error: null,
      },
    });

    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    expect(screen.getByText("id")).toBeInTheDocument();
    expect(screen.getByText("name")).toBeInTheDocument();
    expect(screen.getByText(/No rows\. The tool ran, and its output is empty\./)).toBeInTheDocument();
    expect(
      screen.getAllByText((_content, element) => element?.textContent === "0 rows × 2 columns").length
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/No data available/)).toBeNull();
  });

  it("says row and column in the singular for one of each", () => {
    useUIStore.setState({
      previewState: {
        toolId: "tool1",
        socketId: 'output',
        socketDirection: "output",
        schema: [{ name: "id", dtype: "Int64", nullable: false }],
        data: [{ id: 1 }],
        loading: false,
        error: null,
      },
    });

    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    expect(
      screen.getAllByText((_content, element) => element?.textContent === "1 row × 1 column").length
    ).toBeGreaterThan(0);
  });

  it("renders null values correctly", () => {
    useUIStore.setState({
      previewState: {
        toolId: "tool1",
        socketId: 'output',
        socketDirection: "output",
        schema: [{ name: "value", dtype: "Int64", nullable: true }],
        data: [{ value: null }, { value: 42 }],
        loading: false,
        error: null,
      },
    });

    render(
      <ThemeProvider>
        <DataTable />
      </ThemeProvider>
    );

    expect(screen.getByText("null")).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
  });
});
