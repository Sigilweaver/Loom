/**
 * A file format's read or write mode always has a value: the panel's mode
 * switch rebuilds the config for the new mode. The mode selector must not
 * offer "Use default", because picking it passed no mode to the switch and
 * the panel threw (CSV: "Cannot read properties of undefined").
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import type { ToolConfig } from "@domain/workflow/entities/workflow";
import { CsvConfiguration } from "../CsvConfiguration";
import { CsvOutputConfiguration } from "../CsvOutputConfiguration";
import { IpcConfiguration } from "../IpcConfiguration";
import { IpcOutputConfiguration } from "../IpcOutputConfiguration";
import { JsonConfiguration } from "../JsonConfiguration";
import { JsonOutputConfiguration } from "../JsonOutputConfiguration";
import { ParquetConfiguration } from "../ParquetConfiguration";
import { ParquetOutputConfiguration } from "../ParquetOutputConfiguration";

type PanelProps = { mode: string; config: ToolConfig; onChange: (c: ToolConfig) => void };

interface Case {
  name: string;
  Panel: ComponentType<PanelProps>;
  mode: string;
  label: string;
  modes: number;
  config: ToolConfig;
}

const cases: Case[] = [
  {
    name: "CSV read",
    Panel: CsvConfiguration as ComponentType<PanelProps>,
    mode: "scan",
    label: "Reading Mode",
    modes: 2,
    config: { category: "file", type: "csv", csvMode: "scan", mode: "scan", source: "/d/in.csv" },
  },
  {
    name: "CSV write",
    Panel: CsvOutputConfiguration as ComponentType<PanelProps>,
    mode: "sink",
    label: "Output Mode",
    modes: 2,
    config: { category: "file", type: "csv", csvMode: "sink", destination: "/d/out.csv" },
  },
  {
    name: "IPC read",
    Panel: IpcConfiguration as ComponentType<PanelProps>,
    mode: "scan",
    label: "Reading Mode",
    modes: 2,
    config: { category: "file", type: "ipc", ipcMode: "scan", mode: "scan", source: "/d/in.arrow" },
  },
  {
    name: "IPC write",
    Panel: IpcOutputConfiguration as ComponentType<PanelProps>,
    mode: "sink",
    label: "Output Mode",
    modes: 2,
    config: { category: "file", type: "ipc", ipcMode: "sink", destination: "/d/out.arrow" },
  },
  {
    name: "NDJSON read",
    Panel: JsonConfiguration as ComponentType<PanelProps>,
    mode: "scan",
    label: "Reading Mode",
    modes: 2,
    config: { category: "file", type: "json", jsonMode: "scan", mode: "scan", source: "/d/in.ndjson" },
  },
  {
    name: "NDJSON write",
    Panel: JsonOutputConfiguration as ComponentType<PanelProps>,
    mode: "sink",
    label: "Output Mode",
    modes: 2,
    config: { category: "file", type: "json", jsonMode: "sink", destination: "/d/out.ndjson" },
  },
  {
    name: "Parquet read",
    Panel: ParquetConfiguration as ComponentType<PanelProps>,
    mode: "scan",
    label: "Reading Mode",
    modes: 2,
    config: { category: "file", type: "parquet", parquetMode: "scan", mode: "scan", source: "/d/in.parquet" },
  },
  {
    name: "Parquet write",
    Panel: ParquetOutputConfiguration as ComponentType<PanelProps>,
    mode: "sink",
    label: "Output Mode",
    modes: 2,
    config: { category: "file", type: "parquet", parquetMode: "sink", destination: "/d/out.parquet" },
  },
];

describe("file format mode selector", () => {
  beforeEach(() => {
    // Radix Select scrolls the highlighted option into view; jsdom lacks it
    Element.prototype.scrollIntoView ??= vi.fn();
  });

  it.each(cases)("$name offers only real modes", async ({ Panel, mode, modes, config }) => {
    const user = userEvent.setup();
    render(<Panel mode={mode} config={config} onChange={vi.fn()} />);

    // The mode selector is the panel's first select
    await user.click(screen.getAllByRole("combobox")[0]!);
    const listbox = await screen.findByRole("listbox");
    const options = within(listbox).getAllByRole("option");

    expect(options.map((o) => o.textContent)).not.toContainEqual(
      expect.stringMatching(/Use default/)
    );
    expect(options).toHaveLength(modes);
  });

  it.each(cases)("$name names the selector once", ({ Panel, mode, label, config }) => {
    render(<Panel mode={mode} config={config} onChange={vi.fn()} />);

    const combobox = screen.getAllByRole("combobox")[0]!;
    expect(screen.getByLabelText(new RegExp(label))).toBe(combobox);
    expect(screen.queryByText("Select option")).toBeNull();
  });
});
