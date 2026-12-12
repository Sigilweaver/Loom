import { SAMPLE_WORKFLOWS, type SampleWorkflow } from "@data/sampleWorkflows";
import { formatShortcut } from "../../utils/shortcuts";

interface EmptyCanvasHintProps {
  /** Number of tools on the active workflow. The hint shows only when zero. */
  toolCount: number;
  /** Load a sample into the empty workflow. Without it no samples are offered. */
  onOpenSample?: (sample: SampleWorkflow) => void;
}

/**
 * Guidance shown over an empty canvas, with sample workflows to start from.
 * Only the sample buttons take the pointer, so the canvas still gets drops.
 */
export function EmptyCanvasHint({ toolCount, onOpenSample }: EmptyCanvasHintProps) {
  if (toolCount > 0) return null;

  return (
    <div
      data-testid="empty-canvas-hint"
      className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none select-none"
    >
      <div className="max-w-sm px-4 text-sm text-center text-theme-text-tertiary">
        <p>
          Drag a tool from the palette to start, or open a workflow ({formatShortcut(["Mod", "O"])})
        </p>
        <p className="mt-2 text-xs">
          Press {formatShortcut(["Mod", "K"])} to find a tool and add it.
        </p>
        {onOpenSample && (
          <div className="mt-4">
            <p id="sample-workflows-label" className="mb-2">
              Or start from a sample. It needs no files.
            </p>
            <ul aria-labelledby="sample-workflows-label" className="flex flex-col gap-2 pointer-events-auto">
              {SAMPLE_WORKFLOWS.map((sample) => (
                <li key={sample.id}>
                  <button
                    type="button"
                    onClick={() => onOpenSample(sample)}
                    className="w-full px-3 py-2 text-left border rounded border-theme-border-secondary bg-theme-surface-elevated hover:bg-theme-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-theme-interactive-accent"
                  >
                    <span className="block font-medium text-theme-text-primary">{sample.name}</span>
                    <span className="block text-xs text-theme-text-secondary">{sample.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
