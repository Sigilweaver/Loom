import { useCallback, useMemo, type ClipboardEvent } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import type { ToolConfig } from "@domain/workflow/entities/workflow";
import { Button, IconButton } from "@components/ui/Button";
import {
  TEXT_INPUT_COLUMN_TYPES,
  TEXT_INPUT_MAX_COLUMNS,
  TEXT_INPUT_MAX_ROWS,
  cellProblem,
  readColumns,
  readRows,
  rowsValue,
  textInputProblems,
  type TextInputColumn,
  type TextInputColumnType,
} from "@domain/workflow/services/textInput";

const FIELD_CLASS =
  "w-full min-w-[6rem] px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";
const BAD_FIELD_CLASS = "border-theme-status-error-border";

const TYPE_LABELS: Record<TextInputColumnType, string> = {
  String: "Text",
  Int64: "Whole number",
  Float64: "Decimal number",
  Boolean: "True or false",
  Date: "Date (YYYY-MM-DD)",
};

/** Problems listed under the table; the rest are counted. */
const SHOWN_PROBLEMS = 8;

/** Split pasted spreadsheet text into rows of cells (tab separated). */
export function parsePastedTable(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => line.split("\t"));
}

/** A column name not used yet, like Column3. */
function freeColumnName(columns: TextInputColumn[]): string {
  const used = new Set(columns.map((c) => c.name));
  let n = columns.length + 1;
  while (used.has(`Column${n}`)) n++;
  return `Column${n}`;
}

interface TextInputConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
}

export function TextInputConfiguration({ config, onChange }: TextInputConfigurationProps) {
  const columns = useMemo(() => readColumns(config), [config]);
  const rows = useMemo(() => readRows(config, columns.length), [config, columns.length]);
  const problems = useMemo(() => textInputProblems(config), [config]);

  // Both keys are saved on any change, so the table is never left to defaults.
  const save = useCallback(
    (nextColumns: TextInputColumn[], nextRows: string[][]) => {
      onChange({
        ...config,
        columns: nextColumns.map((c) => ({ name: c.name, type: c.type })),
        rows: rowsValue(nextRows),
        _emit: { ...config._emit, columns: true, rows: true },
      });
    },
    [config, onChange]
  );

  const setCell = (r: number, c: number, value: string) =>
    save(columns, rows.map((row, i) => (i === r ? row.map((v, j) => (j === c ? value : v)) : row)));

  const setColumn = (c: number, patch: Partial<TextInputColumn>) =>
    save(columns.map((col, j) => (j === c ? { ...col, ...patch } : col)), rows);

  const addRow = () => save(columns, [...rows, columns.map(() => "")]);
  const removeRow = (r: number) => save(columns, rows.filter((_, i) => i !== r));
  const addColumn = () =>
    save([...columns, { name: freeColumnName(columns), type: "String" }], rows.map((row) => [...row, ""]));
  const removeColumn = (c: number) =>
    save(columns.filter((_, j) => j !== c), rows.map((row) => row.filter((_, j) => j !== c)));

  /**
   * Pasting several cells (copied from a spreadsheet) fills the grid from the
   * cell pasted into, adding rows and columns as needed up to the limits.
   */
  const pasteIntoCells = (event: ClipboardEvent<HTMLInputElement>, r: number, c: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return; // A single value: normal paste
    event.preventDefault();
    const pasted = parsePastedTable(text);
    const width = Math.min(
      TEXT_INPUT_MAX_COLUMNS,
      Math.max(columns.length, c + Math.max(...pasted.map((line) => line.length)))
    );
    const height = Math.min(TEXT_INPUT_MAX_ROWS, Math.max(rows.length, r + pasted.length));
    const nextColumns = [...columns];
    while (nextColumns.length < width) {
      nextColumns.push({ name: freeColumnName(nextColumns), type: "String" });
    }
    const nextRows = Array.from({ length: height }, (_, i) =>
      Array.from({ length: width }, (_, j) => rows[i]?.[j] ?? "")
    );
    pasted.forEach((line, i) => {
      line.forEach((value, j) => {
        const row = nextRows[r + i];
        if (row && c + j < width) row[c + j] = value;
      });
    });
    save(nextColumns, nextRows);
  };

  /** Pasting tab-separated names into a column name fills the names to its right. */
  const pasteIntoNames = (event: ClipboardEvent<HTMLInputElement>, c: number) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.includes("\t")) return;
    event.preventDefault();
    const names = (parsePastedTable(text)[0] ?? []).map((n) => n.trim());
    const width = Math.min(TEXT_INPUT_MAX_COLUMNS, Math.max(columns.length, c + names.length));
    const nextColumns = Array.from(
      { length: width },
      (_, j): TextInputColumn => columns[j] ?? { name: "", type: "String" }
    );
    names.forEach((name, j) => {
      const column = nextColumns[c + j];
      if (column) nextColumns[c + j] = { ...column, name };
    });
    const filled = nextColumns.map((col, j) => (col.name ? col : { ...col, name: `Column${j + 1}` }));
    save(filled, rows.map((row) => Array.from({ length: width }, (_, j) => row[j] ?? "")));
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">Text Input Tool</h3>
          <p className="text-theme-text-secondary">
            Type a small table into the workflow, such as a lookup list or test
            rows. It needs no file. An empty cell is null.
          </p>
        </div>

        <div className="overflow-x-auto border rounded border-theme-border-secondary">
          <table className="text-xs border-collapse" aria-label="Text Input table">
            <thead>
              <tr className="bg-theme-surface-elevated">
                <th scope="col" className="w-8 px-1 text-theme-text-tertiary">
                  <span className="sr-only">Row</span>
                </th>
                {columns.map((column, c) => (
                  <th key={c} scope="col" className="p-1 align-top font-normal">
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        aria-label={`Column ${c + 1} name`}
                        className={FIELD_CLASS}
                        value={column.name}
                        onChange={(e) => setColumn(c, { name: e.target.value })}
                        onPaste={(e) => pasteIntoNames(e, c)}
                      />
                      <IconButton
                        label={`Remove column ${column.name || c + 1}`}
                        variant="danger"
                        onClick={() => removeColumn(c)}
                        disabled={columns.length === 1}
                      >
                        <Trash2 className="w-3 h-3" />
                      </IconButton>
                    </div>
                    <select
                      aria-label={`Column ${c + 1} type`}
                      className={`${FIELD_CLASS} mt-1 cursor-pointer`}
                      value={column.type}
                      onChange={(e) => setColumn(c, { type: e.target.value as TextInputColumnType })}
                    >
                      {TEXT_INPUT_COLUMN_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {TYPE_LABELS[type]}
                        </option>
                      ))}
                    </select>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r} className="border-t border-theme-border-secondary">
                  <th scope="row" className="px-1 text-right font-normal text-theme-text-tertiary">
                    <div className="flex items-center justify-end gap-1">
                      {r + 1}
                      <IconButton label={`Remove row ${r + 1}`} variant="danger" onClick={() => removeRow(r)}>
                        <Trash2 className="w-3 h-3" />
                      </IconButton>
                    </div>
                  </th>
                  {row.map((value, c) => {
                    const column = columns[c];
                    const problem = column ? cellProblem(value, column.type) : null;
                    return (
                      <td key={c} className="p-1">
                        <input
                          type="text"
                          aria-label={`Row ${r + 1}, ${column?.name || `column ${c + 1}`}`}
                          aria-invalid={problem ? true : undefined}
                          title={problem ? `'${value}' ${problem}` : undefined}
                          className={problem ? `${FIELD_CLASS} ${BAD_FIELD_CLASS}` : FIELD_CLASS}
                          value={value}
                          onChange={(e) => setCell(r, c, e.target.value)}
                          onPaste={(e) => pasteIntoCells(e, r, c)}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={addRow} disabled={rows.length >= TEXT_INPUT_MAX_ROWS}>
            <Plus className="w-3.5 h-3.5" />
            Add row
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={addColumn}
            disabled={columns.length >= TEXT_INPUT_MAX_COLUMNS}
          >
            <Plus className="w-3.5 h-3.5" />
            Add column
          </Button>
        </div>
        <p className="text-xs text-theme-text-tertiary">
          You can paste cells copied from a spreadsheet into any cell, or a row
          of names into a column name. Up to {TEXT_INPUT_MAX_ROWS} rows and{" "}
          {TEXT_INPUT_MAX_COLUMNS} columns.
        </p>

        {problems.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 text-sm border rounded bg-theme-status-error-bg border-theme-status-error-border"
          >
            <AlertTriangle className="w-4 h-4 text-theme-status-error-text mt-0.5 flex-shrink-0" />
            <ul className="space-y-1 text-theme-status-error-text">
              {problems.slice(0, SHOWN_PROBLEMS).map((p, i) => (
                <li key={i}>{p}</li>
              ))}
              {problems.length > SHOWN_PROBLEMS && (
                <li>{problems.length - SHOWN_PROBLEMS} more problems.</li>
              )}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
