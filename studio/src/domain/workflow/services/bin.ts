/**
 * Bin tool settings shared by its config panel and workflow validation.
 * The rules match the Server's BinTool.
 */
import type { ToolConfig } from '@domain/workflow/entities/workflow';

export type BinMethod = 'equalWidth' | 'quantile' | 'breaks';
export type BinOutput = 'number' | 'label';

export const BIN_METHODS: readonly BinMethod[] = ['equalWidth', 'quantile', 'breaks'];
export const BIN_OUTPUTS: readonly BinOutput[] = ['number', 'label'];
export const BIN_DEFAULT_METHOD: BinMethod = 'equalWidth';
export const BIN_DEFAULT_COUNT = 4;
export const BIN_DEFAULT_OUTPUT: BinOutput = 'number';
export const BIN_DEFAULT_OUTPUT_COLUMN = 'Bin';
/** Most bins: count for equal width and quantile, break points + 1 for breaks. */
export const BIN_MAX_BINS = 1000;

// Missing keys take the default (Studio saves only changed keys); a null is
// kept, as the Server reads it, and refused.
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/**
 * Break points typed as text, separated by commas, semicolons or spaces.
 * Returns the numbers, or the first piece that is not a number.
 */
export function parseBreaks(text: string): { breaks: number[]; invalid?: string } {
  const pieces = text.split(/[\s,;]+/).filter((p) => p !== '');
  const breaks: number[] = [];
  for (const piece of pieces) {
    const value = Number(piece);
    if (!Number.isFinite(value)) return { breaks, invalid: piece };
    breaks.push(value);
  }
  return { breaks };
}

/**
 * Problems with the settings that need no input columns, as sentences.
 * The panel passes ``requireColumn: false``: its column list already asks.
 */
export function binConfigProblems(config: ToolConfig, { requireColumn = true } = {}): string[] {
  const problems: string[] = [];
  const column = config.column;
  if (requireColumn && (typeof column !== 'string' || column.trim() === '')) {
    problems.push('Choose the number column to bin.');
  }

  const method = config.method === undefined ? BIN_DEFAULT_METHOD : config.method;
  if (!BIN_METHODS.includes(method as BinMethod)) {
    problems.push('Method must be equalWidth, quantile or breaks.');
  }

  if (method === 'breaks') {
    const breaks = config.breaks;
    if (!Array.isArray(breaks) || breaks.length === 0) {
      problems.push('Enter at least one break point.');
    } else if (!breaks.every(isFiniteNumber)) {
      problems.push('Break points must be numbers.');
    } else if (breaks.length >= BIN_MAX_BINS) {
      problems.push(`Enter at most ${BIN_MAX_BINS - 1} break points.`);
    } else if (breaks.some((b, i) => i > 0 && !(breaks[i - 1]! < b))) {
      problems.push('Break points must go up from left to right, with no repeats.');
    }
  } else {
    const count = config.count === undefined ? BIN_DEFAULT_COUNT : config.count;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > BIN_MAX_BINS) {
      problems.push(`Number of bins must be a whole number from 1 to ${BIN_MAX_BINS}.`);
    }
    const groupBy: unknown[] = Array.isArray(config.groupBy) ? config.groupBy : [];
    if (typeof column === 'string' && column !== '' && groupBy.includes(column)) {
      problems.push(`${column} is both the column to bin and a group column. Remove it from the groups.`);
    }
  }

  const output = config.output === undefined ? BIN_DEFAULT_OUTPUT : config.output;
  if (!BIN_OUTPUTS.includes(output as BinOutput)) {
    problems.push('Output must be number or label.');
  }

  const name = config.outputColumn === undefined ? BIN_DEFAULT_OUTPUT_COLUMN : config.outputColumn;
  if (typeof name !== 'string' || name.trim() === '') {
    problems.push('Enter a name for the new column.');
  }
  return problems;
}
