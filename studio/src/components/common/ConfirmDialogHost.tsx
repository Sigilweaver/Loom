import { useConfirmStore } from "@state/confirmStore";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@components/ui/Dialog";
import { Button } from "@components/ui/Button";

/**
 * Shows the question asked with `confirmAction` (see state/confirmStore).
 * Mount it once, near the root of the app.
 */
export default function ConfirmDialogHost() {
  const pending = useConfirmStore((s) => s.pending);
  const answer = useConfirmStore((s) => s.answer);

  return (
    <Dialog
      open={!!pending}
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
    >
      {pending && (
        <DialogContent key={pending.id} showCloseButton={false} role="alertdialog">
          <DialogHeader>
            <DialogTitle className="text-base">{pending.title}</DialogTitle>
            {pending.message ? (
              <DialogDescription className="text-sm">{pending.message}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">{pending.title}</DialogDescription>
            )}
          </DialogHeader>
          <DialogFooter>
            {/* Cancel gets focus first, so Enter alone never confirms a destructive step. */}
            <Button variant="secondary" onClick={() => answer(false)} autoFocus>
              {pending.cancelLabel ?? "Cancel"}
            </Button>
            <Button variant={pending.destructive ? "danger" : "primary"} onClick={() => answer(true)}>
              {pending.confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
