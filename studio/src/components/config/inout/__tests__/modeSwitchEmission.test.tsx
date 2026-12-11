/**
 * Switching a file format's read/write mode rebuilds the config from the new
 * mode's defaults plus the settings that carry over. The carried-over settings
 * must keep their _emit marks: otherwise the next edit starts a new _emit map
 * and they are dropped from the saved workflow (and from runs).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import type { Tool, ToolConfig, WorkflowMeta } from "@domain/workflow/entities/workflow";
import { WorkflowSerializer } from "@domain/workflow/services/WorkflowSerializer";
import { CsvConfiguration } from "../CsvConfiguration";
import { CsvOutputConfiguration } from "../CsvOutputConfiguration";
import { IpcConfiguration } from "../IpcConfiguration";
import { IpcOutputConfiguration } from "../IpcOutputConfiguration";
import { JsonConfiguration } from "../JsonConfiguration";
import { ParquetConfiguration } from "../ParquetConfiguration";
import { ParquetOutputConfiguration } from "../ParquetOutputConfiguration";

type PanelProps = { mode: string; config: ToolConfig; onChange: (c: ToolConfig) => void };

interface Case {
  name: string;
  Panel: ComponentType<PanelProps>;
  toolType: "Input" | "Output";
  modeKey: string;
  from: string;
  to: string;
  config: ToolConfig;
  /** A non-default setting the switch carries over, marked in _emit */
  kept: [string, unknown];
}

const cases: Case[] = [
  {
    name: "CSV read",
    Panel: CsvConfiguration as ComponentType<PanelProps>,
    toolType: "Input",
    modeKey: "csvMode",
    from: "scan",
    to: "read",
    config: { category: "file", type: "csv", csvMode: "scan", mode: "scan", source: "/d/in.csv" },
    kept: ["separator", "|"],
  },
  {
    name: "CSV write",
    Panel: CsvOutputConfiguration as ComponentType<PanelProps>,
    toolType: "Output",
    modeKey: "csvMode",
    from: "sink",
    to: "write",
    config: { category: "file", type: "csv", csvMode: "sink", destination: "/d/out.csv" },
    kept: ["separator", "|"],
  },
  {
    name: "IPC read",
    Panel: IpcConfiguration as ComponentType<PanelProps>,
    toolType: "Input",
    modeKey: "ipcMode",
    from: "scan",
    to: "read",
    config: { category: "file", type: "ipc", ipcMode: "scan", mode: "scan", source: "/d/in.arrow" },
    kept: ["n_rows", 10],
  },
  {
    name: "IPC write",
    Panel: IpcOutputConfiguration as ComponentType<PanelProps>,
    toolType: "Output",
    modeKey: "ipcMode",
    from: "sink",
    to: "write",
    config: { category: "file", type: "ipc", ipcMode: "sink", destination: "/d/out.arrow" },
    kept: ["compression", "lz4"],
  },
  {
    name: "NDJSON read",
    Panel: JsonConfiguration as ComponentType<PanelProps>,
    toolType: "Input",
    modeKey: "jsonMode",
    from: "scan",
    to: "read",
    config: { category: "file", type: "json", jsonMode: "scan", mode: "scan", source: "/d/in.ndjson" },
    kept: ["n_rows", 10],
  },
  {
    name: "Parquet read",
    Panel: ParquetConfiguration as ComponentType<PanelProps>,
    toolType: "Input",
    modeKey: "parquetMode",
    from: "scan",
    to: "read",
    config: { category: "file", type: "parquet", parquetMode: "scan", mode: "scan", source: "/d/in.parquet" },
    kept: ["n_rows", 10],
  },
  {
    name: "Parquet write",
    Panel: ParquetOutputConfiguration as ComponentType<PanelProps>,
    toolType: "Output",
    modeKey: "parquetMode",
    from: "sink",
    to: "write",
    config: { category: "file", type: "parquet", parquetMode: "sink", destination: "/d/out.parquet" },
    kept: ["compression", "gzip"],
  },
];

const meta: WorkflowMeta = {
  name: "Mode switch",
  workflowId: "wf-mode",
  description: "",
  author: "test",
  created: new Date().toISOString(),
};

function savedConfig(toolType: string, config: ToolConfig): Record<string, unknown> {
  const tool: Tool = { id: "t1", type: toolType, x: 0, y: 0, config, sockets: [] };
  return JSON.parse(WorkflowSerializer.toJSON([tool], [], meta)).tools[0].config;
}

describe("file format mode switch keeps _emit marks", () => {
  beforeEach(() => {
    // Radix Select scrolls the highlighted option into view; jsdom lacks it
    Element.prototype.scrollIntoView ??= vi.fn();
  });

  it.each(cases)("$name", async ({ Panel, toolType, modeKey, from, to, config, kept }) => {
    const user = userEvent.setup();
    const [keptKey, keptValue] = kept;
    const start: ToolConfig = { ...config, [keptKey]: keptValue as never, _emit: { [keptKey]: true } };
    const onChange = vi.fn();
    render(<Panel mode={from} config={start} onChange={onChange} />);

    // The mode selector is the panel's first select
    await user.click(screen.getAllByRole("combobox")[0]!);
    const listbox = await screen.findByRole("listbox");
    const target = within(listbox)
      .getAllByRole("option")
      .find(
        (option) =>
          option.getAttribute("aria-selected") !== "true" &&
          !/Use default/.test(option.textContent ?? "")
      );
    await user.click(target!);

    expect(onChange).toHaveBeenCalledTimes(1);
    const switched = onChange.mock.calls[0]![0] as ToolConfig;
    expect(switched[modeKey]).toBe(to);
    expect(switched[keptKey]).toEqual(keptValue);
    expect(switched._emit).toEqual({ [keptKey]: true });

    // A later edit of another setting adds its own mark; the carried-over
    // setting and the mode must both still be saved
    const edited: ToolConfig = { ...switched, rechunk: true, _emit: { ...switched._emit, rechunk: true } };
    const saved = savedConfig(toolType, edited);
    expect(saved[keptKey]).toEqual(keptValue);
    expect(saved[modeKey]).toBe(to);
  });
});
