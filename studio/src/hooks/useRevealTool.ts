import { useCallback } from "react";
import { useReactFlow } from "@xyflow/react";
import { useWorkflowStore } from "@state/workflowStore";
import { containerOfTool, updateContainer } from "@domain/workflow/services/containers";

/**
 * Select a tool on the canvas, open its configuration and move the view to it.
 * Must be used inside the canvas's ReactFlowProvider.
 */
export function useRevealTool(): (toolId: string) => void {
  const { setNodes, fitView } = useReactFlow();

  return useCallback(
    (toolId: string) => {
      // A tool in a collapsed container is hidden; expand the container first.
      const { workflowMeta, setContainers } = useWorkflowStore.getState();
      const containers = workflowMeta.containers ?? [];
      const holder = containerOfTool(containers, toolId);
      const expanding = !!holder?.collapsed;
      if (holder && expanding) {
        setContainers(updateContainer(containers, holder.id, { collapsed: undefined }));
      }
      setNodes((nodes) => nodes.map((node) => ({ ...node, selected: node.id === toolId })));
      // Select through the store too so the configuration panel opens even if
      // the canvas has not re-emitted its selection yet.
      const tool = useWorkflowStore.getState().tools.find((t) => t.id === toolId);
      if (tool) useWorkflowStore.getState().setSelectedTool(tool);
      const frame = () => void fitView({ nodes: [{ id: toolId }], duration: 300, maxZoom: 1.25, padding: 1.5 });
      // Wait for the expanded tools to render before framing them.
      if (expanding) requestAnimationFrame(frame);
      else frame();
    },
    [setNodes, fitView]
  );
}
