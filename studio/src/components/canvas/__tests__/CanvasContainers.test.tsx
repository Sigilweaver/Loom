import { fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CanvasContainers from "../CanvasContainers";
import { useWorkflowStore } from "@state/workflowStore";
import type { ToolContainer } from "@domain/workflow/entities/workflow";
import type { CanvasContainerActions } from "../hooks/useCanvasContainers";

function actions(): CanvasContainerActions {
  return {
    groupSelected: vi.fn(() => null),
    removeSelectedFromContainers: vi.fn(),
    ungroup: vi.fn(),
    rename: vi.fn(),
    recolor: vi.fn(),
    toggleCollapsed: vi.fn(),
    toggleMuted: vi.fn(),
    selectMembers: vi.fn(),
    moveContainer: vi.fn(),
    resizeContainer: vi.fn(),
    onToolsDropped: vi.fn(),
  };
}

const container = (over: Partial<ToolContainer> = {}): ToolContainer => ({
  id: "c1", title: "Inputs", color: "blue", x: 0, y: 0, width: 300, height: 200, toolIds: ["a", "b"], ...over,
});

function renderWith(containers: ToolContainer[], a = actions()) {
  useWorkflowStore.getState().loadWorkflow([], [], {
    name: "W", description: "", author: "", workflowId: "wf", created: "now", containers,
  });
  render(
    <ReactFlowProvider>
      <CanvasContainers actions={a} getNodes={() => []} setNodes={vi.fn()} snap={(x, y) => ({ x, y })} />
    </ReactFlowProvider>,
  );
  return a;
}

describe("CanvasContainers", () => {
  beforeEach(() => {
    useWorkflowStore.getState().loadWorkflow([], [], {
      name: "W", description: "", author: "", workflowId: "wf", created: "now",
    });
  });

  it("renders nothing without containers", () => {
    renderWith([]);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("shows the title and collapses from the title bar", () => {
    const a = renderWith([container()]);
    expect(screen.getByRole("group", { name: "Container Inputs" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Inputs" }));
    expect(a.toggleCollapsed).toHaveBeenCalledWith("c1");
  });

  it("shows a tool count and muted badge", () => {
    renderWith([container({ collapsed: true, muted: true })]);
    expect(screen.getByRole("group", { name: "Container Inputs, collapsed, muted" })).toBeTruthy();
    expect(screen.getByText("2 tools")).toBeTruthy();
    expect(screen.getByText("Muted")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand Inputs" }).getAttribute("aria-expanded")).toBe("false");
    // Collapsed containers have no resize grip.
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("renames by double-clicking the title bar", () => {
    const a = renderWith([container()]);
    fireEvent.doubleClick(screen.getByRole("group", { name: "Container Inputs" }));
    const input = screen.getByLabelText("Container title");
    fireEvent.change(input, { target: { value: "Sources" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(a.rename).toHaveBeenCalledWith("c1", "Sources");
  });

  it("cancels a rename with Escape", () => {
    const a = renderWith([container()]);
    fireEvent.doubleClick(screen.getByRole("group", { name: "Container Inputs" }));
    fireEvent.keyDown(screen.getByLabelText("Container title"), { key: "Escape" });
    expect(a.rename).not.toHaveBeenCalled();
  });

  it("offers mute, recolor and ungroup from the options menu", () => {
    const a = renderWith([container()]);
    fireEvent.click(screen.getByRole("button", { name: "Container options for Inputs" }));
    expect(screen.getByRole("menu", { name: "Inputs options" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Green" }));
    expect(a.recolor).toHaveBeenCalledWith("c1", "green");

    fireEvent.contextMenu(screen.getByRole("group", { name: "Container Inputs" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute tools" }));
    expect(a.toggleMuted).toHaveBeenCalledWith("c1");

    fireEvent.click(screen.getByRole("button", { name: "Container options for Inputs" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Ungroup (keep tools)" }));
    expect(a.ungroup).toHaveBeenCalledWith("c1");
  });
});
