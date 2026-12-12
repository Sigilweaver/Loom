import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useCanvasAlignment,
  type UseCanvasAlignmentParams,
} from "../useCanvasAlignment";

// Mock the autoLayout utility
vi.mock("@domain/workflow/services/autoLayout", () => ({
  autoLayout: vi.fn(() => ({ positions: [] })),
}));

// Mock workflowStore
vi.mock("@state/workflowStore", () => ({
  useWorkflowStore: {
    getState: vi.fn(() => ({
      tools: [],
      wires: [],
    })),
  },
}));

// Mock settingsStore
vi.mock("@state/settingsStore", () => ({
  useSettingsStore: {
    getState: vi.fn(() => ({
      layout: {
        alignment: 'upstream',
        horizontalSpacing: 280,
        verticalSpacing: 120,
        gridSnap: 0,
      },
    })),
  },
}));

import { autoLayout } from "@domain/workflow/services/autoLayout";
import { useWorkflowStore } from "@state/workflowStore";

describe("useCanvasAlignment", () => {
  let params: UseCanvasAlignmentParams;
  let onToolMove: ReturnType<typeof vi.fn<(...args: any[]) => any>>;
  let onBeginTransaction: ReturnType<typeof vi.fn<(...args: any[]) => any>>;
  let onCommitTransaction: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

  beforeEach(() => {
    onToolMove = vi.fn();
    onBeginTransaction = vi.fn();
    onCommitTransaction = vi.fn();

    params = {
      onToolMove,
      onBeginTransaction,
      onCommitTransaction,
    };

    vi.clearAllMocks();
  });

  it("should call autoLayout with tools, wires, and settings-derived options", () => {
    const mockTools = [{ id: "A" }, { id: "B" }];
    const mockWires = [{ from: { tool: "A", socket: "output" }, to: { tool: "B", socket: "input" } }];
    vi.mocked(useWorkflowStore.getState).mockReturnValue({
      tools: mockTools,
      wires: mockWires,
    } as ReturnType<typeof useWorkflowStore.getState>);

    vi.mocked(autoLayout).mockReturnValue({
      positions: [
        { id: "A", x: 100, y: 100 },
        { id: "B", x: 380, y: 100 },
      ],
    });

    const { result } = renderHook(() => useCanvasAlignment(params));
    result.current.autoLayout();

    expect(autoLayout).toHaveBeenCalledWith(mockTools, mockWires, {
      alignment: 'upstream',
      horizontalSpacing: 280,
      verticalSpacing: 120,
      gridSnap: 0,
    });
    expect(onBeginTransaction).toHaveBeenCalled();
    expect(onToolMove).toHaveBeenCalledWith("A", 100, 100);
    expect(onToolMove).toHaveBeenCalledWith("B", 380, 100);
    expect(onCommitTransaction).toHaveBeenCalled();
  });

  it("should not call handlers if no tools", () => {
    vi.mocked(useWorkflowStore.getState).mockReturnValue({
      tools: [],
      wires: [],
    } as unknown as ReturnType<typeof useWorkflowStore.getState>);

    const { result } = renderHook(() => useCanvasAlignment(params));
    result.current.autoLayout();

    expect(autoLayout).not.toHaveBeenCalled();
    expect(onBeginTransaction).not.toHaveBeenCalled();
    expect(onToolMove).not.toHaveBeenCalled();
    expect(onCommitTransaction).not.toHaveBeenCalled();
  });

  it("should not call handlers if autoLayout returns empty positions", () => {
    vi.mocked(useWorkflowStore.getState).mockReturnValue({
      tools: [{ id: "A" }],
      wires: [],
    } as unknown as ReturnType<typeof useWorkflowStore.getState>);

    vi.mocked(autoLayout).mockReturnValue({ positions: [] });

    const { result } = renderHook(() => useCanvasAlignment(params));
    result.current.autoLayout();

    expect(autoLayout).toHaveBeenCalled();
    expect(onBeginTransaction).not.toHaveBeenCalled();
    expect(onToolMove).not.toHaveBeenCalled();
    expect(onCommitTransaction).not.toHaveBeenCalled();
  });
});

describe("useCanvasAlignment align and distribute", () => {
  const mk = (id: string, x: number, y: number, selected = true) => ({
    id, type: "workflow", position: { x, y }, data: {}, selected, measured: { width: 60, height: 60 },
  });

  it("aligns selected tools in one transaction", () => {
    const onToolMove = vi.fn();
    const onBeginTransaction = vi.fn();
    const onCommitTransaction = vi.fn();
    const nodes = [mk("a", 0, 0), mk("b", 100, 50), mk("c", 300, 300, false)];
    const { result } = renderHook(() =>
      useCanvasAlignment({ onToolMove, onBeginTransaction, onCommitTransaction, getNodes: () => nodes as never }),
    );
    result.current.align("top");
    expect(onBeginTransaction).toHaveBeenCalledTimes(1);
    expect(onToolMove).toHaveBeenCalledTimes(1);
    expect(onToolMove).toHaveBeenCalledWith("b", 100, 0);
    expect(onCommitTransaction).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the selection is too small", () => {
    const onToolMove = vi.fn();
    const onBeginTransaction = vi.fn();
    const nodes = [mk("a", 0, 0), mk("b", 100, 50)];
    const { result } = renderHook(() =>
      useCanvasAlignment({ onToolMove, onBeginTransaction, onCommitTransaction: vi.fn(), getNodes: () => nodes as never }),
    );
    result.current.distribute("horizontal");
    expect(onBeginTransaction).not.toHaveBeenCalled();
    expect(onToolMove).not.toHaveBeenCalled();
  });
});
