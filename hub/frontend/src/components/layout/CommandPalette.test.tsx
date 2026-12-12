import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandPalette, useCommandPaletteShortcut } from "./CommandPalette";
import { filterCommands, matchScore, type Command } from "./commandSearch";

function commands(run = vi.fn()): Command[] {
  return [
    { id: "home", label: "Home", group: "Pages", run: () => run("home") },
    { id: "executions", label: "Executions", group: "Pages", keywords: ["runs"], run: () => run("executions") },
    { id: "grant", label: "Grant Groups", group: "Access", run: () => run("grant") },
    { id: "theme", label: "Use the Nord theme", group: "Theme", run: () => run("theme") },
  ];
}

function Harness({ list }: { list: Command[] }) {
  const [open, setOpen] = useState(false);
  useCommandPaletteShortcut(() => setOpen((value) => !value));
  return <CommandPalette open={open} onOpenChange={setOpen} commands={list} />;
}

describe("commandSearch", () => {
  it("ranks exact and prefix matches above loose ones", () => {
    expect(matchScore("Executions", "exec")).toBeGreaterThan(matchScore("Grant Groups", "gg") ?? 0);
    expect(matchScore("Grant Groups", "gg")).not.toBeNull();
    expect(matchScore("Home", "xyz")).toBeNull();
  });

  it("finds commands by keyword and keeps the original order on ties", () => {
    expect(filterCommands(commands(), "runs").map((c) => c.id)).toEqual(["executions"]);
    expect(filterCommands(commands(), "").map((c) => c.id)).toEqual(["home", "executions", "grant", "theme"]);
  });
});

describe("CommandPalette", () => {
  it("opens with Ctrl+K and runs the chosen command with the keyboard", async () => {
    const run = vi.fn();
    render(<Harness list={commands(run)} />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    await userEvent.keyboard("{Control>}k{/Control}");
    const input = await screen.findByRole("combobox", { name: "Search pages and commands" });
    await userEvent.type(input, "gr");
    expect(screen.getByRole("option", { name: /Grant Groups/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");

    expect(run).toHaveBeenCalledWith("grant");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("opens with Cmd+K and moves through results with the arrow keys", async () => {
    const run = vi.fn();
    render(<Harness list={commands(run)} />);

    await userEvent.keyboard("{Meta>}k{/Meta}");
    await screen.findByRole("combobox");
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(screen.getByRole("option", { name: "Executions" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");
    expect(run).toHaveBeenCalledWith("executions");
  });

  it("says when nothing matches", async () => {
    render(<Harness list={commands()} />);
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.type(await screen.findByRole("combobox"), "zzzz");
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });
});
