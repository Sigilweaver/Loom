/**
 * Tool Configuration Component Registry
 *
 * Maps tool types to their configuration panel components.
 * Mirrors the TOOL_DEFINITIONS pattern in tools.ts.
 *
 * This eliminates the large switch statement in LeftPane.tsx
 * and makes adding new tools more modular - you just add an entry here.
 */

import { ComponentType } from "react";
import {
  Tool,
  ToolConfig,
  Wire,
  WorkflowMeta,
} from "@domain/workflow/entities/workflow";

// Tool configuration components - Prepare
import { FilterConfiguration } from "@components/config/prepare/FilterConfiguration";
import { FormulaConfiguration } from "@components/config/prepare/FormulaConfiguration";
import { SelectConfiguration } from "@components/config/prepare/SelectConfiguration";
import { SortConfiguration } from "@components/config/prepare/SortConfiguration";
import { SampleConfiguration } from "@components/config/prepare/SampleConfiguration";
import { TopNConfiguration } from "@components/config/prepare/TopNConfiguration";
import { BinConfiguration } from "@components/config/prepare/BinConfiguration";
import { UniqueConfiguration } from "@components/config/prepare/UniqueConfiguration";
import { SplitTextConfiguration } from "@components/config/prepare/SplitTextConfiguration";
import { JSONParseConfiguration } from "@components/config/prepare/JSONParseConfiguration";
import { WindowConfiguration } from "@components/config/prepare/WindowConfiguration";
import { CleanseConfiguration } from "@components/config/prepare/CleanseConfiguration";
// Tool configuration components - Connect
import { TextInputConfiguration } from "@components/config/inout/TextInputConfiguration";
import { GenerateRowsConfiguration } from "@components/config/inout/GenerateRowsConfiguration";
// Tool configuration components - Join
import { UnionConfiguration } from "@components/config/join/UnionConfiguration";
import { JoinConfiguration } from "@components/config/join/JoinConfiguration";
import { NearestJoinConfiguration } from "@components/config/join/NearestJoinConfiguration";
import { FindReplaceConfiguration } from "@components/config/join/FindReplaceConfiguration";
// Tool configuration components - Aggregate
import { SummarizeConfiguration } from "@components/config/aggregate/SummarizeConfiguration";
import { PivotConfiguration } from "@components/config/aggregate/PivotConfiguration";
import { UnpivotConfiguration } from "@components/config/aggregate/UnpivotConfiguration";

/**
 * Base props that all configuration components receive
 */
export interface BaseConfigProps {
  config: ToolConfig;
  onChange: (config: ToolConfig) => void;
}

/**
 * Extended props for tools that need workflow context
 * (for metadata fetching, column autocomplete, etc.)
 */
export interface WorkflowContextConfigProps extends BaseConfigProps {
  toolId: string;
  tools: Tool[];
  wires: Wire[];
  workflowMeta: WorkflowMeta;
}

/**
 * Configuration entry for tools that only need base props
 */
interface BaseToolConfigEntry {
  component: ComponentType<BaseConfigProps>;
  needsWorkflowContext: false;
}

/**
 * Configuration entry for tools that need workflow context
 */
interface ContextToolConfigEntry {
  component: ComponentType<WorkflowContextConfigProps>;
  needsWorkflowContext: true;
}

/**
 * Discriminated union of configuration entries
 */
export type ToolConfigEntry = BaseToolConfigEntry | ContextToolConfigEntry;

/**
 * Registry mapping tool types to their configuration components
 *
 * Note: Read and Write tools are handled specially in LeftPane
 * because they have dynamic sub-types (csv, parquet, excel, etc.)
 * that each have their own configuration components.
 */
export const TOOL_CONFIG_REGISTRY: Record<string, ToolConfigEntry> = {
  // Connect Tools (Read and Write have their own panel)
  TextInput: {
    component: TextInputConfiguration,
    needsWorkflowContext: false,
  },
  GenerateRows: {
    component: GenerateRowsConfiguration,
    needsWorkflowContext: false,
  },

  // Preparation Tools
  Filter: {
    component: FilterConfiguration,
    needsWorkflowContext: true,
  },
  Formula: {
    component: FormulaConfiguration,
    needsWorkflowContext: true,
  },
  Select: {
    component: SelectConfiguration,
    needsWorkflowContext: true,
  },
  Sort: {
    component: SortConfiguration,
    needsWorkflowContext: true,
  },
  Sample: {
    component: SampleConfiguration,
    needsWorkflowContext: false,
  },
  TopN: {
    component: TopNConfiguration,
    needsWorkflowContext: true,
  },
  Bin: {
    component: BinConfiguration,
    needsWorkflowContext: true,
  },
  Unique: {
    component: UniqueConfiguration,
    needsWorkflowContext: true,
  },
  SplitText: {
    component: SplitTextConfiguration,
    needsWorkflowContext: true,
  },
  JSONParse: {
    component: JSONParseConfiguration,
    needsWorkflowContext: true,
  },
  Window: {
    component: WindowConfiguration,
    needsWorkflowContext: true,
  },
  Cleanse: {
    component: CleanseConfiguration,
    needsWorkflowContext: true,
  },

  // Join Tools
  Union: {
    component: UnionConfiguration,
    needsWorkflowContext: false,
  },
  Join: {
    component: JoinConfiguration,
    needsWorkflowContext: true,
  },
  FindReplace: {
    component: FindReplaceConfiguration,
    needsWorkflowContext: true,
  },
  NearestJoin: {
    component: NearestJoinConfiguration,
    needsWorkflowContext: true,
  },

  // Aggregate Tools
  Summarize: {
    component: SummarizeConfiguration,
    needsWorkflowContext: true,
  },
  Pivot: {
    component: PivotConfiguration,
    needsWorkflowContext: true,
  },
  Unpivot: {
    component: UnpivotConfiguration,
    needsWorkflowContext: true,
  },
};

/**
 * Get configuration component for a tool type
 *
 * @param toolType - The tool type (e.g., "Filter", "Select")
 * @returns The configuration entry or undefined if not found
 */
export function getToolConfigEntry(toolType: string): ToolConfigEntry | undefined {
  return TOOL_CONFIG_REGISTRY[toolType];
}

/**
 * Check if a tool type has a registered configuration component
 *
 * Note: Returns false for Input/Output which have special handling
 */
export function hasConfigComponent(toolType: string): boolean {
  return toolType in TOOL_CONFIG_REGISTRY;
}
