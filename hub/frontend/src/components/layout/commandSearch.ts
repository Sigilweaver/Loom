/** Ranking for the navigation palette: whole words first, then prefixes, then loose matches. */

export interface Command {
  id: string;
  label: string;
  /** Group heading, e.g. "Monitor" or "Theme". */
  group: string;
  /** Extra words that should find this command. */
  keywords?: string[];
  run: () => void;
}

/** A score for how well `query` matches `text`, or null for no match. Higher is better. */
export function matchScore(text: string, query: string): number | null {
  const haystack = text.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  if (haystack === needle) return 100;
  if (haystack.startsWith(needle)) return 80;
  if (haystack.split(/[\s/-]+/).some((word) => word.startsWith(needle))) return 60;
  if (haystack.includes(needle)) return 40;
  // Letters in order, e.g. "gg" for "Grant Groups".
  let position = 0;
  for (const char of needle) {
    if (char === " ") continue;
    position = haystack.indexOf(char, position);
    if (position === -1) return null;
    position += 1;
  }
  return 10;
}

export function filterCommands(commands: readonly Command[], query: string): Command[] {
  if (!query.trim()) return [...commands];
  return commands
    .map((command, index) => {
      const scores = [command.label, command.group, ...(command.keywords ?? [])]
        .map((text, i) => {
          const score = matchScore(text, query);
          // A match on the label counts for more than one on the group or keywords.
          return score === null ? null : i === 0 ? score + 5 : score;
        })
        .filter((score): score is number => score !== null);
      return { command, index, score: scores.length ? Math.max(...scores) : null };
    })
    .filter((entry): entry is { command: Command; index: number; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.command);
}
