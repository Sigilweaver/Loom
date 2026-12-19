import { useMemo, useCallback, useState, useRef, useEffect } from "react";
import {
  useTable,
  tableFeatures,
  rowSortingFeature,
  columnSizingFeature,
  columnResizingFeature,
  createSortedRowModel,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  flexRender,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUp, ArrowDown, ArrowUpDown, BarChart3, Search, X } from "lucide-react";
import { filterRows, formatRows, profileColumn, type CopyFormat } from "./tableData";
import { useUIStore } from "@state/uiStore";

// Sorting plus column sizing/resizing. The sort functions are the ones v8
// picked automatically from the column values (see column.getAutoSortFn).
const tableFeatureSet = tableFeatures({
  rowSortingFeature,
  columnSizingFeature,
  columnResizingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    basic: sortFn_basic,
    datetime: sortFn_datetime,
    text: sortFn_text,
  },
});

type PreviewRow = Record<string, unknown>;
type PreviewColumnDef = ColumnDef<typeof tableFeatureSet, PreviewRow>;

export interface ColumnSchema {
  name: string;
  dtype: string;
  nullable: boolean;
}

// Selection range for cells
interface CellSelection {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

// Max characters to show before truncating
const MAX_STRING_LENGTH = 50;

// Fixed row height for virtualization (matches px-3 py-2 padding + text-xs line height)
const ROW_HEIGHT = 33;

// Format numeric values for display (handles Decimal artifacts)
const formatNumericDisplay = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  const str = String(value);
  
  // Handle scientific notation zeros like "0E-10"
  if (/^-?0E[+-]?\d+$/i.test(str)) {
    return '0';
  }
  
  // Handle trailing zeros like "3327.540000000000" or "9.0000000000000"
  // Only if it looks like a decimal number with excessive trailing zeros
  if (/^-?\d+\.\d*0{4,}$/.test(str)) {
    // Parse and format to remove trailing zeros
    const num = parseFloat(str);
    if (!isNaN(num)) {
      return num.toString();
    }
  }
  
  return str;
};

// Check if a dtype is numeric
const isNumericType = (dtype: string): boolean => {
  const numericTypes = ['Int8', 'Int16', 'Int32', 'Int64', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'Float32', 'Float64', 'Decimal'];
  return numericTypes.some(t => dtype.includes(t));
};

const DataTable = () => {
  const previewState = useUIStore((s) => s.previewState);
  const showNotification = useUIStore((s) => s.showNotification);
  const [sorting, setSorting] = useState<SortingState>([]);
  
  // Cell selection state
  // anchorCell: the fixed point of the selection (where selection started)
  // activeCell: the moving point of the selection (where arrow keys move to)
  const [selection, setSelection] = useState<CellSelection | null>(null);
  const [isSelecting, setIsSelecting] = useState(false);
  const [isSelectingColumns, setIsSelectingColumns] = useState(false);
  const [isSelectingRows, setIsSelectingRows] = useState(false);
  const [anchorCell, setAnchorCell] = useState<{row: number; col: number} | null>(null);
  const [activeCell, setActiveCell] = useState<{row: number; col: number} | null>(null);
  const [anchorCol, setAnchorCol] = useState<number | null>(null);
  const [anchorRow, setAnchorRow] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{x: number; y: number} | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [profiledColumn, setProfiledColumn] = useState<{ name: string; x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const prevSocketKeyRef = useRef<string | null>(null);
  
  // Generate a unique key for the current socket to detect changes
  const currentSocketKey = previewState 
    ? `${previewState.toolId}-${previewState.socketId}-${previewState.socketDirection}`
    : null;
  
  // Clear selection AND sort order when socket changes. Without resetting
  // `sorting`, switching from socket A (sorted by column X) to socket B would
  // briefly render B in A's sort order, even when B does not have column X.
  useEffect(() => {
    if (currentSocketKey !== prevSocketKeyRef.current) {
      setSelection(null);
      setAnchorCell(null);
      setActiveCell(null);
      setAnchorCol(null);
      setAnchorRow(null);
      setIsSelecting(false);
      setIsSelectingColumns(false);
      setIsSelectingRows(false);
      setContextMenu(null);
      setSorting([]);
      setSearchQuery("");
      setProfiledColumn(null);
      prevSocketKeyRef.current = currentSocketKey;
    }
  }, [currentSocketKey]);

  // Clamp the active selection when the underlying data shrinks (same socket
  // returning a smaller result, e.g. after upstream filter changes). Without
  // this, isCellSelected() can return true for rows/columns that no longer
  // exist, leaving phantom highlights and out-of-bounds accesses in copyData.
  // Get column names (excluding row number column)
  const columnNames = useMemo(() => {
    return previewState?.schema?.map(col => col.name) || [];
  }, [previewState?.schema]);
  
  // Rows after the quick search filter; every row index below refers to these.
  const displayData = useMemo(
    () => filterRows(previewState?.data ?? [], columnNames, searchQuery),
    [previewState?.data, columnNames, searchQuery]
  );

  // Profile of the column whose header was clicked, over the filtered rows.
  const columnProfile = useMemo(() => {
    if (!profiledColumn) return null;
    const col = previewState?.schema?.find((c) => c.name === profiledColumn.name);
    return col ? { col, stats: profileColumn(displayData, col) } : null;
  }, [profiledColumn, previewState?.schema, displayData]);

  const dataRowCount = displayData.length;
  const dataColCount = previewState?.schema?.length ?? 0;
  useEffect(() => {
    if (!selection) return;
    if (dataRowCount === 0 || dataColCount === 0) {
      setSelection(null);
      setAnchorCell(null);
      setActiveCell(null);
      return;
    }
    const maxRow = dataRowCount - 1;
    const maxCol = dataColCount - 1;
    const needsClamp =
      selection.startRow > maxRow ||
      selection.endRow > maxRow ||
      selection.startCol > maxCol ||
      selection.endCol > maxCol;
    if (!needsClamp) return;
    setSelection({
      startRow: Math.min(selection.startRow, maxRow),
      startCol: Math.min(selection.startCol, maxCol),
      endRow: Math.min(selection.endRow, maxRow),
      endCol: Math.min(selection.endCol, maxCol),
    });
  }, [dataRowCount, dataColCount, selection]);
  

  // Normalize selection to always have start <= end
  const normalizeSelection = useCallback((sel: CellSelection): CellSelection => {
    return {
      startRow: Math.min(sel.startRow, sel.endRow),
      startCol: Math.min(sel.startCol, sel.endCol),
      endRow: Math.max(sel.startRow, sel.endRow),
      endCol: Math.max(sel.startCol, sel.endCol),
    };
  }, []);
  
  // Check if a cell is within the current selection
  const isCellSelected = useCallback((rowIdx: number, colIdx: number): boolean => {
    if (!selection) return false;
    const norm = normalizeSelection(selection);
    return rowIdx >= norm.startRow && rowIdx <= norm.endRow &&
           colIdx >= norm.startCol && colIdx <= norm.endCol;
  }, [selection, normalizeSelection]);
  
  // Get selection edge info for a cell (for drawing borders)
  const getSelectionEdges = useCallback((rowIdx: number, colIdx: number): {
    top: boolean; bottom: boolean; left: boolean; right: boolean;
  } | null => {
    if (!selection) return null;
    const norm = normalizeSelection(selection);
    if (rowIdx < norm.startRow || rowIdx > norm.endRow ||
        colIdx < norm.startCol || colIdx > norm.endCol) {
      return null;
    }
    return {
      top: rowIdx === norm.startRow,
      bottom: rowIdx === norm.endRow,
      left: colIdx === norm.startCol,
      right: colIdx === norm.endCol,
    };
  }, [selection, normalizeSelection]);
  
  // Copy selection (or all data if no selection) to clipboard as TSV.
  // IMPORTANT: cell selection coordinates are *visual* row indices (the index
  // in the rendered, possibly sorted row list). We therefore have to read
  // through the table's sorted row model rather than `previewState.data`,
  // which is always in original (unsorted) order. The table instance is
  // created later in this component, so we access it via a ref.
  const sortedRowsRef = useRef<{ original: Record<string, unknown> }[]>([]);
  const copyData = useCallback((includeHeaders: boolean, format: CopyFormat = 'tsv') => {
    if (!previewState?.data || columnNames.length === 0) return;

    const sortedRows = sortedRowsRef.current;
    const totalRows = sortedRows.length;

    // If no selection, copy everything (visible row order)
    const norm = selection
      ? normalizeSelection(selection)
      : { startRow: 0, startCol: 0, endRow: totalRows - 1, endCol: columnNames.length - 1 };

    const cols = columnNames.slice(norm.startCol, norm.endCol + 1);
    const rows: Record<string, unknown>[] = [];
    for (let r = norm.startRow; r <= norm.endRow; r++) {
      const row = sortedRows[r]?.original;
      if (row) rows.push(row);
    }
    const text = formatRows(rows, cols, format, includeHeaders);

    navigator.clipboard.writeText(text).then(() => {
      const rowCount = norm.endRow - norm.startRow + 1;
      const colCount = norm.endCol - norm.startCol + 1;
      const label = selection ? `${rowCount} x ${colCount} cells` : 'all data';
      const suffix = format === 'tsv' ? '' : ` as ${format === 'markdown' ? 'Markdown' : format.toUpperCase()}`;
      showNotification(`Copied ${label}${suffix}`, 'success', 1500);
      setContextMenu(null);
    }).catch((err: unknown) => {
      showNotification(`Failed to copy: ${err instanceof Error ? err.message : String(err)}`, 'error', 3000);
    });
  }, [selection, previewState?.data, columnNames, normalizeSelection, showNotification]);
  
  // Handle cell mouse down - start selection
  const handleCellMouseDown = useCallback((
    e: React.MouseEvent,
    rowIdx: number,
    colIdx: number
  ) => {
    // Ignore right clicks for selection start (let context menu handle)
    if (e.button === 2) return;
    
    e.preventDefault();
    setContextMenu(null);
    
    // Focus the container so keyboard shortcuts work
    containerRef.current?.focus();
    
    if (e.shiftKey && anchorCell) {
      // Extend selection from anchor to clicked cell
      setActiveCell({ row: rowIdx, col: colIdx });
      setSelection({
        startRow: anchorCell.row,
        startCol: anchorCell.col,
        endRow: rowIdx,
        endCol: colIdx,
      });
    } else {
      // Start new selection
      setAnchorCell({ row: rowIdx, col: colIdx });
      setActiveCell({ row: rowIdx, col: colIdx });
      setSelection({
        startRow: rowIdx,
        startCol: colIdx,
        endRow: rowIdx,
        endCol: colIdx,
      });
      setIsSelecting(true);
    }
  }, [anchorCell]);
  
  // Handle mouse move during selection
  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    if (!isSelecting || !anchorCell) return;
    
    // Find the cell under the mouse
    const target = e.target as HTMLElement;
    const cell = target.closest('td[data-row][data-col]') as HTMLElement | null;
    if (!cell) return;
    
    const rowIdx = parseInt(cell.dataset.row || '0', 10);
    const colIdx = parseInt(cell.dataset.col || '0', 10);
    
    setActiveCell({ row: rowIdx, col: colIdx });
    setSelection({
      startRow: anchorCell.row,
      startCol: anchorCell.col,
      endRow: rowIdx,
      endCol: colIdx,
    });
  }, [isSelecting, anchorCell]);
  
  // Handle mouse up - end selection
  const handleMouseUp = useCallback(() => {
    setIsSelecting(false);
    setIsSelectingColumns(false);
    setIsSelectingRows(false);
  }, []);
  
  // Handle column header mouse down - start column selection
  const handleColumnHeaderMouseDown = useCallback((
    e: React.MouseEvent,
    colIdx: number
  ) => {
    if (e.button === 2) return; // Ignore right clicks
    e.preventDefault();
    setContextMenu(null);
    
    // Focus the container so keyboard shortcuts work
    containerRef.current?.focus();
    
    const rowCount = displayData.length;
    if (rowCount === 0) return;
    if (e.shiftKey && anchorCol !== null) {
      // Extend to column range
      setSelection({
        startRow: 0,
        startCol: anchorCol,
        endRow: rowCount - 1,
        endCol: colIdx,
      });
    } else {
      setAnchorCol(colIdx);
      setAnchorCell({ row: 0, col: colIdx });
      setSelection({
        startRow: 0,
        startCol: colIdx,
        endRow: rowCount - 1,
        endCol: colIdx,
      });
      setIsSelectingColumns(true);
    }
  }, [displayData.length, anchorCol]);
  
  // Handle column header mouse move during drag
  const handleColumnHeaderMouseMove = useCallback((
    colIdx: number
  ) => {
    if (!isSelectingColumns || anchorCol === null) return;
    
    const rowCount = displayData.length;
    if (rowCount === 0) return;
    setSelection({
      startRow: 0,
      startCol: anchorCol,
      endRow: rowCount - 1,
      endCol: colIdx,
    });
  }, [isSelectingColumns, anchorCol, displayData.length]);
  
  // Handle row number mouse down - start row selection
  const handleRowHeaderMouseDown = useCallback((
    e: React.MouseEvent,
    rowIdx: number
  ) => {
    if (e.button === 2) return; // Ignore right clicks
    e.preventDefault();
    setContextMenu(null);
    
    // Focus the container so keyboard shortcuts work
    containerRef.current?.focus();
    
    const colCount = columnNames.length;
    if (e.shiftKey && anchorRow !== null) {
      // Extend to row range
      setSelection({
        startRow: anchorRow,
        startCol: 0,
        endRow: rowIdx,
        endCol: colCount - 1,
      });
    } else {
      setAnchorRow(rowIdx);
      setAnchorCell({ row: rowIdx, col: 0 });
      setSelection({
        startRow: rowIdx,
        startCol: 0,
        endRow: rowIdx,
        endCol: colCount - 1,
      });
      setIsSelectingRows(true);
    }
  }, [columnNames.length, anchorRow]);
  
  // Handle row header mouse move during drag
  const handleRowHeaderMouseMove = useCallback((
    rowIdx: number
  ) => {
    if (!isSelectingRows || anchorRow === null) return;
    
    const colCount = columnNames.length;
    setSelection({
      startRow: anchorRow,
      startCol: 0,
      endRow: rowIdx,
      endCol: colCount - 1,
    });
  }, [isSelectingRows, anchorRow, columnNames.length]);
  
  // Handle context menu (right-click)
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    
    // If right-clicking on an unselected cell, select it first
    const target = e.target as HTMLElement;
    const cell = target.closest('td[data-row][data-col]') as HTMLElement | null;
    if (cell) {
      const rowIdx = parseInt(cell.dataset.row || '0', 10);
      const colIdx = parseInt(cell.dataset.col || '0', 10);
      
      if (!isCellSelected(rowIdx, colIdx)) {
        setAnchorCell({ row: rowIdx, col: colIdx });
        setSelection({
          startRow: rowIdx,
          startCol: colIdx,
          endRow: rowIdx,
          endCol: colIdx,
        });
      }
    }
    
    setContextMenu({ x: e.clientX, y: e.clientY });
  }, [isCellSelected]);
  
  // Handle keyboard shortcuts
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // Close context menu on any key
    if (contextMenu) {
      setContextMenu(null);
    }
    
    // Escape - clear selection
    if (e.key === 'Escape') {
      setSelection(null);
      setAnchorCell(null);
      setActiveCell(null);
      return;
    }
    
    // Arrow key navigation
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      
      const rowCount = displayData.length;
      const colCount = columnNames.length;
      if (rowCount === 0 || colCount === 0) return;
      
      // For shift+arrow, move from active cell; otherwise from anchor (or 0,0 if none)
      const currentRow = e.shiftKey 
        ? (activeCell?.row ?? anchorCell?.row ?? 0)
        : (anchorCell?.row ?? 0);
      const currentCol = e.shiftKey
        ? (activeCell?.col ?? anchorCell?.col ?? 0)
        : (anchorCell?.col ?? 0);
      
      let newRow = currentRow;
      let newCol = currentCol;
      
      switch (e.key) {
        case 'ArrowUp':
          newRow = Math.max(0, currentRow - 1);
          break;
        case 'ArrowDown':
          newRow = Math.min(rowCount - 1, currentRow + 1);
          break;
        case 'ArrowLeft':
          newCol = Math.max(0, currentCol - 1);
          break;
        case 'ArrowRight':
          newCol = Math.min(colCount - 1, currentCol + 1);
          break;
      }
      
      if (e.shiftKey) {
        // Extend/contract selection from anchor to new active position
        const anchor = anchorCell ?? { row: 0, col: 0 };
        setActiveCell({ row: newRow, col: newCol });
        setSelection({
          startRow: anchor.row,
          startCol: anchor.col,
          endRow: newRow,
          endCol: newCol,
        });
        // Set anchor if not already set
        if (!anchorCell) {
          setAnchorCell({ row: 0, col: 0 });
        }
      } else {
        // Move selection to single cell
        setAnchorCell({ row: newRow, col: newCol });
        setActiveCell({ row: newRow, col: newCol });
        setSelection({
          startRow: newRow,
          startCol: newCol,
          endRow: newRow,
          endCol: newCol,
        });
      }
      return;
    }
    
    // Ctrl+A - select all
    if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
      e.preventDefault();
      if (displayData.length > 0 && columnNames.length > 0) {
        setAnchorCell({ row: 0, col: 0 });
        setSelection({
          startRow: 0,
          startCol: 0,
          endRow: displayData.length - 1,
          endCol: columnNames.length - 1,
        });
      }
      return;
    }
    
    // Ctrl+C - copy with headers (default)
    // Ctrl+Shift+C - copy without headers
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      const includeHeaders = !e.shiftKey;
      copyData(includeHeaders);
      return;
    }
  }, [contextMenu, displayData.length, columnNames.length, copyData, activeCell?.row, activeCell?.col, anchorCell]);
  
  // Close context menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (contextMenu && containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [contextMenu]);

  // Copy value to clipboard (for double-click on single cell)
  const copyToClipboard = useCallback((value: unknown) => {
    const text = value === null || value === undefined ? '' : String(value);
    navigator.clipboard.writeText(text).then(() => {
      showNotification('Copied to clipboard', 'success', 1500);
    }).catch(() => {
      showNotification('Failed to copy', 'error', 1500);
    });
  }, [showNotification]);

  // Create columns definition from schema
  const columns = useMemo<PreviewColumnDef[]>(() => {
    if (!previewState?.schema) return [];

    // Row number column
    const rowNumberColumn: PreviewColumnDef = {
      id: '_rowNum',
      header: () => <span className="text-theme-text-tertiary">#</span>,
      size: 45,
      minSize: 45,
      maxSize: 45,
      enableSorting: false,
      enableResizing: false,
    };

    // Data columns
    const dataColumns = previewState.schema.map((col) => {
      const isNumeric = isNumericType(col.dtype);
      
      return {
        accessorKey: col.name,
        id: col.name,
        header: () => (
          <div className="flex flex-col">
            <div className="font-semibold text-theme-text-primary">{col.name}</div>
            <div className="text-xs font-normal text-theme-text-secondary mt-0.5">
              {col.dtype}
            </div>
          </div>
        ),
        cell: (info: { getValue: () => unknown }) => {
          const value = info.getValue();
          
          // Handle null/undefined
          if (value === null || value === undefined) {
            return <span className="italic text-theme-text-tertiary">null</span>;
          }
          
          // Format numeric values to clean up Decimal artifacts
          const stringValue = isNumeric ? formatNumericDisplay(value) : String(value);
          const isTruncated = stringValue.length > MAX_STRING_LENGTH;
          const displayValue = isTruncated 
            ? stringValue.slice(0, MAX_STRING_LENGTH) + '...' 
            : stringValue;
          
          return (
            <span 
              className={`${isNumeric ? 'font-mono' : ''} ${isTruncated ? 'cursor-help' : 'cursor-copy'}`}
              title={isTruncated ? stringValue : 'Double-click to copy'}
              onDoubleClick={() => copyToClipboard(value)}
            >
              {displayValue}
            </span>
          );
        },
        size: 150,
        minSize: 80,
        maxSize: 500,
        meta: { isNumeric },
      };
    });

    return [rowNumberColumn, ...dataColumns];
  }, [previewState?.schema, copyToClipboard]);

  const table = useTable({
    features: tableFeatureSet,
    data: displayData,
    columns,
    state: {
      sorting,
    },
    onSortingChange: setSorting,
    columnResizeMode: "onChange",
    enableColumnResizing: true,
  });

  // Keep the sorted-rows ref in sync so copyData (defined earlier) can read
  // through the current sort order rather than the unsorted previewState.data.
  const tableRows = table.getRowModel().rows;
  sortedRowsRef.current = tableRows as unknown as {
    original: Record<string, unknown>;
  }[];

  // Only render rows within the visible scroll window, plus overscan - without
  // this, previewing a large result set renders thousands of real <tr>/<td>
  // DOM nodes (each carrying selection-border math) in one synchronous commit
  // and freezes the UI. An earlier attempt at this (see studio/CHANGELOG.md
  // v0.4.0-alpha) was reverted because it froze too; `min-h-0` on the scroll
  // container below (added this time) keeps it from growing to fit content
  // before the virtualizer measures it, which is the most likely explanation
  // for that regression.
  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();

  if (!previewState) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-theme-text-secondary">
        No preview data available. Click a socket on the canvas to preview its data.
      </div>
    );
  }

  if (previewState.loading) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-theme-text-secondary">
        Loading preview...
      </div>
    );
  }

  if (previewState.error) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-theme-notification-error-text">
        Error: {previewState.error}
      </div>
    );
  }

  const { schema, data } = previewState;

  // A result with columns but no rows still shows its columns, so an empty
  // result doesn't look the same as one that has not run.
  if (!schema || schema.length === 0 || !data) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-theme-text-secondary">
        No data available for this socket.
      </div>
    );
  }

  return (
    <div 
      ref={containerRef}
      className="flex flex-col h-full outline-none select-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-theme-border-focus"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onBlur={(e) => {
        // Only clear selection if focus moved outside the container
        if (!containerRef.current?.contains(e.relatedTarget as Node)) {
          setSelection(null);
          setAnchorCell(null);
          setActiveCell(null);
          setContextMenu(null);
        }
      }}
    >
      {/* Header Info */}
      <div className="flex-shrink-0 flex items-center justify-between p-2 mb-2 rounded bg-theme-surface-elevated border border-theme-border-primary">
        <div className="flex items-center gap-3 text-xs text-theme-text-secondary">
          <span>
            {searchQuery.trim() ? (
              <><strong>{displayData.length}</strong> of {data.length} {data.length === 1 ? 'row' : 'rows'}</>
            ) : (
              <><strong>{data.length}</strong> {data.length === 1 ? 'row' : 'rows'}</>
            )} × <strong>{schema.length}</strong> {schema.length === 1 ? 'column' : 'columns'}
          </span>
          {selection && (() => {
            const norm = normalizeSelection(selection);
            const selRows = norm.endRow - norm.startRow + 1;
            const selCols = norm.endCol - norm.startCol + 1;
            return (
              <span className="text-theme-interactive-accent">
                ({selRows} x {selCols} selected)
              </span>
            );
          })()}
        </div>
        <div className="flex items-center gap-2">
          <label className="relative flex items-center">
            <span className="sr-only">Search rows</span>
            <Search className="absolute left-2 w-3.5 h-3.5 text-theme-text-tertiary pointer-events-none" aria-hidden />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSelection(null);
                setAnchorCell(null);
                setActiveCell(null);
              }}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Search rows"
              aria-label="Search rows"
              className="w-40 pl-7 pr-2 py-1 text-xs rounded bg-theme-surface-panel border border-theme-border-primary text-theme-text-primary placeholder:text-theme-text-tertiary focus:outline-none focus:border-theme-border-focus"
            />
          </label>
          <select
            aria-label="Copy as"
            value=""
            onKeyDown={(e) => e.stopPropagation()}
            onChange={(e) => {
              const format = e.target.value as CopyFormat;
              if (format) copyData(true, format);
            }}
            className="px-2 py-1 text-xs rounded bg-theme-surface-panel border border-theme-border-primary text-theme-text-secondary"
          >
            <option value="">Copy as…</option>
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
            <option value="markdown">Markdown</option>
          </select>
          {/* Keyboard shortcuts tooltip */}
          <div className="relative group">
            <button
              className="p-1.5 rounded transition-colors text-theme-text-tertiary hover:text-theme-text-secondary hover:bg-theme-surface-panel"
              title="Keyboard shortcuts"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </button>
            <div className="absolute top-full right-0 mt-1 hidden group-hover:block z-50">
              <div className="bg-theme-surface-elevated border border-theme-border-primary rounded-lg shadow-lg p-3 whitespace-nowrap">
                <div className="text-xs font-medium text-theme-text-primary mb-2">Keyboard Shortcuts</div>
                <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1.5 text-xs">
                  <span className="text-theme-text-secondary">Drag</span>
                  <span className="text-theme-text-tertiary">Select cells</span>
                  <span className="text-theme-text-secondary"><kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Arrow</kbd> keys</span>
                  <span className="text-theme-text-tertiary">Navigate selection</span>
                  <span className="text-theme-text-secondary"><kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Shift</kbd> + Click/<kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Arrow</kbd></span>
                  <span className="text-theme-text-tertiary">Extend selection</span>
                  <span className="text-theme-text-secondary"><kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Ctrl</kbd> + <kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">A</kbd></span>
                  <span className="text-theme-text-tertiary">Select all</span>
                  <span className="text-theme-text-secondary"><kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Ctrl</kbd> + <kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">C</kbd></span>
                  <span className="text-theme-text-tertiary">Copy with headers</span>
                  <span className="text-theme-text-secondary"><kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Ctrl</kbd> + <kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Shift</kbd> + <kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">C</kbd></span>
                  <span className="text-theme-text-tertiary">Copy without headers</span>
                  <span className="text-theme-text-secondary"><kbd className="px-1.5 py-0.5 rounded bg-theme-surface-panel border border-theme-border-secondary font-mono text-[10px]">Esc</kbd></span>
                  <span className="text-theme-text-tertiary">Clear selection</span>
                </div>
              </div>
            </div>
          </div>
          <button
            onClick={() => copyData(true)}
            className="px-2 py-1 text-xs font-medium rounded transition-colors
                       bg-theme-surface-panel border border-theme-border-primary
                       text-theme-text-secondary hover:text-theme-text-primary
                       hover:bg-theme-border-secondary hover:border-theme-border-focus"
            title={selection ? "Copy with headers (Ctrl+C)" : "Copy all with headers (Ctrl+C)"}
          >
            {selection ? 'Copy' : 'Copy All'}
          </button>
          <button
            onClick={() => copyData(false)}
            className="px-2 py-1 text-xs font-medium rounded transition-colors
                       bg-theme-surface-panel border border-theme-border-primary
                       text-theme-text-secondary hover:text-theme-text-primary
                       hover:bg-theme-border-secondary hover:border-theme-border-focus"
            title={selection ? "Copy without headers (Ctrl+Shift+C)" : "Copy all without headers (Ctrl+Shift+C)"}
          >
            {selection ? 'Copy without Headers' : 'Copy All without Headers'}
          </button>
        </div>
      </div>

      {/* Table */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-auto"
        onMouseMove={handleMouseMove}
        onContextMenu={handleContextMenu}
      >
        <table
          className="w-full text-xs border-collapse"
          style={{ width: table.getCenterTotalSize() }}
        >
          <thead className="sticky top-0 z-10">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr
                key={headerGroup.id}
                className="border-b-2 bg-theme-surface-elevated border-theme-border-primary"
              >
                {headerGroup.headers.map((header, headerIdx) => {
                  const isRowNumCol = header.column.id === '_rowNum';
                  // colIdx for data columns (0-indexed, excluding row num column)
                  const colIdx = headerIdx - 1;
                  const isSorted = header.column.getIsSorted();
                  
                  return (
                    <th
                      key={header.id}
                      className={`relative px-3 py-2 text-left border-r group border-theme-border-primary last:border-r-0 ${
                        !isRowNumCol ? 'cursor-cell hover:bg-theme-surface-panel' : ''
                      }`}
                      style={{ width: header.getSize() }}
                      onMouseDown={(e) => {
                        if (!isRowNumCol) {
                          handleColumnHeaderMouseDown(e, colIdx);
                        }
                      }}
                      onMouseEnter={() => {
                        if (!isRowNumCol) {
                          handleColumnHeaderMouseMove(colIdx);
                        }
                      }}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex-1 min-w-0 select-none">
                          {flexRender(header.column.columnDef.header, header.getContext())}
                        </div>
                        {!isRowNumCol && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              const name = header.column.id;
                              setProfiledColumn((cur) =>
                                cur?.name === name ? null : { name, x: rect.left, y: rect.bottom + 4 }
                              );
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className={`flex-shrink-0 p-1 rounded transition-colors ${
                              profiledColumn?.name === header.column.id
                                ? 'text-theme-interactive-accent'
                                : 'text-theme-text-tertiary opacity-0 group-hover:opacity-100 hover:text-theme-text-secondary'
                            } hover:bg-theme-surface-panel`}
                            title="Profile column"
                            aria-label={`Profile column ${header.column.id}`}
                          >
                            <BarChart3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {/* Sort button */}
                        {header.column.getCanSort() && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              header.column.getToggleSortingHandler()?.(e);
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                            className={`flex-shrink-0 p-1 rounded transition-colors ${
                              isSorted 
                                ? 'text-theme-interactive-accent' 
                                : 'text-theme-text-tertiary opacity-0 group-hover:opacity-100 hover:text-theme-text-secondary'
                            } hover:bg-theme-surface-panel`}
                            title={isSorted === 'asc' ? 'Sort descending' : isSorted === 'desc' ? 'Clear sort' : 'Sort ascending'}
                          >
                            {isSorted === 'asc' 
                              ? <ArrowUp className="w-3.5 h-3.5" />
                              : isSorted === 'desc'
                                ? <ArrowDown className="w-3.5 h-3.5" />
                                : <ArrowUpDown className="w-3.5 h-3.5" />
                            }
                          </button>
                        )}
                      </div>
                      {/* Column Resizer */}
                      {header.column.getCanResize() && (
                        <div
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            header.getResizeHandler()(e);
                          }}
                          onTouchStart={header.getResizeHandler()}
                          className={`absolute right-0 top-0 h-full w-1 cursor-col-resize select-none touch-none opacity-0 group-hover:opacity-100 hover:bg-theme-border-focus ${
                            header.column.getIsResizing() ? "bg-theme-border-focus opacity-100" : ""
                          }`}
                        />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody
            style={{
              display: 'block',
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: 'relative',
            }}
          >
            {virtualRows.map((virtualRow) => {
              const rowIdx = virtualRow.index;
              const row = tableRows[rowIdx];
              if (!row) return null;
              return (
              <tr
                key={row.id}
                data-index={rowIdx}
                style={{
                  display: 'flex',
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${ROW_HEIGHT}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                className={`border-b border-theme-border-secondary transition-colors ${
                  rowIdx % 2 === 0 ? "" : "bg-theme-surface-elevated"
                }`}
              >
                {row.getAllCells().map((cell, cellIdx) => {
                  const isNumeric = (cell.column.columnDef.meta as { isNumeric?: boolean })?.isNumeric;
                  const isRowNum = cell.column.id === '_rowNum';
                  // colIdx for data columns (0-indexed, excluding row num column)
                  const colIdx = cellIdx - 1;
                  const isSelected = !isRowNum && isCellSelected(rowIdx, colIdx);
                  const edges = !isRowNum ? getSelectionEdges(rowIdx, colIdx) : null;

                  // Build border classes for selection outline
                  const borderClasses = edges ? [
                    edges.top ? 'border-t-2 border-t-theme-interactive-accent' : '',
                    edges.bottom ? 'border-b-2 border-b-theme-interactive-accent' : '',
                    edges.left ? 'border-l-2 border-l-theme-interactive-accent' : '',
                    edges.right ? 'border-r-2 border-r-theme-interactive-accent' : '',
                  ].filter(Boolean).join(' ') : '';

                  const cellSize = cell.column.getSize();
                  return (
                    <td
                      key={cell.id}
                      data-row={isRowNum ? undefined : rowIdx}
                      data-col={isRowNum ? undefined : colIdx}
                      className={`flex items-center px-3 py-2 text-theme-text-primary ${!edges ? 'border-r border-theme-border-primary last:border-r-0' : ''} ${
                        isNumeric ? 'text-right justify-end' : ''
                      } ${isRowNum ? 'bg-theme-surface-elevated cursor-cell hover:bg-theme-surface-panel border-r border-theme-border-primary' : ''} ${
                        isSelected ? 'bg-theme-interactive-accent/20' : ''
                      } ${!isRowNum ? 'cursor-cell' : ''} ${borderClasses}`}
                      style={{ width: cellSize, minWidth: cellSize, maxWidth: cellSize, flexShrink: 0 }}
                      onMouseDown={(e) => {
                        if (isRowNum) {
                          handleRowHeaderMouseDown(e, rowIdx);
                        } else {
                          handleCellMouseDown(e, rowIdx, colIdx);
                        }
                      }}
                      onMouseEnter={() => {
                        if (isRowNum) {
                          handleRowHeaderMouseMove(rowIdx);
                        }
                      }}
                    >
                      {isRowNum
                        ? <span className="text-theme-text-tertiary select-none">{rowIdx + 1}</span>
                        : flexRender(cell.column.columnDef.cell, cell.getContext())
                      }
                    </td>
                  );
                })}
              </tr>
              );
            })}
          </tbody>
        </table>
        {data.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-theme-text-secondary">
            No rows. The tool ran, and its output is empty.
          </p>
        )}
      </div>
      
      {profiledColumn && (() => {
        if (!columnProfile) return null;
        const { col, stats: p } = columnProfile;
        const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 4 }));
        const maxCount = p.topValues[0]?.count ?? 1;
        return (
          <div
            role="dialog"
            aria-label={`Profile of ${col.name}`}
            className="fixed z-50 w-64 p-3 rounded-lg shadow-lg bg-theme-surface-elevated border border-theme-border-primary text-xs"
            style={{
              left: Math.min(profiledColumn.x, window.innerWidth - 272),
              top: Math.min(profiledColumn.y, window.innerHeight - 280),
            }}
          >
            <div className="flex items-start justify-between mb-2">
              <div>
                <div className="font-semibold text-theme-text-primary">{col.name}</div>
                <div className="text-theme-text-tertiary">{col.dtype} · {p.rowCount.toLocaleString()} rows shown</div>
              </div>
              <button
                onClick={() => setProfiledColumn(null)}
                className="p-0.5 rounded text-theme-text-tertiary hover:text-theme-text-primary"
                aria-label="Close profile"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-theme-text-secondary">
              <dt>Nulls</dt><dd className="text-right font-mono">{p.nullCount.toLocaleString()} ({p.nullPercent.toFixed(1)}%)</dd>
              <dt>Distinct</dt><dd className="text-right font-mono">{p.distinctCount.toLocaleString()}</dd>
              {p.numeric && (<>
                <dt>Min</dt><dd className="text-right font-mono">{fmt(p.numeric.min)}</dd>
                <dt>Max</dt><dd className="text-right font-mono">{fmt(p.numeric.max)}</dd>
                <dt>Mean</dt><dd className="text-right font-mono">{fmt(p.numeric.mean)}</dd>
                <dt>Median</dt><dd className="text-right font-mono">{fmt(p.numeric.median)}</dd>
              </>)}
            </dl>
            {p.topValues.length > 0 && (
              <div className="mt-3">
                <div className="mb-1 font-medium text-theme-text-primary">Top values</div>
                <ul className="space-y-1">
                  {p.topValues.map((tv) => (
                    <li key={tv.value} className="flex items-center gap-2">
                      <span className="w-20 truncate text-theme-text-secondary" title={tv.value}>{tv.value}</span>
                      <span className="flex-1 h-2 rounded bg-theme-surface-panel overflow-hidden">
                        <span className="block h-full bg-theme-interactive-accent" style={{ width: `${(tv.count / maxCount) * 100}%` }} />
                      </span>
                      <span className="w-8 text-right font-mono text-theme-text-tertiary">{tv.count}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        );
      })()}

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 py-1 rounded shadow-lg bg-theme-surface-elevated border border-theme-border-primary"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 180),
            top: Math.min(contextMenu.y, window.innerHeight - 80),
          }}
        >
          <button
            onClick={() => copyData(false)}
            className="w-full px-4 py-2 text-left text-xs hover:bg-theme-surface-panel text-theme-text-primary"
          >
            {selection ? 'Copy' : 'Copy All'}
          </button>
          <button
            onClick={() => copyData(true)}
            className="w-full px-4 py-2 text-left text-xs hover:bg-theme-surface-panel text-theme-text-primary"
          >
            {selection ? 'Copy with Headers' : 'Copy All with Headers'}
          </button>
        </div>
      )}
    </div>
  );
};

export default DataTable;
