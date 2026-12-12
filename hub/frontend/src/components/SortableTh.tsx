/** Table header cell that sorts its column when pressed. */

import type { ReactNode } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Th } from "@components/ui";

export type SortDirection = "asc" | "desc";

export interface SortState<K extends string> {
  key: K;
  order: SortDirection;
}

export interface SortableThProps<K extends string> {
  column: K;
  sort: SortState<K>;
  onSort: (next: SortState<K>) => void;
  /** Direction used the first time the column is chosen. */
  firstOrder?: SortDirection;
  className?: string;
  children: ReactNode;
}

export function SortableTh<K extends string>({
  column,
  sort,
  onSort,
  firstOrder = "asc",
  className,
  children,
}: SortableThProps<K>) {
  const active = sort.key === column;
  const Icon = !active ? ArrowUpDown : sort.order === "asc" ? ArrowUp : ArrowDown;
  return (
    <Th
      className={className}
      aria-sort={active ? (sort.order === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() =>
          onSort({
            key: column,
            order: active ? (sort.order === "asc" ? "desc" : "asc") : firstOrder,
          })
        }
        className={clsx(
          "-mx-1 inline-flex items-center gap-1 rounded px-1 uppercase hover:text-ink",
          active && "text-ink-muted"
        )}
      >
        {children}
        <Icon className={clsx("h-3.5 w-3.5", !active && "opacity-60")} aria-hidden="true" />
      </button>
    </Th>
  );
}
