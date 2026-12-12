/**
 * JSON Parse: pull fields out of a column of JSON text.
 *
 * These checks match the Server's JSONParseTool (json_parse.py and the path
 * rules in expr_builder.py), so Studio can show the same problems before a
 * run: the same path rules, limits, types and default names.
 */

export const JSON_FIELD_TYPES = ["string", "integer", "float", "boolean", "json"] as const;
export type JsonFieldType = (typeof JSON_FIELD_TYPES)[number];

export interface JsonParseField {
  path: string;
  name: string;
  type: JsonFieldType;
}

export const JSON_PARSE_MAX_FIELDS = 200;
export const JSON_PATH_MAX_LENGTH = 500;
export const JSON_INDEX_MAX_DIGITS = 9;

const SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const INDEX_RE = /^[0-9]+$/;

const isFieldType = (value: unknown): value is JsonFieldType =>
  typeof value === "string" && (JSON_FIELD_TYPES as readonly string[]).includes(value);

/** Why a dotted field path is not valid, or null when it is. */
export function jsonPathError(path: unknown): string | null {
  if (typeof path !== "string" || path === "") return "enter a field path, such as address.city";
  if (path.length > JSON_PATH_MAX_LENGTH) {
    return `the path is longer than ${JSON_PATH_MAX_LENGTH} characters`;
  }
  for (const segment of path.split(".")) {
    if (segment === "") {
      return `'${path}' has an empty part. Separate keys with single dots, with no dot at the start or end`;
    }
    if (!SEGMENT_RE.test(segment)) {
      return `'${path}' can only use letters, digits, underscores, hyphens and dots (for example items.0.price)`;
    }
    if (INDEX_RE.test(segment) && segment.length > JSON_INDEX_MAX_DIGITS) {
      return `'${path}' has an array index longer than ${JSON_INDEX_MAX_DIGITS} digits`;
    }
  }
  return null;
}

/** The column name for a field with no name: the path with dots as underscores. */
export function jsonDefaultName(path: string): string {
  return path.split(".").join("_");
}

/** The output name of a field: its name, or the default from its path. */
export function jsonFieldName(field: { path: string; name: string }): string {
  return field.name !== "" ? field.name : jsonDefaultName(field.path);
}

/** Read the fields list from a config, tolerating partial or odd entries. */
export function parseJsonFields(value: unknown): JsonParseField[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    const record =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    return {
      path: typeof record.path === "string" ? record.path : "",
      name: typeof record.name === "string" ? record.name : "",
      type: isFieldType(record.type) ? record.type : "string",
    };
  });
}

/**
 * Problems with the fields that need no input schema, as sentences. Matches
 * the Server's validate_config; the type is read raw so an unknown one shows.
 */
export function jsonFieldProblems(rawFields: unknown): string[] {
  const problems: string[] = [];
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    return ["Add at least one field to pull out."];
  }
  if (rawFields.length > JSON_PARSE_MAX_FIELDS) {
    return [
      `A JSON Parse tool can pull out at most ${JSON_PARSE_MAX_FIELDS} fields, got ${rawFields.length}. Split them over several JSON Parse tools.`,
    ];
  }
  const fields = parseJsonFields(rawFields);
  const names: string[] = [];
  rawFields.forEach((raw, i) => {
    const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const where = `Field ${i + 1}`;
    const pathError = jsonPathError(record.path);
    if (pathError) problems.push(`${where}: ${pathError}.`);
    const field = fields[i]!;
    if (field.name !== "" && field.name.trim() === "") {
      problems.push(`${where}: the name cannot be only spaces.`);
    }
    if (record.type !== undefined && !isFieldType(record.type)) {
      problems.push(`${where}: choose a type (${JSON_FIELD_TYPES.join(", ")}).`);
    }
    names.push(jsonFieldName(field));
  });
  const duplicates = [...new Set(names.filter((n, i) => n !== "" && names.indexOf(n) !== i))];
  for (const name of duplicates) {
    problems.push(`More than one field would be named "${name}". Give each field its own name.`);
  }
  return problems;
}
