/** File names for saved workflows. */

/** Turn a workflow name into a filesystem-safe file name (without extension). */
export function buildSafeFileName(name: string): string {
  const base = name || "Workflow";
  const withoutControls = Array.from(base)
    .map((ch) => ((ch.codePointAt(0) ?? 0) >= 0x20 ? ch : "_"))
    .join("");
  let safe = withoutControls.replace(/[<>:"/\\|?*]/g, "_");
  safe = safe
    .replace(/\s+/g, " ")
    .replace(/\s*_\s*/g, "_")
    .trim();
  if (!safe || /^\.+$/.test(safe)) safe = "workflow";
  if (safe.length > 120) safe = safe.slice(0, 120).trim();
  return safe;
}
