/**
 * What changed between two workflow versions in workflow terms: tools added,
 * removed and changed (with each changed setting), connections, containers
 * and edited details.
 */

import type { ReactNode } from "react";
import clsx from "clsx";
import type { FieldChange, StructuralDiff } from "@api";
import { Alert, Badge } from "@components/ui";

/** A setting value as short readable text. */
export function valueText(value: unknown): string {
  if (value === undefined || value === null) return "none";
  if (typeof value === "string") return value === "" ? '""' : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function hasChanges(diff: StructuralDiff): boolean {
  const s = diff.summary;
  return (
    s.tools_added + s.tools_removed + s.tools_modified + s.tools_moved_only + s.connections_added +
      s.connections_removed + s.containers_changed + s.metadata_changed >
    0
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <section className="space-y-2">
      <h4 className="text-sm font-semibold text-ink">
        {title} <span className="font-normal text-ink-subtle">({count})</span>
      </h4>
      {children}
    </section>
  );
}

function ChangeRows({ changes, label }: { changes: readonly FieldChange[]; label: string }) {
  if (changes.length === 0) return null;
  return (
    <table className="w-full table-fixed text-xs" aria-label={label}>
      <thead className="text-left text-ink-subtle">
        <tr>
          <th className="w-1/3 py-1 pr-2 font-medium">Setting</th>
          <th className="py-1 pr-2 font-medium">Before</th>
          <th className="py-1 font-medium">After</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((change) => (
          <tr key={change.path} className="border-t border-line align-top">
            <td className="py-1 pr-2 font-mono break-all text-ink">{change.path}</td>
            <td
              className={clsx(
                "py-1 pr-2 font-mono break-all",
                change.change === "added" ? "text-ink-faint" : "text-danger-ink"
              )}
            >
              {change.change === "added" ? "not set" : valueText(change.before)}
            </td>
            <td
              className={clsx(
                "py-1 font-mono break-all",
                change.change === "removed" ? "text-ink-faint" : "text-success-ink"
              )}
            >
              {change.change === "removed" ? "removed" : valueText(change.after)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function wireText(wire: { from_tool: string; from_socket: string; to_tool: string; to_socket: string }): string {
  const from = wire.from_socket ? `${wire.from_tool}.${wire.from_socket}` : wire.from_tool;
  const to = wire.to_socket ? `${wire.to_tool}.${wire.to_socket}` : wire.to_tool;
  return `${from} to ${to}`;
}

export function StructuredDiffView({ diff }: { diff: StructuralDiff }) {
  if (!hasChanges(diff)) {
    return (
      <Alert tone="info">
        No tools, connections, containers or details changed between these versions.
        {diff.skipped > 0 && ` ${diff.skipped} unreadable ${diff.skipped === 1 ? "entry was" : "entries were"} skipped.`}
      </Alert>
    );
  }
  const changed = diff.tools_modified.filter((t) => t.changes.length > 0 || t.config_changes.length > 0);
  const movedOnly = diff.tools_modified.filter((t) => t.changes.length === 0 && t.config_changes.length === 0);
  const s = diff.summary;

  return (
    <div className="space-y-4">
      <ul className="flex flex-wrap gap-2" aria-label="Summary of changes">
        {s.tools_added > 0 && <li><Badge tone="success">{s.tools_added} tools added</Badge></li>}
        {s.tools_removed > 0 && <li><Badge tone="danger">{s.tools_removed} tools removed</Badge></li>}
        {s.tools_modified > 0 && <li><Badge tone="warning">{s.tools_modified} tools changed</Badge></li>}
        {s.tools_moved_only > 0 && <li><Badge>{s.tools_moved_only} tools moved</Badge></li>}
        {s.connections_added + s.connections_removed > 0 && (
          <li>
            <Badge tone="info">
              {s.connections_added} connections added, {s.connections_removed} removed
            </Badge>
          </li>
        )}
        {s.containers_changed > 0 && <li><Badge>{s.containers_changed} containers changed</Badge></li>}
      </ul>

      <Section title="Tools added" count={diff.tools_added.length}>
        <ul className="space-y-1 text-sm">
          {diff.tools_added.map((tool) => (
            <li key={tool.id} className="text-success-ink">
              {tool.type} <span className="font-mono text-xs">{tool.id}</span>
              {tool.comment && <span className="text-ink-muted"> ({tool.comment})</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Tools removed" count={diff.tools_removed.length}>
        <ul className="space-y-1 text-sm">
          {diff.tools_removed.map((tool) => (
            <li key={tool.id} className="text-danger-ink">
              {tool.type} <span className="font-mono text-xs">{tool.id}</span>
              {tool.comment && <span className="text-ink-muted"> ({tool.comment})</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Tools changed" count={changed.length}>
        <ul className="space-y-3">
          {changed.map((tool) => (
            <li key={tool.id} className="rounded-lg border border-line p-3">
              <p className="text-sm font-medium text-ink">
                {tool.type} <span className="font-mono text-xs text-ink-subtle">{tool.id}</span>
                {tool.moved && <span className="ml-2 text-xs font-normal text-ink-subtle">also moved</span>}
              </p>
              <ChangeRows changes={tool.changes} label={`Tool changes for ${tool.id}`} />
              <ChangeRows changes={tool.config_changes} label={`Setting changes for ${tool.id}`} />
              {tool.more_config_changes > 0 && (
                <p className="mt-1 text-xs text-ink-subtle">
                  and {tool.more_config_changes} more setting changes; see the file changes for all of them.
                </p>
              )}
            </li>
          ))}
        </ul>
      </Section>

      {movedOnly.length > 0 && (
        <p className="text-xs text-ink-subtle">
          Moved on the canvas only: {movedOnly.map((t) => `${t.type} ${t.id}`).join(", ")}.
        </p>
      )}

      <Section title="Connections added" count={diff.connections_added.length}>
        <ul className="space-y-1 font-mono text-xs text-success-ink">
          {diff.connections_added.map((wire) => (
            <li key={wireText(wire)}>{wireText(wire)}</li>
          ))}
        </ul>
      </Section>

      <Section title="Connections removed" count={diff.connections_removed.length}>
        <ul className="space-y-1 font-mono text-xs text-danger-ink">
          {diff.connections_removed.map((wire) => (
            <li key={wireText(wire)}>{wireText(wire)}</li>
          ))}
        </ul>
      </Section>

      <Section title="Containers" count={s.containers_changed}>
        <ul className="space-y-1 text-sm">
          {diff.containers_added.map((box) => (
            <li key={`a-${box.id}`} className="text-success-ink">
              Added {box.title || box.id}
            </li>
          ))}
          {diff.containers_removed.map((box) => (
            <li key={`r-${box.id}`} className="text-danger-ink">
              Removed {box.title || box.id}
            </li>
          ))}
          {diff.containers_modified.map((box) => (
            <li key={`m-${box.id}`} className="text-ink">
              Changed {box.title || box.id}
              {box.tools_added.length > 0 && `: added ${box.tools_added.join(", ")}`}
              {box.tools_removed.length > 0 && `; took out ${box.tools_removed.join(", ")}`}
              <ChangeRows changes={box.changes} label={`Container changes for ${box.id}`} />
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Workflow details" count={diff.metadata_changes.length}>
        <ChangeRows changes={diff.metadata_changes} label="Workflow detail changes" />
      </Section>

      {diff.skipped > 0 && (
        <p className="text-xs text-ink-subtle">
          {diff.skipped} unreadable {diff.skipped === 1 ? "entry was" : "entries were"} skipped; the file changes
          show them.
        </p>
      )}
    </div>
  );
}
