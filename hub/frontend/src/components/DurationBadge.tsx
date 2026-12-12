/**
 * Run duration with a comparison to the workflow's typical run time, and a
 * small daily trend chart. Colors always come with text, never alone.
 */

import { useId } from "react";
import { Gauge, TrendingDown, TrendingUp, Turtle, Zap } from "lucide-react";
import { formatDuration } from "@utils/format";
import {
  classifyDuration,
  trendChange,
  type DailyDuration,
  type DurationTone,
} from "@utils/durations";
import { Badge, type Tone } from "@components/ui";

const TONE: Record<DurationTone, { tone: Tone; label: string }> = {
  fast: { tone: "success", label: "Fast" },
  typical: { tone: "neutral", label: "Typical" },
  slow: { tone: "warning", label: "Slow" },
  unknown: { tone: "neutral", label: "" },
};

export interface DurationBadgeProps {
  seconds: number | null | undefined;
  typical?: { median: number; count: number };
  className?: string;
}

/** Duration pill, labelled fast or slow when it differs from the workflow's median. */
export function DurationBadge({ seconds, typical, className }: DurationBadgeProps) {
  if (seconds === null || seconds === undefined) return null;
  const { tone, ratio } = classifyDuration(seconds, typical);
  const style = TONE[tone];
  const icon =
    tone === "slow" ? (
      <Turtle className="h-3 w-3" aria-hidden="true" />
    ) : tone === "fast" ? (
      <Zap className="h-3 w-3" aria-hidden="true" />
    ) : (
      <Gauge className="h-3 w-3" aria-hidden="true" />
    );
  const title =
    typical && ratio !== null
      ? `${formatDuration(seconds)}, typical run ${formatDuration(typical.median)} (median of ${typical.count})`
      : `Took ${formatDuration(seconds)}`;
  return (
    <Badge tone={style.tone} icon={icon} title={title} className={className}>
      {formatDuration(seconds)}
      {style.label && tone !== "typical" && <span>, {style.label.toLowerCase()}</span>}
    </Badge>
  );
}

export interface DurationTrendProps {
  series: readonly DailyDuration[];
  className?: string;
}

/** Sparkline of the daily median run time, with a text summary of the trend. */
export function DurationTrend({ series, className }: DurationTrendProps) {
  const titleId = useId();
  const points = series
    .map((point, index) => ({ index, value: point.median }))
    .filter((point): point is { index: number; value: number } => point.value !== null);
  const change = trendChange(series);
  const totalRuns = series.reduce((sum, point) => sum + point.runs, 0);

  if (points.length === 0) {
    return <p className={className ?? "text-sm text-ink-subtle"}>No completed runs in this period.</p>;
  }

  const width = 240;
  const height = 48;
  const max = Math.max(...points.map((p) => p.value));
  const step = series.length > 1 ? width / (series.length - 1) : 0;
  const y = (value: number) => (max > 0 ? height - 4 - (value / max) * (height - 8) : height / 2);
  const path = points
    .map((point, i) => `${i === 0 ? "M" : "L"}${(point.index * step).toFixed(1)},${y(point.value).toFixed(1)}`)
    .join(" ");
  const latest = points[points.length - 1] as { index: number; value: number };

  let summary = "Not enough days with runs to show a trend yet.";
  let TrendIcon: typeof TrendingUp | null = null;
  if (change !== null) {
    const percent = Math.round(Math.abs(change) * 100);
    if (percent < 5) summary = "Run times are steady.";
    else if (change > 0) {
      summary = `Runs are ${percent}% slower than earlier in the period.`;
      TrendIcon = TrendingUp;
    } else {
      summary = `Runs are ${percent}% faster than earlier in the period.`;
      TrendIcon = TrendingDown;
    }
  }

  return (
    <figure className={className}>
      <svg
        viewBox={`-2 0 ${width + 4} ${height}`}
        className="h-12 w-full text-brand-600"
        role="img"
        aria-labelledby={titleId}
        preserveAspectRatio="none"
      >
        <title id={titleId}>
          {`Median run time per day over ${series.length} days, latest ${formatDuration(latest.value)}`}
        </title>
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        {points.map((point) => (
          <circle
            key={point.index}
            cx={point.index * step}
            cy={y(point.value)}
            r={2}
            fill="currentColor"
          />
        ))}
      </svg>
      <figcaption className="mt-2 flex items-center gap-1.5 text-xs text-ink-muted">
        {TrendIcon && <TrendIcon className="h-3.5 w-3.5" aria-hidden="true" />}
        <span>
          {summary} Latest daily median {formatDuration(latest.value)}, {totalRuns} completed{" "}
          {totalRuns === 1 ? "run" : "runs"}.
        </span>
      </figcaption>
    </figure>
  );
}
