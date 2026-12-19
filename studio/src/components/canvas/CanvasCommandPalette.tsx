import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@components/ui/Dialog';
import type { Tool, ToolContainer, ToolDefinition } from '@domain/workflow/entities/workflow';
import { PALETTE_GROUP_LABELS, buildPaletteItems, rankPaletteItems, type PaletteItem } from './commandPalette';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tools: readonly Tool[];
  containers: readonly ToolContainer[];
  definitions: readonly ToolDefinition[];
  onJumpToTool: (toolId: string) => void;
  onJumpToContainer: (containerId: string) => void;
  onInsertTool: (toolType: string) => void;
  /**
   * Name of the one selected tool, when a tool inserted now is placed after
   * it and wired from its output.
   */
  insertAfterName?: string | undefined;
}

const KIND_HINT: Record<PaletteItem['kind'], string> = {
  tool: 'Go to',
  container: 'Go to',
  comment: 'Go to',
  insert: 'Insert',
};

/**
 * Ctrl/Cmd+K command palette: type to find a tool, container or comment on
 * the canvas and jump to it, or insert any tool. A new tool goes after the
 * selected tool, wired to it, when exactly one is selected and the new tool
 * takes an input; otherwise it goes at the center of the view.
 */
export const CanvasCommandPalette: React.FC<Props> = ({
  open,
  onOpenChange,
  tools,
  containers,
  definitions,
  onJumpToTool,
  onJumpToContainer,
  onInsertTool,
  insertAfterName,
}) => {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const items = useMemo(
    () => (open ? buildPaletteItems(tools, containers, definitions) : []),
    [open, tools, containers, definitions],
  );
  const results = useMemo(() => rankPaletteItems(items, query), [items, query]);
  const takesInput = useMemo(
    () => new Set(definitions.filter((d) => d.sockets.some((s) => s.direction === 'input')).map((d) => d.type)),
    [definitions],
  );
  const hintFor = (item: PaletteItem) =>
    item.kind === 'insert' && insertAfterName && takesInput.has(item.toolType)
      ? `Insert after ${insertAfterName}`
      : KIND_HINT[item.kind];

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
    }
  }, [open]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onOpenChange(false);
    if (item.kind === 'insert') onInsertTool(item.toolType);
    else if (item.kind === 'container') onJumpToContainer(item.id);
    else onJumpToTool(item.id);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => (results.length ? (i + 1) % results.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(Math.max(0, results.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[active]);
    }
  };

  const optionId = (i: number) => `${listId}-opt-${i}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="!top-[15vh] !translate-y-0 !max-w-xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('input')?.focus();
        }}
      >
        <DialogTitle className="sr-only">Go to or insert</DialogTitle>
        <DialogDescription className="sr-only">
          Search tools, containers and comments on the canvas, or tools to insert. Use the arrow keys and Enter.
        </DialogDescription>
        <div className="flex items-center gap-2 px-3 border-b border-theme-border-primary">
          <Search className="w-4 h-4 shrink-0 text-theme-text-tertiary" aria-hidden />
          <input
            type="text"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={results.length ? optionId(active) : undefined}
            aria-label="Search the canvas or insert a tool"
            placeholder="Go to a tool, container or comment, or insert a tool…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            className="flex-1 h-11 text-sm bg-transparent text-theme-text-primary placeholder:text-theme-text-tertiary focus:outline-none"
          />
        </div>
        <ul ref={listRef} id={listId} role="listbox" aria-label="Results" className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 && (
            <li className="px-4 py-6 text-sm text-center text-theme-text-tertiary">No matches for “{query}”.</li>
          )}
          {results.map((item, i) => {
            const showHeading = i === 0 || results[i - 1]!.kind !== item.kind;
            return (
              <React.Fragment key={item.key}>
                {showHeading && (
                  <li role="presentation" className="px-3 pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-theme-text-tertiary">
                    {PALETTE_GROUP_LABELS[item.kind]}
                  </li>
                )}
                <li
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === active}
                  data-index={i}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(item)}
                  title={item.kind === 'insert' ? `${item.label}: ${item.tool.description}` : undefined}
                  className={
                    'mx-1 flex items-center gap-2 px-2 py-1.5 rounded cursor-pointer ' +
                    (i === active ? 'bg-theme-bg-hover' : '')
                  }
                >
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm truncate text-theme-text-primary">{item.label}</span>
                    {item.detail && <span className="block text-[11px] truncate text-theme-text-tertiary">{item.detail}</span>}
                  </span>
                  <span className="text-[11px] text-theme-text-tertiary shrink-0 max-w-[40%] truncate">{hintFor(item)}</span>
                </li>
              </React.Fragment>
            );
          })}
        </ul>
        <div className="flex gap-3 px-3 py-1.5 text-[11px] border-t border-theme-border-primary text-theme-text-tertiary">
          <span>↑↓ to move</span>
          <span>Enter to choose</span>
          <span>Esc to close</span>
        </div>
      </DialogContent>
    </Dialog>
  );
};
