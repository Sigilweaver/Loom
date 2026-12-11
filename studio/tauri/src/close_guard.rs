//! Ask before closing the main window while a workflow has unsaved changes.
//!
//! The renderer reports whether any open tab is unsaved with the
//! `set_unsaved_changes` command. When the window is asked to close and that
//! flag is set, the close is held and a native dialog asks first. Only a
//! "Close without saving" answer lets the window close.
//!
//! The renderer gets no window or event permissions for this (see
//! capabilities/main.json): the decision and the dialog stay in Rust.
//!
//! Limit: on macOS, Quit in the app menu (Cmd+Q) ends the app without a close
//! request, so it does not ask.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{Manager, Runtime, State, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// What to do with a close request.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseDecision {
    /// Nothing is unsaved, or the user already chose to close.
    Allow,
    /// Hold the close; `ask` is false when a dialog is already showing.
    Hold { ask: bool },
}

#[derive(Default)]
pub struct CloseGuard {
    dirty: AtomicBool,
    asking: AtomicBool,
    confirmed: AtomicBool,
}

impl CloseGuard {
    pub fn set_dirty(&self, dirty: bool) {
        self.dirty.store(dirty, Ordering::SeqCst);
    }

    pub fn decide(&self) -> CloseDecision {
        if self.confirmed.load(Ordering::SeqCst) || !self.dirty.load(Ordering::SeqCst) {
            return CloseDecision::Allow;
        }
        // A second close click while the dialog is up must not open another.
        let already_asking = self.asking.swap(true, Ordering::SeqCst);
        CloseDecision::Hold {
            ask: !already_asking,
        }
    }

    /// Record the dialog's answer. Returns true when the window should close.
    pub fn answer(&self, close: bool) -> bool {
        self.asking.store(false, Ordering::SeqCst);
        if close {
            self.confirmed.store(true, Ordering::SeqCst);
        }
        close
    }
}

#[tauri::command]
pub fn set_unsaved_changes(guard: State<'_, CloseGuard>, dirty: bool) {
    guard.set_dirty(dirty);
}

/// Window event handler: holds a close of the main window while unsaved.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != "main" {
        return;
    }
    let guard = window.state::<CloseGuard>();
    match guard.decide() {
        CloseDecision::Allow => {}
        CloseDecision::Hold { ask } => {
            api.prevent_close();
            if ask {
                ask_before_closing(window);
            }
        }
    }
}

fn ask_before_closing<R: Runtime>(window: &Window<R>) {
    let target = window.clone();
    window
        .dialog()
        .message(
            "Some workflows have unsaved changes. If you close Loom Studio now, \
             those changes are lost.",
        )
        .title("Unsaved changes")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Close without saving".into(),
            "Cancel".into(),
        ))
        .parent(window)
        .show(move |close| {
            let guard = target.state::<CloseGuard>();
            if guard.answer(close) {
                if let Err(e) = target.close() {
                    eprintln!("[Main] Could not close the window: {e}");
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_close_when_nothing_is_unsaved() {
        let guard = CloseGuard::default();
        assert_eq!(guard.decide(), CloseDecision::Allow);
        guard.set_dirty(true);
        guard.set_dirty(false);
        assert_eq!(guard.decide(), CloseDecision::Allow);
    }

    #[test]
    fn holds_close_and_asks_once_while_unsaved() {
        let guard = CloseGuard::default();
        guard.set_dirty(true);
        assert_eq!(guard.decide(), CloseDecision::Hold { ask: true });
        // The dialog is still up: hold, but don't ask again.
        assert_eq!(guard.decide(), CloseDecision::Hold { ask: false });
    }

    #[test]
    fn cancel_keeps_holding_and_asks_again_next_time() {
        let guard = CloseGuard::default();
        guard.set_dirty(true);
        assert_eq!(guard.decide(), CloseDecision::Hold { ask: true });
        assert!(!guard.answer(false));
        assert_eq!(guard.decide(), CloseDecision::Hold { ask: true });
    }

    #[test]
    fn close_without_saving_lets_the_next_request_through() {
        let guard = CloseGuard::default();
        guard.set_dirty(true);
        assert_eq!(guard.decide(), CloseDecision::Hold { ask: true });
        assert!(guard.answer(true));
        assert_eq!(guard.decide(), CloseDecision::Allow);
    }
}
