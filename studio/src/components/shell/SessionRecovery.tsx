import { useEffect, useState } from "react";
import { useUIStore } from "@state/uiStore";
import {
  clearRecovery,
  readRecovery,
  restoreRecovery,
  startRecoveryAutosave,
  type RecoverySnapshot,
} from "@state/tabRecovery";
import { Button } from "../ui/Button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/Dialog";

function formatSavedAt(savedAt: string): string {
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Offers to reopen workflows that had unsaved changes when Studio last
 * closed, then keeps a copy of unsaved work for the next start.
 */
export default function SessionRecovery() {
  const [snapshot, setSnapshot] = useState<RecoverySnapshot | null>(() => readRecovery());
  const [decided, setDecided] = useState(snapshot === null);
  const showNotification = useUIStore((s) => s.showNotification);
  const setSessionRecoveryOpen = useUIStore((s) => s.setSessionRecoveryOpen);
  const asking = snapshot !== null && !decided;

  // Other start-up questions (the Connect to a Server prompt) wait for this one.
  useEffect(() => {
    setSessionRecoveryOpen(asking);
    return () => setSessionRecoveryOpen(false);
  }, [asking, setSessionRecoveryOpen]);

  // Copying only starts once the user has chosen, so the copy from the last
  // session is not overwritten while the question is open.
  useEffect(() => {
    if (!decided) return;
    return startRecoveryAutosave();
  }, [decided]);

  if (!snapshot || decided) return null;

  const count = snapshot.tabs.length;
  const savedAt = formatSavedAt(snapshot.savedAt);

  const restore = () => {
    const skipped = restoreRecovery(snapshot);
    const restored = count - skipped.length;
    if (restored > 0) {
      showNotification(
        restored === 1 ? "Restored 1 unsaved workflow" : `Restored ${restored} unsaved workflows`,
        "success"
      );
    }
    if (skipped.length > 0) {
      showNotification(`Could not restore: ${skipped.join(", ")}`, "error");
    }
    setSnapshot(null);
    setDecided(true);
  };

  const discard = () => {
    clearRecovery();
    setSnapshot(null);
    setDecided(true);
  };

  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="text-base">Restore unsaved work?</DialogTitle>
          <DialogDescription className="text-sm">
            {count === 1
              ? "Studio closed while a workflow had unsaved changes."
              : `Studio closed while ${count} workflows had unsaved changes.`}
            {savedAt ? ` Last copied ${savedAt}.` : ""}
          </DialogDescription>
        </DialogHeader>
        <ul className="px-6 py-2 space-y-1 text-sm text-theme-text-primary" aria-label="Unsaved workflows">
          {snapshot.tabs.map((tab, index) => (
            <li key={`${index}-${tab.name}`} className="truncate">
              {tab.name}
              {tab.filePath ? (
                <span className="ml-2 text-xs text-theme-text-tertiary">{tab.filePath}</span>
              ) : null}
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="secondary" onClick={discard}>
            Discard
          </Button>
          <Button variant="primary" onClick={restore} autoFocus>
            Restore
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
