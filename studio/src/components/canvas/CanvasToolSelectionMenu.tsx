import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { getToolsByCategory, TOOL_DEFINITIONS } from '@data/tools';
import { useUIStore } from '@state/uiStore';
import type { ToolCategory } from '@domain/workflow/entities/workflow';
import { Star, ArrowRightLeft, Wrench, Link, BarChart3 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@components/ui/DropdownMenu';

interface Props {
  open: boolean;
  coords: { x: number; y: number } | null;
  onSelectTool: (toolType: string) => void;
  onClose: () => void;
  filterDirection?: 'input' | 'output' | undefined; // Filter tools by required socket direction
}

const CATEGORY_LABELS: Record<ToolCategory, string> = {
  favorites: 'Favorites',
  connect: 'Connect',
  compute: 'Compute',
  reshape: 'Reshape',
  combine: 'Combine',
};

const CATEGORY_ICONS: Record<ToolCategory, React.ElementType> = {
  favorites: Star,
  connect: ArrowRightLeft,
  compute: Wrench,
  reshape: BarChart3,
  combine: Link,
};

const CATEGORY_COLORS: Record<ToolCategory, string> = {
  favorites: 'var(--color-favorites)',
  connect: 'var(--color-tool-connect)',
  compute: 'var(--color-tool-compute)',
  reshape: 'var(--color-tool-reshape)',
  combine: 'var(--color-tool-combine)',
};

const CATEGORIES: ToolCategory[] = ['favorites', 'connect', 'compute', 'reshape', 'combine'];

/**
 * The menu that adds a tool at a point on the canvas: from the canvas's right-click
 * menu, or when a wire is dropped on empty space.
 *
 * It is built on the shared Radix dropdown menu, so it works from the keyboard as
 * well as the mouse and touch: arrow keys move between categories and tools, Right
 * or Enter opens a category, Left goes back, Enter adds the tool, Escape closes it,
 * and typing a letter jumps to the item that starts with it.
 */
export const CanvasToolSelectionMenu: React.FC<Props> = ({ open, coords, onSelectTool, onClose, filterDirection }) => {
  const favoriteTools = useUIStore((s) => s.favoriteTools);
  // Where focus was when the menu opened, so closing it puts focus back there.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const isOpen = open && !!coords;
  const contentRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!isOpen) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      if (target && target.isConnected) target.focus({ preventScroll: true });
    };
  }, [isOpen]);

  // Put focus on the first category once the menu is up, so the arrow keys work at once.
  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      contentRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  // Filter tools based on required socket direction
  const filterToolsByDirection = (tools: typeof TOOL_DEFINITIONS) => {
    if (!filterDirection) return tools;
    return tools.filter((tool) => tool.sockets.some((socket) => socket.direction === filterDirection));
  };

  if (!isOpen || !coords) return null;

  const categories = CATEGORIES.map((category) => ({
    category,
    tools: filterToolsByDirection(getToolsByCategory(category, favoriteTools)),
  })).filter((entry) => entry.tools.length > 0);

  return (
    <DropdownMenu
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {/* An invisible anchor at the point the menu was opened from. */}
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          tabIndex={-1}
          style={{ position: 'fixed', left: coords.x, top: coords.y, width: 0, height: 0 }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={contentRef}
        aria-label="Add a tool"
        // Radix labels the menu by its trigger, which here is an empty anchor.
        aria-labelledby={undefined}
        align="start"
        side="bottom"
        sideOffset={0}
        // "nokey" tells React Flow not to treat Delete or Backspace here as deleting tools.
        className="nokey w-44"
        style={{ zIndex: 10000 }}
        // The anchor is about to go away; focus goes back where it was (see above).
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        {categories.map(({ category, tools }) => {
          const CategoryIcon = CATEGORY_ICONS[category];
          return (
            <DropdownMenuSub key={category}>
              <DropdownMenuSubTrigger>
                <CategoryIcon size={16} aria-hidden style={{ flexShrink: 0, color: CATEGORY_COLORS[category] }} />
                <span>{CATEGORY_LABELS[category]}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent
                  aria-label={`${CATEGORY_LABELS[category]} tools`}
                  aria-labelledby={undefined}
                  className="nokey w-48 max-h-[400px] overflow-y-auto"
                  style={{ zIndex: 10001 }}
                >
                  {tools.map((tool) => {
                    const Icon = tool.icon;
                    return (
                      <DropdownMenuItem
                        key={tool.type}
                        textValue={tool.name}
                        // Choosing a tool also closes the menu, which calls onClose.
                        onSelect={() => onSelectTool(tool.type)}
                      >
                        <Icon size={16} aria-hidden style={{ flexShrink: 0, color: CATEGORY_COLORS[tool.category] }} />
                        <span>{tool.name}</span>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
