import { create } from "zustand";
import type { ToolCategory } from "../domain/workflow/entities/workflow";
import type { ProfileResponse } from "../api/backend";
import { DEFAULT_FAVORITE_TOOLS } from "../data/tools";

type NotificationType = "error" | "warning" | "success" | "info";

type BottomPaneTab = "preview" | "logs" | "network" | "profile" | "problems";

export interface PreviewState {
  toolId: string;
  socketId: string;
  socketDirection: "input" | "output";
  data: Record<string, unknown>[];
  schema: Array<{ name: string; dtype: string; nullable: boolean }>;
  loading: boolean;
  error: string | null;
}

export interface ProfileState {
  toolId: string;
  socketId: string;
  socketDirection: "input" | "output";
  profile: ProfileResponse | null;
  loading: boolean;
  error: string | null;
}

interface NotificationState {
  message: string;
  type: NotificationType;
  isVisible: boolean;
  duration: number; // ms; 0 means it stays until dismissed
  expiresAt?: number; // timestamp when it should auto-hide
}

export type LeftPaneTab = "tools" | "workflow" | "settings" | "ai";

export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

interface UIState {
  snapToGrid: boolean;
  minimapVisible: boolean;
  minimapPosition: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  positionMenuOpen: boolean;
  positionMenuCoords: { x: number; y: number } | null;
  /** Debug mode - shows AI tool call details expanded by default */
  debugMode: boolean;
  activeToolTab: ToolCategory;
  leftPaneTab: LeftPaneTab;
  favoriteTools: string[]; // Array of tool type names that are favorites
  collapsedCategories: string[]; // Array of category IDs that are collapsed
  bottomPaneOpen: boolean;
  shortcutsHelpOpen: boolean;
  /** True while "Restore unsaved work?" waits for an answer at start. */
  sessionRecoveryOpen: boolean;
  bottomPaneHeight: number;
  activeBottomTab: BottomPaneTab;
  previewState: PreviewState | null;
  profileState: ProfileState | null;
  notification: NotificationState;
  viewport: ViewportState | null; // Current canvas viewport state
  // Development/debug mode - bypass backend cache (ephemeral, not persisted)
  bypassCache: boolean;
  /**
   * A request, from outside the canvas, to select a tool and bring it into
   * view. The canvas acts on each new request; ``seq`` tells repeats apart.
   */
  revealToolRequest: { toolId: string; seq: number } | null;
  toggleSnapToGrid: () => void;
  toggleMinimap: () => void;
  setMinimapPosition: (pos: UIState["minimapPosition"]) => void;
  openPositionMenu: (coords: { x: number; y: number }) => void;
  closePositionMenu: () => void;
  toggleAIChat: () => void;
  setDebugMode: (debug: boolean) => void;
  setActiveToolTab: (tab: ToolCategory) => void;
  setLeftPaneTab: (tab: LeftPaneTab) => void;
  toggleFavoriteTool: (toolType: string) => void;
  isFavorite: (toolType: string) => boolean;
  toggleCategory: (categoryId: string) => void;
  isCategoryCollapsed: (categoryId: string) => boolean;
  setBottomPaneOpen: (open: boolean) => void;
  setShortcutsHelpOpen: (open: boolean) => void;
  setSessionRecoveryOpen: (open: boolean) => void;
  toggleBottomPane: () => void;
  setBottomPaneHeight: (height: number) => void;
  setActiveBottomTab: (tab: BottomPaneTab) => void;
  setPreviewState: (state: PreviewState | null) => void;
  setPreviewLoading: (loading: boolean) => void;
  setPreviewError: (error: string | null) => void;
  setProfileState: (state: ProfileState | null) => void;
  setProfileLoading: (loading: boolean) => void;
  setProfileError: (error: string | null) => void;
  setViewport: (viewport: ViewportState | null) => void;
  setBypassCache: (bypass: boolean) => void;
  requestRevealTool: (toolId: string) => void;
  showNotification: (
    message: string,
    type?: NotificationType,
    duration?: number
  ) => void;
  hideNotification: () => void;
  maybeAutoHide: () => void;
}

/** Auto-hide delay per notification type in ms; 0 keeps it until dismissed. */
export const DEFAULT_NOTIFICATION_DURATION: Record<NotificationType, number> = {
  error: 0,
  warning: 8000,
  success: 4000,
  info: 4000,
};

// Load persisted snap state (default: true)
const loadSnapToGrid = (): boolean => {
  const saved = localStorage.getItem("snap-to-grid");
  return saved !== null ? saved === "true" : true; // Default: ON
};

// Load persisted favorites (defaults to curated list)
const loadFavoriteTools = (): string[] => {
  const saved = localStorage.getItem("favorite-tools");
  if (saved !== null) {
    try {
      return JSON.parse(saved);
    } catch {
      return DEFAULT_FAVORITE_TOOLS;
    }
  }
  return DEFAULT_FAVORITE_TOOLS;
};

// Load persisted collapsed categories (default: none collapsed)
const loadCollapsedCategories = (): string[] => {
  const saved = localStorage.getItem("collapsed-categories");
  if (saved !== null) {
    try {
      return JSON.parse(saved);
    } catch {
      return [];
    }
  }
  return [];
};

export const useUIStore = create<UIState>()((set, get) => ({
  snapToGrid: loadSnapToGrid(),
  toggleSnapToGrid: () =>
    set((s) => {
      const newValue = !s.snapToGrid;
      localStorage.setItem("snap-to-grid", String(newValue));
      return { snapToGrid: newValue };
    }),

  minimapVisible: true,
  toggleMinimap: () => set((s) => ({ minimapVisible: !s.minimapVisible })),
  minimapPosition: "bottom-right",
  setMinimapPosition: (pos) =>
    set({ minimapPosition: pos, positionMenuOpen: false }),

  positionMenuOpen: false,
  positionMenuCoords: null,
  openPositionMenu: (coords) =>
    set({ positionMenuOpen: true, positionMenuCoords: coords }),
  closePositionMenu: () => set({ positionMenuOpen: false }),

  toggleAIChat: () => {
    const s = get();
    if (s.leftPaneTab === 'ai') {
      set({ leftPaneTab: 'tools' });
    } else {
      set({ leftPaneTab: 'ai' });
    }
  },

  debugMode: false,
  setDebugMode: (debugMode) => set({ debugMode }),

  activeToolTab: "favorites",
  setActiveToolTab: (tab) => set({ activeToolTab: tab }),

  leftPaneTab: "tools",
  setLeftPaneTab: (tab) => set({ leftPaneTab: tab }),

  favoriteTools: loadFavoriteTools(),
  toggleFavoriteTool: (toolType: string) =>
    set((s) => {
      const isFav = s.favoriteTools.includes(toolType);
      const newFavorites = isFav
        ? s.favoriteTools.filter((t) => t !== toolType)
        : [...s.favoriteTools, toolType];
      localStorage.setItem("favorite-tools", JSON.stringify(newFavorites));
      return { favoriteTools: newFavorites };
    }),
  isFavorite: (toolType: string) => get().favoriteTools.includes(toolType),

  collapsedCategories: loadCollapsedCategories(),
  toggleCategory: (categoryId: string) =>
    set((s) => {
      const isCollapsed = s.collapsedCategories.includes(categoryId);
      const newCollapsed = isCollapsed
        ? s.collapsedCategories.filter((c) => c !== categoryId)
        : [...s.collapsedCategories, categoryId];
      localStorage.setItem("collapsed-categories", JSON.stringify(newCollapsed));
      return { collapsedCategories: newCollapsed };
    }),
  isCategoryCollapsed: (categoryId: string) => get().collapsedCategories.includes(categoryId),

  bottomPaneOpen: false,
  shortcutsHelpOpen: false,
  sessionRecoveryOpen: false,
  bottomPaneHeight: 300,
  activeBottomTab: "preview",
  setBottomPaneOpen: (open) => set({ bottomPaneOpen: open }),
  setShortcutsHelpOpen: (open) => set({ shortcutsHelpOpen: open }),
  setSessionRecoveryOpen: (open) => set({ sessionRecoveryOpen: open }),
  toggleBottomPane: () => set((s) => ({ bottomPaneOpen: !s.bottomPaneOpen })),
  setBottomPaneHeight: (height) =>
    set({ bottomPaneHeight: Math.max(100, Math.min(height, window.innerHeight * 0.6)) }),
  setActiveBottomTab: (tab) => set({ activeBottomTab: tab }),

  previewState: null,
  setPreviewState: (state) => set({ previewState: state }),
  setPreviewLoading: (loading) =>
    set((s) => (s.previewState ? { previewState: { ...s.previewState, loading } } : {})),
  setPreviewError: (error) =>
    set((s) => (s.previewState ? { previewState: { ...s.previewState, error, loading: false } } : {})),

  profileState: null,
  setProfileState: (state) => set({ profileState: state }),
  setProfileLoading: (loading) =>
    set((s) => (s.profileState ? { profileState: { ...s.profileState, loading } } : {})),
  setProfileError: (error) =>
    set((s) => (s.profileState ? { profileState: { ...s.profileState, error, loading: false } } : {})),

  viewport: null,
  setViewport: (viewport) => set({ viewport }),

  // Development/debug mode - bypass backend cache (ephemeral, not persisted)
  bypassCache: false,
  setBypassCache: (bypass) => set({ bypassCache: bypass }),

  revealToolRequest: null,
  requestRevealTool: (toolId) =>
    set((s) => ({
      revealToolRequest: { toolId, seq: (s.revealToolRequest?.seq ?? 0) + 1 },
    })),

  notification: {
    message: "",
    type: "info",
    isVisible: false,
    duration: 4000,
  },
  showNotification: (message, type = "info", duration) => {
    // Errors stay until dismissed unless the caller sets a duration; warnings
    // get longer than routine messages so they can be read.
    const effectiveDuration = duration ?? DEFAULT_NOTIFICATION_DURATION[type];
    // Routine info must not replace an error the user has not dismissed.
    // Success still does: it reports the outcome of a newer action.
    const current = get().notification;
    if (current.isVisible && current.type === "error" && type === "info") {
      return;
    }
    set({
      notification: {
        message,
        type,
        isVisible: true,
        duration: effectiveDuration,
        ...(effectiveDuration > 0
          ? { expiresAt: Date.now() + effectiveDuration }
          : {}),
      },
    });
  },
  hideNotification: () =>
    set((s) => ({
      notification: { ...s.notification, isVisible: false },
    })),
  maybeAutoHide: () => {
    const state = useUIStore.getState();
    if (
      state.notification.isVisible &&
      state.notification.expiresAt &&
      Date.now() >= state.notification.expiresAt
    ) {
      state.hideNotification();
    }
  },
}));

let autoHideStarted = false;
export function startNotificationAutoHide(intervalMs = 1000) {
  if (autoHideStarted) return;
  autoHideStarted = true;
  setInterval(() => {
    useUIStore.getState().maybeAutoHide();
  }, intervalMs);
}
