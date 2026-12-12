import { useHistoryStore } from "@state/historyStore";
import {
  useToolCount,
  useWireCount,
  useWorkflowStore,
} from "@state/workflowStore";
import { useTabStore } from "@state/tabStore";
import { createLogger } from "@utils/logger";
import { ToolConfig } from "../domain/workflow/entities/workflow";
// Error boundary for configuration panels
import { ConfigErrorBoundary } from "./ConfigErrorBoundary";
import { SourceConfigurationPanel } from "./config/inout/SourceConfigurationPanel";
// Shell components
import ToolHeader from "./ToolHeader";
import ToolCommentEditor from "./workflow/ToolCommentEditor";
import ResizablePanel from "./shell/ResizablePanel";
import ToolPalette from "./shell/ToolPalette";
import SettingsPane from "./shell/SettingsPane";
// Workflow components
import WorkflowConfiguration from "./workflow/WorkflowConfiguration";
import WorkflowViewer from "./workflow/WorkflowViewer";
import AIChatPanel from "./ai/AIChatPanel";
import * as Tabs from "@radix-ui/react-tabs";
import { Settings, LayoutGrid, Sliders, Sparkles } from "lucide-react";
import { getToolConfigEntry } from "@data/toolConfigComponents";
import { useUIStore, type LeftPaneTab } from "@state/uiStore";
import { useAIStore } from "@state/aiStore";

const logger = createLogger('LeftPane');

// The side panel's tabs, in order. The AI tab shows only when AI is turned on.
const LEFT_PANE_TABS: { value: LeftPaneTab; label: string; Icon: typeof Settings }[] = [
  { value: "tools", label: "Tools", Icon: LayoutGrid },
  { value: "workflow", label: "Workflow", Icon: Settings },
  { value: "settings", label: "Settings", Icon: Sliders },
  { value: "ai", label: "AI", Icon: Sparkles },
];

const LEFT_PANE_TAB_CLASS =
  "flex-1 px-3 py-1.5 text-sm font-medium rounded-md flex items-center justify-center gap-2 transition-colors " +
  "text-theme-text-secondary hover:text-theme-text-primary " +
  "data-[state=active]:bg-theme-surface-elevated data-[state=active]:text-theme-interactive-accent " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-theme-border-focus";

const LEFT_PANE_PANEL_CLASS = "flex-1 flex flex-col overflow-hidden focus-visible:outline-none";

export default function LeftPane() {
  // Access stores directly
  const selectedTool = useWorkflowStore((s) => s.selectedTool);
  // Count-only selectors for the summary chips so position/config
  // edits on individual tools do not re-render the entire left pane.
  const toolCount = useToolCount();
  const wireCount = useWireCount();
  // The full tools/wires arrays are still needed when a workflow-aware
  // config panel is mounted (Filter, Formula, Join, etc) and when the
  // history snapshot helper fires below. We subscribe to them so the
  // mounted config panel updates when upstream tools change.
  const tools = useWorkflowStore((s) => s.tools);
  const wires = useWorkflowStore((s) => s.wires);
  const workflowMeta = useWorkflowStore((s) => s.workflowMeta);
  const updateWorkflowMeta = useWorkflowStore((s) => s.updateWorkflowMeta);
  const leftPaneTab = useUIStore((s) => s.leftPaneTab);
  const setLeftPaneTab = useUIStore((s) => s.setLeftPaneTab);
  const aiEnabled = useAIStore((s) => s.enabled);
  const updateToolConfiguration = useWorkflowStore(
    (s) => s.updateToolConfiguration
  );
  const updateToolComment = useWorkflowStore((s) => s.updateToolComment);

  const pushState = useHistoryStore((s) => s.pushState);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const markTabDirty = useTabStore((s) => s.markTabDirty);

  // Snapshot helper reads fresh state from the store at call
  // time so handlers stay stable across renders.
  const snapshotForHistory = () => {
    const s = useWorkflowStore.getState();
    pushState(s.tools, s.wires, s.workflowMeta);
  };

  // Handler functions
  const handleWorkflowMetaChange = (meta: {
    name: string;
    description: string;
    author: string;
  }) => {
    logger.info("Workflow metadata updated:", meta.name);
    snapshotForHistory();

    // Update meta in store
    updateWorkflowMeta(meta);

    // Mark tab as dirty
    if (activeTabId) {
      markTabDirty(activeTabId);
    }
  };

  const handleToolConfigChange = (toolId: string, config: ToolConfig) => {
    logger.debug("Tool configuration updated:", toolId);
    snapshotForHistory();

    // Update configuration in store
    updateToolConfiguration(toolId, config);

    // Mark tab as dirty
    if (activeTabId) {
      markTabDirty(activeTabId);
    }
  };

  const handleToolCommentChange = (toolId: string, comment: string | undefined) => {
    snapshotForHistory();
    updateToolComment(toolId, comment);
    if (activeTabId) {
      markTabDirty(activeTabId);
    }
  };

  // Show tool palette / workflow configuration if no tool is selected
  if (!selectedTool) {
    return (
      <ResizablePanel
        defaultWidth={450}
        minWidth={320}
        maxWidth={800}
        className="h-full flex flex-col border-r bg-theme-surface-panel border-theme-border-primary"
      >
        <Tabs.Root
          value={leftPaneTab}
          onValueChange={(value) => setLeftPaneTab(value as LeftPaneTab)}
          className="flex-1 flex flex-col overflow-hidden"
        >
          {/* Tab Selector */}
          <div className="bg-theme-surface-elevated border-b border-theme-border-primary p-2">
            <Tabs.List
              aria-label="Side panel"
              className="w-full bg-theme-surface-panel rounded-lg p-1 gap-1 flex"
            >
              {LEFT_PANE_TABS.filter((tab) => tab.value !== "ai" || aiEnabled).map(({ value, label, Icon }) => (
                <Tabs.Trigger
                  key={value}
                  value={value}
                  className={LEFT_PANE_TAB_CLASS}
                >
                  <Icon className="w-4 h-4" aria-hidden />
                  <span>{label}</span>
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </div>

          {/* Tab Content */}
          <Tabs.Content value="tools" className={LEFT_PANE_PANEL_CLASS}>
            <ToolPalette />
          </Tabs.Content>
          <Tabs.Content value="settings" className={LEFT_PANE_PANEL_CLASS}>
            <SettingsPane />
          </Tabs.Content>
          {aiEnabled && (
            <Tabs.Content value="ai" className={LEFT_PANE_PANEL_CLASS}>
              <AIChatPanel onClose={() => setLeftPaneTab('tools')} embedded />
            </Tabs.Content>
          )}
          <Tabs.Content value="workflow" className={`${LEFT_PANE_PANEL_CLASS} overflow-y-auto`}>
              {/* Workflow Configuration Header */}
              <div className="p-4 border-b bg-theme-surface-elevated border-theme-border-primary">
                <div className="flex items-center space-x-3">
                  <Settings className="w-6 h-6 text-theme-text-primary" />
                  <div>
                    <h2 className="text-lg font-semibold text-theme-text-primary">
                      Workflow Configuration
                    </h2>
                    <p className="text-sm text-theme-text-tertiary">
                      General workflow settings
                    </p>
                  </div>
                </div>
              </div>

              {/* Workflow Configuration Content */}
              <div className="p-4">
                <WorkflowConfiguration
                  workflowMeta={workflowMeta}
                  toolCount={toolCount}
                  wireCount={wireCount}
                  onWorkflowMetaChange={handleWorkflowMetaChange}
                />
              </div>

              {/* Code Viewer */}
              <div className="flex-1 min-h-[200px] border-t border-theme-border-primary">
                <WorkflowViewer />
              </div>
          </Tabs.Content>
        </Tabs.Root>
      </ResizablePanel>
    );
  }

  // Show tool configuration when a tool is selected
  return (
    <ResizablePanel
      defaultWidth={450}
      minWidth={320}
      maxWidth={800}
      className="h-full flex flex-col border-r bg-theme-surface-panel border-theme-border-primary"
    >
      <ToolHeader tool={selectedTool} />
      <ToolCommentEditor tool={selectedTool} onCommentChange={handleToolCommentChange} />

      {/* Input and output source configuration */}
      {selectedTool.type === "Input" || selectedTool.type === "Output" ? (
        <ConfigErrorBoundary componentName={`${selectedTool.type} Configuration`}>
          <div className="flex-1 overflow-hidden">
            <SourceConfigurationPanel
              operation={selectedTool.type === "Input" ? "input" : "output"}
              config={selectedTool.config}
              onChange={(config) => handleToolConfigChange(selectedTool.id, config)}
            />
          </div>
        </ConfigErrorBoundary>
      ) : (() => {
        // Use registry for non-Input/Output tools
        const configEntry = getToolConfigEntry(selectedTool.type);
        if (configEntry) {
          // Use discriminated union - TypeScript narrows based on needsWorkflowContext
          if (configEntry.needsWorkflowContext) {
            const ConfigComponent = configEntry.component;
            return (
              <div className="flex-1 overflow-hidden">
                <ConfigComponent
                  config={selectedTool.config}
                  onChange={(config: ToolConfig) => handleToolConfigChange(selectedTool.id, config)}
                  toolId={selectedTool.id}
                  tools={tools}
                  wires={wires}
                  workflowMeta={workflowMeta}
                />
              </div>
            );
          } else {
            const ConfigComponent = configEntry.component;
            return (
              <div className="flex-1 overflow-hidden">
                <ConfigComponent
                  config={selectedTool.config}
                  onChange={(config: ToolConfig) => handleToolConfigChange(selectedTool.id, config)}
                />
              </div>
            );
          }
        }
        // Default placeholder for tools without configuration
        return (
          <div className="p-4 text-center text-theme-text-tertiary">
            <div className="text-sm">
              Configuration not available for {selectedTool.type} tools
            </div>
            <div className="mt-2 text-xs text-theme-text-disabled">
              Coming soon...
            </div>
          </div>
        );
      })()}
    </ResizablePanel>
  );
}
