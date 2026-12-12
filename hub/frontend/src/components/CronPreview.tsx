/**
 * What a cron expression means and when it runs next.
 *
 * Run times are worked out in the schedule's time zone, then shown in the
 * viewer's own time zone, with the schedule's local time beside them when the
 * two differ.
 */

import { useMemo } from "react";
import { CalendarClock } from "lucide-react";
import { describeCronFields, isKnownTimeZone, nextCronRuns, parseCronExpression } from "@utils/cronSchedule";

export interface CronPreviewProps {
  expression: string;
  timeZone: string;
  /** ISO time before which the schedule does not run. */
  startAt?: string | null;
  count?: number;
  /** Fixed "now", for tests. */
  now?: Date;
  /** The viewer's time zone; defaults to the browser's. */
  viewerTimeZone?: string;
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function formatIn(date: Date, timeZone: string, withZone: boolean): string {
  return date.toLocaleString(undefined, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(withZone ? { timeZoneName: "short" } : {}),
  });
}

export function CronPreview({
  expression,
  timeZone,
  startAt,
  count = 5,
  now,
  viewerTimeZone,
}: CronPreviewProps) {
  const viewer = viewerTimeZone ?? browserTimeZone();
  const preview = useMemo(() => {
    const parsed = parseCronExpression(expression);
    if (!parsed.ok) return { error: parsed.error } as const;
    if (!isKnownTimeZone(timeZone)) {
      return { error: `This browser does not know the time zone ${timeZone}.` } as const;
    }
    const start = startAt ? new Date(startAt) : null;
    return {
      description: describeCronFields(parsed.fields),
      runs: nextCronRuns(parsed.fields, {
        timeZone,
        from: now ?? new Date(),
        count,
        startAt: start && !Number.isNaN(start.getTime()) ? start : null,
      }),
    } as const;
  }, [expression, timeZone, startAt, count, now]);

  const sameZone = viewer === timeZone;

  return (
    <section
      aria-label="Schedule preview"
      className="rounded-lg border border-line bg-surface-sunken p-3 text-sm"
    >
      {"error" in preview ? (
        <p role="alert" className="text-danger-ink">
          {preview.error}
        </p>
      ) : (
        <>
          <p className="flex items-center gap-2 font-medium text-ink" aria-live="polite">
            <CalendarClock className="h-4 w-4 shrink-0 text-ink-subtle" aria-hidden="true" />
            {preview.description}
            {!sameZone && <span className="font-normal text-ink-subtle">({timeZone})</span>}
          </p>
          {preview.runs.length === 0 ? (
            <p className="mt-2 text-ink-muted">This schedule has no upcoming runs.</p>
          ) : (
            <>
              <p className="mt-3 text-xs font-medium tracking-wide text-ink-subtle uppercase">
                Next {preview.runs.length === 1 ? "run" : `${preview.runs.length} runs`}, your time
              </p>
              <ol className="mt-1 space-y-1">
                {preview.runs.map((run) => (
                  <li key={run.getTime()} className="flex flex-wrap justify-between gap-x-3 tabular-nums">
                    <time dateTime={run.toISOString()} className="text-ink">
                      {formatIn(run, viewer, true)}
                    </time>
                    {!sameZone && (
                      <span className="text-ink-subtle">{formatIn(run, timeZone, true)}</span>
                    )}
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </section>
  );
}
