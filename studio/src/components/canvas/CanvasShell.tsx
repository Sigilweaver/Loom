import { useClipboardStore } from "@state/clipboardStore";
import { useSettingsStore } from "@state/settingsStore";
import { useWorkflowStore } from "@state/workflowStore";
import {
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Node,
} from "@xyflow/react";
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import WorkflowNode from "@components/workflow/WorkflowNode";
import AutoConnectPreviewEdge from "./AutoConnectPreviewEdge";
import { CanvasControls } from "./CanvasControls";
import { CanvasArrangeMenu } from "./CanvasArrangeMenu";
import { CanvasCommandPalette } from "./CanvasCommandPalette";
import { TOOL_DEFINITIONS, getToolDefinition } from "@data/tools";
import { applyPaletteInsert, insertAfterTarget, planPaletteInsert } from "./wiredInsert";
import { generateUniqueId } from "@utils/id";
import { useRevealTool } from "@hooks/useRevealTool";
import CanvasContainers from "./CanvasContainers";
import { CLEAR_CANVAS_SELECTION_EVENT } from "./events";
import { EmptyCanvasHint } from "./EmptyCanvasHint";
import { sampleToolsAndWires, type SampleWorkflow } from "@data/sampleWorkflows";
import { CanvasDragAndDropLayer } from "./CanvasDragAndDropLayer";
import { CanvasMenus } from "./CanvasMenus";
import { CanvasMinimap } from "./CanvasMinimap";
import { CanvasPositionMenu } from "./CanvasPositionMenu";
import { CanvasSurface } from "./CanvasSurface";
import { CanvasToolSelectionMenu } from "./CanvasToolSelectionMenu";
import { useArrowKeyMovement } from "./hooks/useArrowKeyMovement";
import { useBrowserDetection } from "./hooks/useBrowserDetection";
import { useCanvasAlignment } from "./hooks/useCanvasAlignment";
import { useCanvasClipboard } from "./hooks/useCanvasClipboard";
import { useCanvasConnection } from "./hooks/useCanvasConnection";
import { useCanvasContainers, useContainers } from "./hooks/useCanvasContainers";
import { useCanvasConnectEnd } from "./hooks/useCanvasConnectEnd";
import { useCanvasContextMenu } from "./hooks/useCanvasContextMenu";
import { useCanvasDrag } from "./hooks/useCanvasDrag";
import { useCanvasEdgeSync } from "./hooks/useCanvasEdgeSync";
import { useCanvasFocus } from "./hooks/useCanvasFocus";
import { useCanvasHandlers } from "./hooks/useCanvasHandlers";
import {
  useCanvasImperativeHandle,
  type CanvasRef,
} from "./hooks/useCanvasImperativeHandle";
import { useCanvasKeyboard } from "./hooks/useCanvasKeyboard";
import { useCanvasLasso } from "./hooks/useCanvasLasso";
import { useCanvasMinimap } from "./hooks/useCanvasMinimap";
import { useCanvasMouseTracking } from "./hooks/useCanvasMouseTracking";
import { useCanvasNodes } from "./hooks/useCanvasNodes";
import { useCanvasPaste } from "./hooks/useCanvasPaste";
import { useCanvasSelection } from "./hooks/useCanvasSelection";
import { useCanvasViewport } from "./hooks/useCanvasViewport";
import { useCanvasWheelHandler } from "./hooks/useCanvasWheelHandler";
import { useMinimapStyle } from "./hooks/useMinimapStyle";
import { useNodeColor } from "./hooks/useNodeColor";
import { useNodeResync } from "./hooks/useNodeResync";
import { useRevealFailedTool } from "./hooks/useRevealFailedTool";
import { useRevealRequestedTool } from "./hooks/useRevealRequestedTool";
import { useWorkflowEdges } from "./hooks/useWorkflowEdges";
import { useSnapToGrid } from "./hooks/useSnapToGrid";

export type { CanvasRef };

const nodeTypes = { workflow: WorkflowNode };

export const CanvasShell = forwardRef<CanvasRef>((_props, ref) => {
  const { screenToFlowPosition, fitView, fitBounds, getNodes } = useReactFlow();

  // Settings summaries under each tool (a persisted View setting)
  const summariesVisible = useSettingsStore((s) => s.ui.showToolSummaries);
  const updateShowToolSummaries = useSettingsStore((s) => s.updateShowToolSummaries);
  const toggleSummaries = useCallback(() => {
    void updateShowToolSummaries(!summariesVisible);
  }, [summariesVisible, updateShowToolSummaries]);

  // Grid and snapping configuration
  const snapGrid: [number, number] = [20, 20];
  const { snapToGrid, toggleSnapToGrid, snap } = useSnapToGrid(snapGrid);

  // Browser capabilities detection
  const { isFirefox } = useBrowserDetection();

  // Expose fitView to parent via ref
  useCanvasImperativeHandle({ ref, fitView });

  // === Core handlers hook ===
  const {
    tools,
    wires,
    handleAddTool,
    handleRemoveTool,
    handleToolMove,
    handleToolSelect,
    handleAddWire,
    handleRemoveWire,
    handleBatchAdd,
    handleBeginTransaction,
    handleCommitTransaction,
  } = useCanvasHandlers();

  // Edges are derived from wires at render time (see useWorkflowEdges)
  const edges = useWorkflowEdges();

  // === Build React Flow nodes from tools ===
  const containers = useContainers();
  const nodes = useCanvasNodes({ tools, onToolMove: handleToolMove, containers });

  // === React Flow state ===
  const [flowNodes, setNodes, onNodesChange] = useNodesState(nodes);
  const [flowEdges, setEdges, onEdgesChange] = useEdgesState(edges);

  // Sync nodes when tools change (guarded by pointer state)
  const isPointerDownRef = useNodeResync(nodes, setNodes);
  useRevealFailedTool();
  useRevealRequestedTool();

  // Sync edges when edges change
  useCanvasEdgeSync({ edges, setEdges });

  // === Wrapper for setNodes to match expected type ===
  const setNodesWrapper = useCallback(
    (updater: (ns: Node[]) => Node[]) => setNodes(updater),
    [setNodes]
  );

  // === Sample workflows on the empty canvas ===
  const handleOpenSample = useCallback(
    (sample: SampleWorkflow) => {
      const added = sampleToolsAndWires(sample, new Set(tools.map((t) => t.id)));
      handleBatchAdd(added.tools, added.wires);
      // Frame the sample once React Flow has measured its nodes.
      requestAnimationFrame(() => {
        void fitView({ padding: 0.2, duration: 200 });
      });
    },
    [tools, handleBatchAdd, fitView]
  );

  // === Clipboard hook ===
  const { doCopy, doCut, doDelete, doPaste, setPasteAnchor } =
    useCanvasClipboard({
      tools,
      wires,
      getNodes,
      snap,
      onBatchAdd: handleBatchAdd,
      onAddTool: handleAddTool,
      onAddWire: handleAddWire,
      onRemoveTool: handleRemoveTool,
      setNodes: setNodesWrapper,
      onToolSelect: handleToolSelect,
    });

  // === Context menu hook ===
  const {
    actionsOpen,
    actionsCoords,
    openActionsMenuAt,
    closeActionsMenu,
    onNodeContextMenu,
    onPaneContextMenu,
    edgeMenuOpen,
    edgeMenuCoords,
    edgeMenuEdge,
    onEdgeContextMenu,
    closeEdgeMenu,
    toolSelectionOpen: contextMenuToolSelectionOpen,
    toolSelectionCoords: contextMenuToolSelectionCoords,
    closeToolSelectionMenu,
  } = useCanvasContextMenu({
    screenToFlowPosition,
    setNodes,
    setPasteAnchor,
  });

  // Handler for tool selection from right-click menu
  const handleToolSelectionFromContextMenu = useCallback((toolType: string) => {
    // The paste anchor is set by the context menu handler
    // We can get it from the clipboard hook's ref via the doPaste mechanism
    // For now, we'll use the screenToFlowPosition at the menu coords
    if (contextMenuToolSelectionCoords) {
      const flowPos = screenToFlowPosition(contextMenuToolSelectionCoords);
      handleAddTool(toolType, flowPos.x, flowPos.y);
    }
    closeToolSelectionMenu();
  }, [contextMenuToolSelectionCoords, screenToFlowPosition, handleAddTool, closeToolSelectionMenu]);

  // === Minimap hook ===
  const {
    minimapButtonRef,
    actionsButtonRef,
    minimapVisible,
    minimapPosition,
    positionMenuOpen,
    positionMenuCoords,
    toggleMinimap,
    handleMinimapButtonContextMenu,
    handlePositionSelect,
    openActionsMenu,
    closePositionMenu,
  } = useCanvasMinimap({
    onOpenActionsMenu: openActionsMenuAt,
  });

  // === Selection hook ===
  const { onNodeClick, onPaneClick, onSelectionChange } = useCanvasSelection({
    tools,
    setNodes,
    onToolSelect: handleToolSelect,
    onClosePositionMenu: closePositionMenu,
  });

  // === Connection hook ===
  const { onConnect: baseOnConnect, onEdgesDelete, onNodesDelete } = useCanvasConnection({
    onAddWire: handleAddWire,
    onRemoveWire: handleRemoveWire,
    onRemoveTool: handleRemoveTool,
    onToolSelect: handleToolSelect,
  });

  // === Connect end hook (tool selection menu on canvas drop) ===
  const {
    onConnectStart,
    onConnectEnd,
    onConnectionMade,
    menuOpen: toolSelectionMenuOpen,
    menuCoords: toolSelectionMenuCoords,
    filterDirection: toolSelectionFilterDirection,
    onToolSelect: handleToolSelectionFromMenu,
    onMenuClose: handleToolSelectionMenuClose,
  } = useCanvasConnectEnd({
    tools,
    onAddTool: handleAddTool,
    onAddWire: handleAddWire,
  });

  // Wrap onConnect to notify when connection is made
  const onConnect = useCallback((connection: Connection) => {
    onConnectionMade();
    baseOnConnect(connection);
  }, [onConnectionMade, baseOnConnect]);

  // === Tool containers ===
  const containerActions = useCanvasContainers({ getNodes, setNodes: setNodesWrapper });
  const [renameRequest, setRenameRequest] = useState<string | null>(null);
  const clearRenameRequest = useCallback(() => setRenameRequest(null), []);
  const groupSelection = useCallback(() => {
    const id = containerActions.groupSelected();
    if (id) setRenameRequest(id);
  }, [containerActions]);
  const selectedIds = useMemo(
    () => flowNodes.filter((n) => n.selected && !n.hidden).map((n) => n.id),
    [flowNodes]
  );
  const selectionInContainer = useMemo(
    () => selectedIds.some((id) => containers.some((c) => c.toolIds.includes(id))),
    [selectedIds, containers]
  );

  // === Drag hook ===
  const { onNodeDragStart, onNodeDragStop: baseOnNodeDragStop } = useCanvasDrag({
    getNodes,
    snap,
    onToolMove: handleToolMove,
    onBeginTransaction: handleBeginTransaction,
    onCommitTransaction: handleCommitTransaction,
  });

  // Dropping tools into or out of a container updates its members.
  const onNodeDragStop = useCallback(
    (e: MouseEvent | TouchEvent, n: Node) => {
      baseOnNodeDragStop(e, n);
      containerActions.onToolsDropped();
    },
    [baseOnNodeDragStop, containerActions]
  );

  // === Alignment hook ===
  const {
    autoLayout,
    align,
    distribute,
  } = useCanvasAlignment({
    onToolMove: handleToolMove,
    onBeginTransaction: handleBeginTransaction,
    onCommitTransaction: handleCommitTransaction,
    getNodes,
  });

  // === Arrange popover (align / distribute) ===
  const arrangeButtonRef = useRef<HTMLDivElement>(null);
  const [arrangeCoords, setArrangeCoords] = useState<{ x: number; y: number } | null>(null);
  const closeArrange = useCallback(() => setArrangeCoords(null), []);
  const openArrangeFromControls = useCallback(() => {
    const rect = arrangeButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 168;
    const left = rect.right + 8 + width > window.innerWidth ? rect.left - width - 8 : rect.right + 8;
    setArrangeCoords({ x: Math.max(8, left), y: Math.max(8, Math.min(rect.top, window.innerHeight - 260)) });
  }, []);

  // === Lasso selection visual state ===
  useCanvasLasso();

  // === Mouse tracking for paste anchor ===
  const onMouseMove = useCanvasMouseTracking({
    screenToFlowPosition,
    setPasteAnchor,
  });

  // === Paste event handler (Firefox compatibility) ===
  const onPaste = useCanvasPaste({
    doPaste,
  });

  // === Arrow key movement ===
  const moveSelectedNodes = useArrowKeyMovement({
    getNodes,
    snap,
    onToolMove: handleToolMove,
    onBeginTransaction: handleBeginTransaction,
    onCommitTransaction: handleCommitTransaction,
    gridSize: snapGrid,
  });

  // === Keyboard handler ===
  const onKeyDown = useCanvasKeyboard({
    isFirefox,
    setNodes,
    setEdges,
    onToolSelect: handleToolSelect,
    doCopy,
    doCut,
    doPaste,
    moveSelectedNodes,
    onGroup: groupSelection,
    onUngroup: containerActions.removeSelectedFromContainers,
  });

  // Clear the selection when another part of the UI asks (for example the
  // close button in the tool configuration header).
  useEffect(() => {
    const clearSelection = () => {
      setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
      setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
      handleToolSelect(null);
    };
    document.addEventListener(CLEAR_CANVAS_SELECTION_EVENT, clearSelection);
    return () => document.removeEventListener(CLEAR_CANVAS_SELECTION_EVENT, clearSelection);
  }, [setNodes, setEdges, handleToolSelect]);

  // === Visual styling hooks ===
  const getNodeColor = useNodeColor(tools);
  const getMinimapStyle = useMinimapStyle(minimapPosition);

  // === Wheel handler ===
  const handleWheel = useCanvasWheelHandler();

  // === Viewport synchronization ===
  const { onMove } = useCanvasViewport();

  // === Focus and pointer management ===
  const { keyScopeRef, onMouseDown, onTouchStart } = useCanvasFocus({ isPointerDownRef });

  // === Command palette (Ctrl/Cmd+K) ===
  const [paletteOpen, setPaletteOpen] = useState(false);
  const revealTool = useRevealTool();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key !== "k" && e.key !== "K") return;
      const target = e.target as HTMLElement | null;
      // The code editor uses Ctrl+K chords of its own.
      if (target?.closest?.(".monaco-editor")) return;
      if (!paletteOpen) {
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable ||
          target?.closest?.('[role="dialog"]')
        ) {
          return;
        }
      }
      e.preventDefault();
      setPaletteOpen((open) => !open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen]);
  const jumpToContainer = useCallback(
    (id: string) => {
      const c = (useWorkflowStore.getState().workflowMeta.containers ?? []).find((x) => x.id === id);
      if (!c) return;
      void fitBounds(
        { x: c.x, y: c.y, width: c.width, height: c.collapsed ? 28 : c.height },
        { padding: 0.2, duration: 300 }
      );
    },
    [fitBounds]
  );
  // With exactly one tool selected, an inserted tool goes to its right and is
  // wired from its main output, so a flow can be built from the keyboard.
  const insertAfterTool = useMemo(() => insertAfterTarget(selectedIds, tools), [selectedIds, tools]);
  const insertTool = useCallback(
    (type: string) => {
      const { tools: existing, workflowMeta } = useWorkflowStore.getState();
      const plan = planPaletteInsert({
        type,
        definition: getToolDefinition(type),
        newToolId: generateUniqueId(new Set(existing.map((t) => t.id))),
        selectedIds,
        tools: existing,
        containers: workflowMeta.containers ?? [],
        center: () => {
          const rect = keyScopeRef.current?.getBoundingClientRect();
          const center = rect
            ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
            : { x: 0, y: 0 };
          // Center the 60px node on the view, then snap like a dropped tool.
          return snap(center.x - 30, center.y - 30);
        },
      });
      applyPaletteInsert(plan, {
        batchAdd: handleBatchAdd,
        addTool: handleAddTool,
        select: (id) => requestAnimationFrame(() => revealTool(id)),
      });
    },
    [selectedIds, keyScopeRef, screenToFlowPosition, snap, handleAddTool, handleBatchAdd, revealTool]
  );

  return (
    <div
      ref={keyScopeRef}
      tabIndex={0}
      onPaste={onPaste}
      onKeyDown={onKeyDown}
      onMouseDown={onMouseDown}
      onTouchStart={onTouchStart}
      className="flex-1 h-full min-h-0"
      style={{ outline: "none" }}
    >
      <CanvasDragAndDropLayer
        onAddTool={handleAddTool}
        snap={snap}
        screenToFlowPosition={screenToFlowPosition}
      >
        <div className="relative flex-1 h-full min-h-0">
          <EmptyCanvasHint toolCount={tools.length} onOpenSample={handleOpenSample} />
          <CanvasSurface
            nodes={flowNodes}
            edges={flowEdges}
            snapToGrid={snapToGrid}
            snapGrid={snapGrid}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodesDelete={onNodesDelete}
            onEdgesDelete={onEdgesDelete}
            onConnect={onConnect}
            onConnectStart={onConnectStart}
            onConnectEnd={onConnectEnd}
            onNodeClick={onNodeClick}
            onNodeContextMenu={onNodeContextMenu}
            onPaneClick={onPaneClick}
            onEdgeContextMenu={onEdgeContextMenu}
            onPaneContextMenu={onPaneContextMenu}
            onDrop={() => {}}
            onDragOver={() => {}}
            onNodeDragStart={onNodeDragStart}
            onNodeDragStop={onNodeDragStop}
            onWheel={handleWheel}
            onMouseMove={onMouseMove}
            onMove={onMove}
            onSelectionChange={onSelectionChange}
            nodeTypes={nodeTypes}
          >
            <CanvasControls
              minimapVisible={minimapVisible}
              minimapPosition={minimapPosition}
              snapToGrid={snapToGrid}
              onToggleMinimap={toggleMinimap}
              onToggleSnap={toggleSnapToGrid}
              summariesVisible={summariesVisible}
              onToggleSummaries={toggleSummaries}
              onContextMenuMinimap={handleMinimapButtonContextMenu}
              minimapButtonRef={minimapButtonRef}
              actionsButtonRef={actionsButtonRef}
              onActionsClick={openActionsMenu}
              arrangeButtonRef={arrangeButtonRef}
              onArrangeClick={openArrangeFromControls}
            />
            <CanvasContainers
              actions={containerActions}
              getNodes={getNodes}
              setNodes={setNodesWrapper}
              snap={snap}
              renameRequest={renameRequest}
              onRenameRequestHandled={clearRenameRequest}
            />
            <CanvasMinimap
              visible={minimapVisible}
              position={minimapPosition}
              nodeColor={getNodeColor}
              style={getMinimapStyle()}
            />
            <AutoConnectPreviewEdge />
          </CanvasSurface>
        </div>
        <CanvasPositionMenu
          open={positionMenuOpen}
          coords={positionMenuCoords}
          currentPosition={minimapPosition}
          onSelect={handlePositionSelect}
          onClose={closePositionMenu}
        />
        <CanvasMenus
          actionsOpen={actionsOpen}
          actionsCoords={actionsCoords}
          onCloseActions={closeActionsMenu}
          hasSelection={getNodes().some((n) => n.selected)}
          hasClipboard={!!useClipboardStore.getState().clipboard}
          onCopy={doCopy}
          onCut={doCut}
          onPaste={doPaste}
          onDelete={doDelete}
          onAutoLayout={autoLayout}
          onArrange={() => actionsCoords && setArrangeCoords(actionsCoords)}
          canArrange={selectedIds.length >= 2}
          onGroupIntoContainer={groupSelection}
          onRemoveFromContainer={containerActions.removeSelectedFromContainers}
          selectionInContainer={selectionInContainer}
          edgeMenuOpen={edgeMenuOpen && !!edgeMenuEdge}
          edgeMenuCoords={edgeMenuCoords}
          onCloseEdgeMenu={closeEdgeMenu}
          edge={edgeMenuEdge}
          tools={tools}
          wires={wires}
          onAddWire={handleAddWire}
          onRemoveWire={handleRemoveWire}
          onBeginTransaction={handleBeginTransaction}
          onCommitTransaction={handleCommitTransaction}
        />
        <CanvasCommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          tools={tools}
          containers={containers}
          definitions={TOOL_DEFINITIONS}
          onJumpToTool={revealTool}
          onJumpToContainer={jumpToContainer}
          onInsertTool={insertTool}
          insertAfterName={insertAfterTool ? getToolDefinition(insertAfterTool.type)?.name ?? insertAfterTool.type : undefined}
        />
        <CanvasArrangeMenu
          open={!!arrangeCoords}
          coords={arrangeCoords}
          selectedCount={selectedIds.length}
          onAlign={align}
          onDistribute={distribute}
          onAutoLayout={autoLayout}
          onClose={closeArrange}
        />
        <CanvasToolSelectionMenu
          open={toolSelectionMenuOpen}
          coords={toolSelectionMenuCoords}
          filterDirection={toolSelectionFilterDirection}
          onSelectTool={handleToolSelectionFromMenu}
          onClose={handleToolSelectionMenuClose}
        />
        <CanvasToolSelectionMenu
          open={contextMenuToolSelectionOpen}
          coords={contextMenuToolSelectionCoords}
          onSelectTool={handleToolSelectionFromContextMenu}
          onClose={closeToolSelectionMenu}
        />
      </CanvasDragAndDropLayer>
    </div>
  );
});
CanvasShell.displayName = "CanvasShell";
