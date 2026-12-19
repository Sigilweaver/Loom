import React, { useRef, useCallback, useMemo, useState } from "react";
import { TOOL_DEFINITIONS, getToolsByCategory } from "@data/tools";
import { searchTools } from "@data/toolSearch";
import { ToolCategory, ToolDefinition } from "@domain/workflow/entities/workflow";
import { useUIStore } from "@state/uiStore";
import { useSettingsStore } from "@state/settingsStore";
import { setDragToolType } from '@components/canvas/CanvasDragAndDropLayer';
import { Star, ArrowRightLeft, Wrench, Link, BarChart3, ChevronDown, ChevronRight, AlertTriangle, Search, X } from 'lucide-react';

const CATEGORIES: { id: ToolCategory; name: string; icon: React.ElementType }[] = [
  {
    id: "favorites",
    name: "Favorites",
    icon: Star,
  },
  { id: "connect", name: "Connect", icon: ArrowRightLeft },
  {
    id: "compute",
    name: "Compute",
    icon: Wrench,
  },
  { id: "reshape", name: "Reshape", icon: BarChart3 },
  {
    id: "combine",
    name: "Combine",
    icon: Link,
  },
];

const getCategoryColor = (category: string) => {
  switch (category) {
    case "favorites": return "var(--color-favorites)";
    case "connect": return "var(--color-tool-connect)";
    case "compute": return "var(--color-tool-compute)";
    case "reshape": return "var(--color-tool-reshape)";
    case "combine": return "var(--color-tool-combine)";
    default: return "var(--color-tool-default)";
  }
};

// Custom event for touch drag - dispatched when tool is dropped on canvas
export const TOOL_TOUCH_DROP_EVENT = 'loom:tool-touch-drop';

export interface ToolTouchDropDetail {
  toolType: string;
  clientX: number;
  clientY: number;
}

export default function ToolPalette() {
  const favoriteTools = useUIStore((s) => s.favoriteTools);
  const toggleFavoriteTool = useUIStore((s) => s.toggleFavoriteTool);
  const collapsedCategories = useUIStore((s) => s.collapsedCategories);
  const toggleCategory = useUIStore((s) => s.toggleCategory);
  const showBlockingIndicators = useSettingsStore((s) => s.ui.showBlockingIndicators);

  // Touch drag state
  const [touchDragTool, setTouchDragTool] = useState<string | null>(null);
  const [touchPosition, setTouchPosition] = useState<{ x: number; y: number } | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const dragThreshold = 10; // Pixels before drag starts

  const handleDragStart = (e: React.DragEvent, toolType: string) => {
    e.dataTransfer.setData("application/reactflow", toolType);
    e.dataTransfer.effectAllowed = "move";
    // Expose tool type for auto-connect preview (can't read getData during dragover)
    setDragToolType(toolType);
  };

  const handleTouchStart = useCallback((e: React.TouchEvent, _toolType: string) => {
    const touch = e.touches[0];
    if (touch) {
      touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      // Don't start drag immediately - wait for movement past threshold
    }
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent, toolType: string) => {
    const touch = e.touches[0];
    if (!touch || !touchStartRef.current) return;

    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;
    const distance = Math.sqrt(dx * dx + dy * dy);

    // Start drag after threshold
    if (distance > dragThreshold) {
      if (!touchDragTool) {
        setTouchDragTool(toolType);
      }
      setTouchPosition({ x: touch.clientX, y: touch.clientY });
      // Prevent scrolling while dragging
      e.preventDefault();
    }
  }, [touchDragTool]);

  const handleTouchEnd = useCallback((_e: React.TouchEvent) => {
    if (touchDragTool && touchPosition) {
      // Dispatch custom event for canvas to handle
      const event = new CustomEvent(TOOL_TOUCH_DROP_EVENT, {
        detail: {
          toolType: touchDragTool,
          clientX: touchPosition.x,
          clientY: touchPosition.y,
        } as ToolTouchDropDetail,
        bubbles: true,
      });
      document.dispatchEvent(event);
    }
    
    // Reset state
    setTouchDragTool(null);
    setTouchPosition(null);
    touchStartRef.current = null;
  }, [touchDragTool, touchPosition]);

  // Cancel drag on touchcancel
  const handleTouchCancel = useCallback(() => {
    setTouchDragTool(null);
    setTouchPosition(null);
    touchStartRef.current = null;
  }, []);

  // Keyboard and double-click path: add the tool near the middle of the
  // visible canvas.
  const keyboardAddCountRef = useRef(0);
  const addToolToCanvas = useCallback((toolType: string) => {
    const target = document.querySelector<HTMLElement>("[data-canvas-drop-target]");
    if (!target) return;
    const rect = target.getBoundingClientRect();
    // Fill a 4 x 3 grid around the center (160px apart, a bit more than a
    // tool node) so consecutive adds sit side by side instead of on top of
    // each other.
    const n = keyboardAddCountRef.current++ % 12;
    const dx = ((n % 4) - 1.5) * 160;
    const dy = (Math.floor(n / 4) - 1) * 160;
    document.dispatchEvent(
      new CustomEvent(TOOL_TOUCH_DROP_EVENT, {
        detail: {
          toolType,
          clientX: rect.left + rect.width / 2 + dx,
          clientY: rect.top + rect.height / 2 + dy,
        } as ToolTouchDropDetail,
      })
    );
  }, []);

  const handleToggleFavorite = (e: React.MouseEvent, toolType: string) => {
    e.stopPropagation();
    e.preventDefault();
    toggleFavoriteTool(toolType);
  };

  // Search: with a query, the palette shows one list of matching tools from
  // every category, best match first, with each tool's description.
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const paletteRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const searching = query.trim().length > 0;
  const results = useMemo(() => (searching ? searchTools(TOOL_DEFINITIONS, query) : []), [searching, query]);

  const focusResult = (index: number) => {
    const rows = resultsRef.current?.querySelectorAll<HTMLElement>("[data-tool-result]");
    if (!rows || rows.length === 0) return;
    const i = Math.max(0, Math.min(rows.length - 1, index));
    rows[i]?.focus();
  };

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      if (query) {
        e.preventDefault();
        e.stopPropagation();
        setQuery("");
      } else {
        // Leave the box but stay in the palette, so Tab moves on from here.
        paletteRef.current?.focus();
      }
    } else if (e.key === "Enter") {
      const first = results[0];
      if (first) {
        e.preventDefault();
        addToolToCanvas(first.type);
      }
    } else if (e.key === "ArrowDown" && results.length > 0) {
      e.preventDefault();
      focusResult(0);
    }
  };

  // Shared by the tiles and the search results: drag, touch drag, double-click
  // and Enter or Space all add the tool.
  const toolHandlers = (tool: ToolDefinition) => ({
    draggable: true,
    role: "button",
    tabIndex: 0,
    "aria-label": `Add ${tool.name} to the canvas`,
    onDoubleClick: () => addToolToCanvas(tool.type),
    onDragStart: (e: React.DragEvent) => handleDragStart(e, tool.type),
    onDragEnd: () => setDragToolType(null),
    onTouchStart: (e: React.TouchEvent) => handleTouchStart(e, tool.type),
    onTouchMove: (e: React.TouchEvent) => handleTouchMove(e, tool.type),
    onTouchEnd: handleTouchEnd,
    onTouchCancel: handleTouchCancel,
  });
  const onToolKeyDown = (e: React.KeyboardEvent, tool: ToolDefinition) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      addToolToCanvas(tool.type);
    }
  };
  const blockingNote = (tool: ToolDefinition) =>
    tool.blocking && showBlockingIndicators ? " (blocking operation - breaks lazy evaluation)" : "";

  const favoriteButton = (tool: ToolDefinition, className: string) => {
    const isFavorite = favoriteTools.includes(tool.type);
    return (
      <button
        onClick={(e) => handleToggleFavorite(e, tool.type)}
        className={`${className} p-0.5 rounded-full transition-all ${
          isFavorite
            ? 'text-theme-favorites opacity-100'
            : // Hidden until the tool is hovered or focused, but always shown
              // where there is no hover (touch screens), so it can be found.
              'text-theme-text-tertiary opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 hover:text-theme-favorites'
        } focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-border-focus`}
        title={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
        aria-label={isFavorite ? `Remove ${tool.name} from favorites` : `Add ${tool.name} to favorites`}
      >
        <Star
          aria-hidden
          className="w-3.5 h-3.5"
          fill={isFavorite ? 'currentColor' : 'none'}
        />
      </button>
    );
  };

  return (
    <div ref={paletteRef} tabIndex={-1} className="h-full overflow-y-auto bg-theme-surface-panel focus:outline-none">
      {/* Search */}
      <div className="sticky top-0 z-20 px-3 pt-2 pb-2 border-b bg-theme-surface-elevated border-theme-border-primary">
        <div className="relative">
          <Search aria-hidden className="absolute w-3.5 h-3.5 -translate-y-1/2 pointer-events-none left-2 top-1/2 text-theme-text-tertiary" />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder="Search tools (e.g. group by, dedupe)"
            aria-label="Search tools"
            aria-controls={searching ? "tool-palette-results" : undefined}
            spellCheck={false}
            autoComplete="off"
            className="w-full py-1.5 text-xs border rounded pl-7 pr-7 bg-theme-surface-panel border-theme-border-primary text-theme-text-primary placeholder-theme-text-tertiary focus:outline-none focus:ring-1 focus:ring-theme-border-focus focus:border-theme-border-focus"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              aria-label="Clear search"
              title="Clear search (Esc)"
              className="absolute p-0.5 -translate-y-1/2 rounded right-1.5 top-1/2 text-theme-text-tertiary hover:text-theme-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-border-focus"
            >
              <X aria-hidden className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {!searching && (
          <div className="mt-1.5 text-xs text-theme-text-tertiary">
            Drag tools to the canvas to build your workflow
          </div>
        )}
      </div>

      {searching && (
        <div id="tool-palette-results" ref={resultsRef} className="px-2 py-2">
          <div
            className={
              results.length === 0
                ? "px-1 pt-4 text-xs text-center text-theme-text-tertiary"
                : "px-1 pb-1 text-[11px] text-theme-text-tertiary"
            }
            role="status"
            aria-live="polite"
          >
            {results.length === 0
              ? `No tools match “${query.trim()}”.`
              : `${results.length} ${results.length === 1 ? "tool" : "tools"}`}
          </div>
          {results.length === 0 ? (
            <p className="px-1 pt-1 pb-4 text-xs text-center text-theme-text-tertiary">
              Try another word, such as join, sum or rename.
            </p>
          ) : (
            <ul className="space-y-0.5" aria-label="Matching tools">
              {results.map((tool, index) => {
                const toolColor = getCategoryColor(tool.category);
                return (
                  <li key={tool.type} className="relative group">
                    <div
                      {...toolHandlers(tool)}
                      data-tool-result
                      aria-describedby={`tool-result-desc-${tool.type}`}
                      title={`${tool.name}${blockingNote(tool)}: ${tool.description}\nDrag to the canvas, or double-click or press Enter to add.`}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp" && index === 0) {
                          e.preventDefault();
                          searchRef.current?.focus();
                        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                          e.preventDefault();
                          focusResult(index + (e.key === "ArrowDown" ? 1 : -1));
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          searchRef.current?.focus();
                        } else {
                          onToolKeyDown(e, tool);
                        }
                      }}
                      className="flex items-start gap-2 py-1.5 pl-1.5 pr-6 rounded cursor-move select-none touch-none hover:bg-theme-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-border-focus"
                    >
                      <span
                        className="relative flex items-center justify-center border-2 rounded-md shrink-0 bg-theme-node-default-bg"
                        style={{ width: 28, height: 28, borderColor: toolColor }}
                      >
                        <tool.icon className="w-4 h-4" style={{ color: toolColor }} />
                        {tool.blocking && showBlockingIndicators && (
                          <AlertTriangle
                            className="absolute w-2 h-2 bottom-0 right-0 opacity-50"
                            style={{ color: 'var(--color-warning)' }}
                            aria-label="Blocking operation"
                          />
                        )}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-xs font-medium text-theme-text-primary">{tool.name}</span>
                        <span id={`tool-result-desc-${tool.type}`} className="block text-[11px] leading-snug text-theme-text-tertiary line-clamp-2">{tool.description}</span>
                      </span>
                    </div>
                    {favoriteButton(tool, "absolute top-1.5 right-1 z-10")}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {!searching && CATEGORIES.map((category) => {
        // Each tool appears once: favorites are listed only in the Favorites
        // section and are omitted from their regular category.
        const tools = category.id === 'favorites'
          ? getToolsByCategory(category.id, favoriteTools)
          : getToolsByCategory(category.id).filter((tool) => !favoriteTools.includes(tool.type));
        
        const categoryColor = getCategoryColor(category.id);
        const isCollapsed = collapsedCategories.includes(category.id);

        return (
          <div key={category.id} className="border-b border-theme-border-primary last:border-b-0">
            {/* Category Subheader - Clickable to collapse/expand */}
            <button
              onClick={() => toggleCategory(category.id)}
              className="flex items-center w-full gap-2 px-3 py-2 text-xs font-semibold tracking-wide uppercase transition-colors bg-theme-surface-elevated text-theme-text-secondary hover:bg-theme-surface-hover"
              style={{ borderLeftWidth: '3px', borderLeftColor: categoryColor }}
              aria-expanded={!isCollapsed}
              aria-controls={`category-${category.id}-content`}
            >
              {isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5 text-theme-text-tertiary" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-theme-text-tertiary" />
              )}
              <category.icon className="w-3.5 h-3.5" style={{ color: categoryColor }} />
              <span>{category.name}</span>
              <span className="font-normal text-theme-text-disabled">({tools.length})</span>
            </button>

            {/* Tools Grid - Collapsible */}
            {!isCollapsed && (
              <div id={`category-${category.id}-content`} className="px-3 py-2">
                {tools.length === 0 ? (
                  <div className="py-2 text-xs italic text-theme-text-tertiary">
                    {category.id === 'favorites' 
                      ? 'Click the star on any tool to add it here.'
                      : 'All tools in this category are in Favorites.'}
                  </div>
                ) : (
                  <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(60px, 1fr))' }}>
                    {tools.map((tool) => {
                      const toolColor = getCategoryColor(tool.category);

                      return (
                        <div
                          key={tool.type}
                          className="relative flex flex-col items-center group"
                        >
                          {/* Favorite star button */}
                          {favoriteButton(tool, "absolute -top-1 -right-1 z-10")}

                          {/* Tool node */}
                          <div
                            {...toolHandlers(tool)}
                            title={`${tool.name}: ${tool.description}\nDrag to the canvas, or double-click or press Enter to add.`}
                            onKeyDown={(e) => onToolKeyDown(e, tool)}
                            className="relative flex items-center justify-center p-2 transition-shadow border-2 rounded-lg shadow cursor-move select-none bg-theme-node-default-bg hover:shadow-lg touch-none"
                            style={{
                              width: "44px",
                              height: "44px",
                              borderColor: toolColor,
                            }}
                          >
                            <tool.icon className="w-6 h-6" style={{ color: toolColor }} />
                            {tool.blocking && showBlockingIndicators && (
                              <AlertTriangle
                                className="absolute w-2.5 h-2.5 bottom-0.5 right-0.5 opacity-50"
                                style={{ color: 'var(--color-warning)' }}
                                aria-label="Blocking operation"
                              />
                            )}
                          </div>
                          {/* Tool label */}
                          <div
                            className="text-[10px] leading-tight font-medium text-theme-text-primary text-center mt-0.5 px-1 py-0.5 rounded border max-w-[64px] truncate"
                            style={{
                              backgroundColor: "var(--color-surface-elevated)",
                              borderColor: toolColor,
                            }}
                            title={`${tool.name}${blockingNote(tool)}: ${tool.description}`}
                          >
                            {tool.name}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Touch drag ghost indicator */}
      {touchDragTool && touchPosition && (
        <div
          style={{
            position: 'fixed',
            left: touchPosition.x - 22,
            top: touchPosition.y - 22,
            width: 44,
            height: 44,
            pointerEvents: 'none',
            zIndex: 10000,
            opacity: 0.8,
          }}
          className="flex items-center justify-center p-2 border-2 rounded-lg shadow-lg bg-theme-node-default-bg border-theme-border-focus"
        >
          {(() => {
            const tool = TOOL_DEFINITIONS.find(t => t.type === touchDragTool);
            if (tool) {
              const ToolIcon = tool.icon;
              return <ToolIcon className="w-6 h-6" style={{ color: getCategoryColor(tool.category) }} />;
            }
            return null;
          })()}
        </div>
      )}
    </div>
  );
}
