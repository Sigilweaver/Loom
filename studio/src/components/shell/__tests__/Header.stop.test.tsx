import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Header from "../Header";

const runner = vi.hoisted(() => ({
  isPreviewLoading: false,
  isExecuting: false,
  isStopping: false,
  bypassCache: false,
  handlePreviewWorkflow: vi.fn(),
  handleClearCache: vi.fn(),
  handleRunWorkflow: vi.fn(),
  handleStopWorkflow: vi.fn(),
}));

vi.mock("@hooks/useWorkflowRunner", () => ({
  useWorkflowRunner: () => runner,
}));

vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
}));

vi.mock("@hooks/useWorkflowFiles", () => ({
  useWorkflowFiles: () => ({
    handleNewWorkflow: vi.fn(),
    handleImportWorkflow: vi.fn(),
    handleSaveWorkflow: vi.fn(),
    handleSaveAsWorkflow: vi.fn(),
  }),
}));

describe("Header Stop button", () => {
  beforeEach(() => {
    runner.isExecuting = false;
    runner.isStopping = false;
    runner.handleStopWorkflow.mockReset();
  });

  it("is hidden when nothing is running", () => {
    render(<Header />);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
  });

  it("shows while a run is going and stops it", () => {
    runner.isExecuting = true;
    render(<Header />);
    expect(screen.getByRole("button", { name: "Running..." })).toBeDisabled();
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(stop).toBeEnabled();
    expect(stop).toHaveAttribute("title", "Stop the run (Shift+F5)");
    fireEvent.click(stop);
    expect(runner.handleStopWorkflow).toHaveBeenCalledTimes(1);
  });

  it("cannot be pressed again while the run is stopping", () => {
    runner.isExecuting = true;
    runner.isStopping = true;
    render(<Header />);
    expect(screen.getByRole("button", { name: "Stopping..." })).toBeDisabled();
  });
});
