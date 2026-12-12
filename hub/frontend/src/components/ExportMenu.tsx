/** "Export" button with CSV and JSON choices. */

import { useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Download, FileJson, FileSpreadsheet } from "lucide-react";
import type { ExportFormat } from "@utils/exportData";
import { Button } from "@components/ui";

export interface ExportMenuProps {
  /** What is exported, for the accessible name, e.g. "executions". */
  noun: string;
  onExport: (format: ExportFormat) => Promise<void>;
  disabled?: boolean;
}

export function ExportMenu({ noun, onExport, disabled }: ExportMenuProps) {
  const [busy, setBusy] = useState(false);
  const run = async (format: ExportFormat) => {
    setBusy(true);
    try {
      await onExport(format);
    } finally {
      setBusy(false);
    }
  };
  const itemClass =
    "flex cursor-pointer items-center gap-2 px-3 py-2 text-sm text-ink-muted outline-none data-[highlighted]:bg-surface-hover data-[highlighted]:text-ink";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          icon={<Download className="h-4 w-4" />}
          loading={busy}
          disabled={disabled || busy}
          aria-label={`Export ${noun}`}
        >
          Export
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-44 overflow-hidden rounded-lg border border-line bg-surface-raised py-1 shadow-lg"
        >
          <DropdownMenu.Item className={itemClass} onSelect={() => void run("csv")}>
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            CSV (spreadsheet)
          </DropdownMenu.Item>
          <DropdownMenu.Item className={itemClass} onSelect={() => void run("json")}>
            <FileJson className="h-4 w-4" aria-hidden="true" />
            JSON
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
