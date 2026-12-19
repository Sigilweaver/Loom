import { useCallback, useMemo } from "react";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import {
  ToolConfig,
  Tool,
  Wire,
  WorkflowMeta,
  EmissionMap,
  FieldValue,
} from "@domain/workflow/entities/workflow";
import { useToolConfiguration } from "@hooks/useToolConfiguration";
import { ColumnSchema } from "@api/backend";
import { ConfigSelect } from "@components/primitives/ConfigSelect";
import { ConfigBoolean } from "@components/primitives/ConfigBoolean";
import { Button, IconButton } from "@components/ui/Button";
import { CommonSockets } from "@domain/workflow/constants/socketIds";
import {
  JSON_PARSE_MAX_FIELDS,
  JsonFieldType,
  JsonParseField,
  jsonDefaultName,
  jsonFieldName,
  jsonFieldProblems,
  parseJsonFields,
} from "@domain/workflow/services/jsonParse";
import { getUpstreamState, savedSettings, UpstreamStatus } from "../UpstreamStatus";

const TYPE_OPTIONS: { value: JsonFieldType; label: string }[] = [
  { value: "string", label: "Text" },
  { value: "integer", label: "Whole number" },
  { value: "float", label: "Decimal number" },
  { value: "boolean", label: "True or false" },
  { value: "json", label: "JSON text" },
];

// Only these hold text the Server will parse (matches the Server).
const TEXT_DTYPES = new Set(["String", "Utf8"]);

const FIELD_CLASS =
  "w-full px-2 py-1 text-xs rounded border bg-theme-surface-panel border-theme-border-primary text-theme-text-primary focus:outline-none focus:ring-1 focus:ring-theme-interactive-accent";

interface JSONParseConfigurationProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

export function JSONParseConfiguration({
  config,
  onChange,
  toolId,
  tools,
  wires,
  workflowMeta,
}: JSONParseConfigurationProps) {
  // Unified configuration hook - handles metadata and connections
  const { columns, loading, hasInput, error, errorToolId, refreshMetadata } = useToolConfiguration({
    toolId,
    socketId: CommonSockets.INPUT,
    tools,
    wires,
    workflowMeta,
    config,
    onChange,
  });

  const upstream = {
    toolId,
    hasInput,
    loading,
    error,
    errorToolId,
    columnCount: columns.length,
    onRetry: refreshMetadata,
  };
  const upstreamReady = getUpstreamState(upstream) === "ready";

  const inputColumns: ColumnSchema[] = columns;

  const column = typeof config.column === "string" ? config.column : "";
  const keepOriginal = config.keep_original !== false;
  const fields = useMemo(() => parseJsonFields(config.fields), [config.fields]);

  const update = useCallback(
    (key: string, value: FieldValue | undefined, emitPatch: EmissionMap) => {
      onChange({
        ...config,
        [key]: value,
        _emit: {
          ...config._emit,
          ...emitPatch,
        },
      });
    },
    [config, onChange]
  );

  const setFields = (next: JsonParseField[]) =>
    update("fields", next as unknown as FieldValue, { fields: true });
  const addField = () => setFields([...fields, { path: "", name: "", type: "string" }]);
  const changeField = (index: number, patch: Partial<JsonParseField>) =>
    setFields(fields.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  const removeField = (index: number) => setFields(fields.filter((_, i) => i !== index));

  const columnOptions = useMemo(
    () =>
      inputColumns.map((col) => ({
        value: col.name,
        label: col.name,
        description: col.dtype,
      })),
    [inputColumns]
  );

  const selectedColumn = inputColumns.find((c) => c.name === column);

  // Problems shown before running (the Server refuses the same configs).
  const problems = useMemo(() => {
    const issues: string[] = [];
    if (inputColumns.length > 0 && column !== "") {
      if (!selectedColumn) {
        issues.push(`Column "${column}" is not in the input.`);
      } else if (!TEXT_DTYPES.has(selectedColumn.dtype)) {
        issues.push(
          `${column} is ${selectedColumn.dtype}, not text. Choose a String column, or change its type with a Schema tool first.`
        );
      }
    }
    if (fields.length > 0) issues.push(...jsonFieldProblems(config.fields));
    if (inputColumns.length > 0) {
      const existing = new Set(inputColumns.map((c) => c.name));
      const clashes = [
        ...new Set(fields.map(jsonFieldName).filter((n) => n !== "" && existing.has(n))),
      ];
      if (clashes.length > 0) {
        issues.push(
          `The input already has ${clashes.length === 1 ? "a column" : "columns"} named ${clashes.join(", ")}. Give the ${clashes.length === 1 ? "field" : "fields"} another name.`
        );
      }
    }
    return issues;
  }, [inputColumns, column, selectedColumn, fields, config.fields]);

  const canAdd = fields.length < JSON_PARSE_MAX_FIELDS;

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 p-4 space-y-4 overflow-y-auto">
        {/* Info Section */}
        <div className="p-3 text-sm rounded bg-theme-surface-elevated">
          <h3 className="mb-2 font-semibold text-theme-text-primary">JSON Parse Tool</h3>
          <p className="mb-2 text-theme-text-secondary">
            Pull values out of a text column that holds a JSON object on each
            row, into new columns. Rows with invalid JSON or a missing value get
            an empty (null) value.
          </p>
        </div>

        {/* Column */}
        <UpstreamStatus
          {...upstream}
          saved={savedSettings(
            { label: "JSON column", values: [column] }
          )}
        />

        {upstreamReady && (
          <ConfigSelect
            configKey="column"
            value={column || undefined}
            onChange={(value, emitPatch) => update("column", value ?? "", emitPatch)}
            label="JSON column"
            description="A text (String) column with one JSON object per row."
            options={columnOptions}
            placeholder="Choose a column"
            noOptionsMessage="No columns available from input."
            required
          />
        )}

        {/* Fields */}
        <section className="space-y-2" aria-labelledby={`${toolId}-json-fields`}>
          <h4 id={`${toolId}-json-fields`} className="text-sm font-medium text-theme-text-primary">
            Fields
          </h4>
          <p className="text-xs text-theme-text-tertiary">
            A path is keys separated by dots, such as address.city. A number is
            a position in a list, counted from 0: items.0.price. A value that
            does not fit the type is empty (null).
          </p>
          {fields.map((field, index) => (
            <div key={index} className="flex items-center gap-2">
              <input
                type="text"
                aria-label={`Path for field ${index + 1}`}
                placeholder="address.city"
                className={FIELD_CLASS}
                value={field.path}
                onChange={(e) => changeField(index, { path: e.target.value })}
              />
              <input
                type="text"
                aria-label={`Name for field ${index + 1}`}
                placeholder={jsonDefaultName(field.path) || "Column name"}
                className={FIELD_CLASS}
                value={field.name}
                onChange={(e) => changeField(index, { name: e.target.value })}
              />
              <select
                aria-label={`Type for field ${index + 1}`}
                className={`${FIELD_CLASS} w-36`}
                value={field.type}
                onChange={(e) => changeField(index, { type: e.target.value as JsonFieldType })}
              >
                {TYPE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <IconButton
                label={`Remove field ${index + 1}`}
                variant="danger"
                onClick={() => removeField(index)}
              >
                <Trash2 className="w-3 h-3" />
              </IconButton>
            </div>
          ))}
          <Button onClick={addField} disabled={!canAdd}>
            <Plus className="w-3 h-3" />
            Add field
          </Button>
          {!canAdd && (
            <p className="text-xs text-theme-text-tertiary">
              A JSON Parse tool can pull out at most {JSON_PARSE_MAX_FIELDS} fields.
            </p>
          )}
        </section>

        <ConfigBoolean
          configKey="keep_original"
          value={keepOriginal}
          onChange={(value, emitPatch) => update("keep_original", value ?? true, emitPatch)}
          label="Keep JSON column"
          description="New columns go right after it, or in its place when it is not kept."
          defaultValue={true}
        />

        {problems.length > 0 && (
          <div
            role="alert"
            className="flex items-start gap-2 p-3 text-sm border rounded bg-theme-status-error-bg border-theme-status-error-border"
          >
            <AlertTriangle className="w-4 h-4 text-theme-status-error-text mt-0.5 flex-shrink-0" />
            <ul className="space-y-1 text-theme-status-error-text">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
