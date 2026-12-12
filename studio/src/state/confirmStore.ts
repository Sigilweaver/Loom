import { create } from "zustand";

/**
 * Studio's one way to ask "are you sure?". A caller awaits `confirm(...)`; the
 * question shows in the in-app dialog (ConfirmDialogHost, mounted once in App)
 * and the promise resolves true for the confirm button, false for Cancel,
 * Escape or a click outside.
 *
 * Only one question shows at a time. Asking a new one while another is open
 * answers the old one with false, as if it had been cancelled.
 */
export interface ConfirmOptions {
  title: string;
  /** One or two sentences under the title. */
  message?: string;
  /** Text of the confirm button, e.g. "Close without saving". */
  confirmLabel: string;
  /** Text of the cancel button. Defaults to "Cancel". */
  cancelLabel?: string;
  /** Show the confirm button as destructive (red). */
  destructive?: boolean;
}

interface PendingConfirm extends ConfirmOptions {
  id: number;
  resolve: (confirmed: boolean) => void;
}

interface ConfirmState {
  pending: PendingConfirm | null;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  answer: (confirmed: boolean) => void;
}

let nextId = 1;

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  pending: null,
  confirm: (options) =>
    new Promise<boolean>((resolve) => {
      get().pending?.resolve(false);
      set({ pending: { ...options, id: nextId++, resolve } });
    }),
  answer: (confirmed) => {
    const pending = get().pending;
    if (!pending) return;
    set({ pending: null });
    pending.resolve(confirmed);
  },
}));

/** Ask the user to confirm, from anywhere (stores, hooks, components). */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return useConfirmStore.getState().confirm(options);
}
