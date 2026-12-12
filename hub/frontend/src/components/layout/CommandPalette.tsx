/**
 * Ctrl+K / Cmd+K palette for jumping to any Hub page the signed-in user can
 * open, or running a few account and appearance commands.
 */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import clsx from "clsx";
import { CornerDownLeft, Search } from "lucide-react";
import { filterCommands, type Command } from "./commandSearch";

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: readonly Command[];
}

/** True on Apple platforms, where the shortcut uses Cmd. */
export function usesCommandKey(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
}

/** Opens the palette on Ctrl+K (Cmd+K on a Mac) from anywhere in the app. */
export function useCommandPaletteShortcut(onToggle: () => void): void {
  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      onToggle();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onToggle]);
}

export function CommandPalette({ open, onOpenChange, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const activeIndex = Math.min(active, Math.max(results.length - 1, 0));
  const activeCommand = results[activeIndex];

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex]);

  const run = (command: Command | undefined) => {
    if (!command) return;
    onOpenChange(false);
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(results.length ? (activeIndex + 1) % results.length : 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(results.length ? (activeIndex - 1 + results.length) % results.length : 0);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(results.length - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      run(activeCommand);
    }
  };

  const optionId = (index: number) => `${listId}-option-${index}`;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/50" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-[70] w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-surface-raised shadow-2xl"
        >
          <Dialog.Title className="sr-only">Go to a page or run a command</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-line px-4">
            <Search className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
            <input
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={activeCommand ? optionId(activeIndex) : undefined}
              aria-autocomplete="list"
              aria-label="Search pages and commands"
              placeholder="Go to a page or run a command"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              className="h-12 min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-faint focus:outline-none"
            />
            <kbd className="rounded border border-line px-1.5 py-0.5 text-[11px] text-ink-subtle">Esc</kbd>
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-label="Results" className="max-h-80 overflow-y-auto p-2">
            {results.length === 0 && (
              <li className="px-3 py-6 text-center text-sm text-ink-subtle" role="presentation">
                Nothing matches "{query.trim()}".
              </li>
            )}
            {results.map((command, index) => {
              const showGroup = !query.trim() && (index === 0 || results[index - 1]?.group !== command.group);
              return (
                <li key={command.id} role="presentation">
                  {showGroup && (
                    <p className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-ink-faint uppercase" aria-hidden="true">
                      {command.group}
                    </p>
                  )}
                  <div
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === activeIndex}
                    data-index={index}
                    onMouseMove={() => setActive(index)}
                    onClick={() => run(command)}
                    className={clsx(
                      "flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm",
                      index === activeIndex ? "bg-accent-soft text-accent-ink" : "text-ink-muted"
                    )}
                  >
                    <span className="truncate">
                      {command.label}
                      {query.trim() && (
                        <span className={clsx("ml-2 text-xs", index === activeIndex ? "text-accent-ink" : "text-ink-subtle")}>
                          {command.group}
                        </span>
                      )}
                    </span>
                    {index === activeIndex && <CornerDownLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  </div>
                </li>
              );
            })}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
