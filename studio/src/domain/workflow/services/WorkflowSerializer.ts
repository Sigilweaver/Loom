/**
 * WorkflowSerializer - JSON-based workflow serialization service
 *
 * Provides stateless methods for serializing/deserializing workflow state
 * to/from JSON format.
 *
 * File Format: .swwf v2.0 (JSON)
 */

import { DEFAULT_ENGINE, Tool, ToolConfig, Wire, WorkflowMeta } from "@domain/workflow/entities/workflow";
import { getToolDefaultConfig } from "@domain/workflow/constants/toolDefaults";
import { configValuesEqual, emitMapForLoadedConfig } from "@domain/workflow/services/emission";
import { normalizeContainers, pruneContainers } from "@domain/workflow/services/containers";

/**
 * Engine-specific configuration block.
 * Holds connection details, project paths, or other config
 * specific to an execution engine.
 */
export type EngineConfig = Record<string, unknown>;

/**
 * JSON workflow file format
 */
export interface WorkflowJSON {
  version: string;
  meta: WorkflowMeta;
  tools: Tool[];
  wires: Wire[];
  /** Optional engine-specific configuration, keyed by engine ID */
  engines?: Record<string, EngineConfig>;
}

/**
 * Validation result
 */
export interface ValidationResult {
  valid: boolean;
  errors?: string[] | undefined;
}

/**
 * WorkflowSerializer - Pure service for JSON serialization
 */
export class WorkflowSerializer {
  private static readonly VERSION = "1.0";

  /**
   * Filter config fields based on emission map
   * Only includes fields marked for emission (where _emit[field] === true)
   * 
   * Always includes structural fields regardless of emission:
   * - category: Data source category (file, database, etc.)
   * - type: Data source type (csv, parquet, etc.)
   * - csvMode, parquetMode, ipcMode, jsonMode: file read/write mode
   *   (scan/read, sink/write) - the Server falls back to scan/sink without it
   * - source: File path for Input tools (critical for execution)
   * - destination: File path for Output tools (critical for execution)
   *
   * Also includes, as a safety net, an unmarked top-level field that is a key
   * of the tool type's default config and whose value differs from that
   * default. A config writer that forgets to mark a field it changed can then
   * not silently lose the user's setting. Unmarked fields left at their
   * default are still omitted, and unmarked fields that are not in the
   * default config (editor-only state) still are too.
   *
   * @param config - Tool configuration
   * @param emit - Emission map indicating which fields to serialize
   * @param defaults - Default config of the tool type (top level only)
   * @returns Filtered configuration with only emitted fields
   */
  private static filterEmittedFields(
    config: Record<string, unknown>,
    emit: Record<string, unknown> | undefined,
    defaults?: ToolConfig
  ): ToolConfig {
    // Structural/discriminator fields that must always be included
    // These are critical for workflow execution and must survive serialization
    const alwaysInclude = new Set([
      'category', 'type', 'source', 'destination',
      // File read/write mode for each format
      'csvMode', 'parquetMode', 'ipcMode', 'jsonMode',
      // Database connection fields
      'connectionId', 'query',
    ]);

    if (!emit) {
      // No emission map means include all fields (except _emit)
      const { _emit, ...rest } = config;
      return rest as ToolConfig;
    }

    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(config)) {
      if (key === "_emit") {
        // Never include _emit in serialized output
        continue;
      }

      // Always include structural fields
      if (alwaysInclude.has(key)) {
        result[key] = value;
        continue;
      }

      const emitValue = emit[key];

      if (emitValue === true) {
        // Field is marked for emission
        result[key] = value;
      } else if (
        typeof emitValue === "object" &&
        emitValue !== null &&
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
      ) {
        // Recursively filter nested objects
        const nested = this.filterEmittedFields(
          value as Record<string, unknown>,
          emitValue as Record<string, unknown>
        );
        // Only include parent key if nested object has content
        if (Object.keys(nested).length > 0) {
          result[key] = nested;
        }
      } else if (
        defaults &&
        Object.prototype.hasOwnProperty.call(defaults, key) &&
        !configValuesEqual(value, defaults[key])
      ) {
        // Not marked, but a known setting changed from its default: keep it
        result[key] = value;
      }
      // Otherwise (unmarked and at its default, or not a known setting) omit it
    }

    return result as ToolConfig;
  }

  /**
   * Serialize workflow state to JSON string
   *
   * @param tools - Array of tools in the workflow
   * @param wires - Array of wires connecting tools
   * @param meta - Workflow metadata
   * @returns JSON string representation of the workflow
   *
   * @example
   * const json = WorkflowSerializer.toJSON(tools, wires, meta);
   * fs.writeFile('workflow.swwf', json);
   */
  static toJSON(tools: Tool[], wires: Wire[], meta: WorkflowMeta, engines?: Record<string, EngineConfig>): string {
    // Filter configs based on _emit map (only include fields marked for emission)
    const cleanTools = tools.map((tool) => {
      const emit = tool.config._emit as Record<string, unknown> | undefined;
      const filteredConfig = this.filterEmittedFields(
        tool.config as Record<string, unknown>,
        emit,
        getToolDefaultConfig(tool.type)
      );

      const serialized: Record<string, unknown> = {
        ...tool,
        config: filteredConfig,
      };

      // Only include engine if it differs from the workflow default
      const workflowDefault = meta.defaultEngine ?? DEFAULT_ENGINE;
      if (!tool.engine || tool.engine === workflowDefault) {
        delete serialized.engine;
      }

      // Only include comment when explicitly set (undefined = auto-generate on load)
      if (tool.comment === undefined) {
        delete serialized.comment;
      }

      return serialized;
    });

    // Leave out an empty container list so workflows without containers
    // serialize exactly as before.
    const { containers, ...metaWithoutContainers } = meta;
    const serializedMeta: WorkflowMeta =
      containers && containers.length > 0 ? { ...metaWithoutContainers, containers } : metaWithoutContainers;

    const workflow: WorkflowJSON = {
      version: this.VERSION,
      meta: serializedMeta,
      tools: cleanTools as unknown as Tool[],
      wires,
    };

    // Only include engines block if it has content
    if (engines && Object.keys(engines).length > 0) {
      workflow.engines = engines;
    }

    // Pretty print with 2-space indentation for readability
    return JSON.stringify(workflow, null, 2);
  }

  /**
   * Keep valid tool containers from a loaded file and drop malformed ones,
   * so a hand-edited layout block never stops a workflow from opening.
   */
  private static withLoadedContainers(meta: WorkflowMeta, toolIds: ReadonlySet<string>): WorkflowMeta {
    if (meta.containers === undefined) return meta;
    const { containers, ...rest } = meta;
    const normalized = normalizeContainers(containers);
    const pruned = normalized ? pruneContainers(normalized, toolIds) : undefined;
    return pruned && pruned.length > 0 ? { ...rest, containers: [...pruned] } : rest;
  }

  /**
   * Deserialize workflow from JSON string
   *
   * @param json - JSON string to parse
   * @returns Parsed workflow components
   * @throws Error if JSON is invalid or validation fails
   *
   * @example
   * const { tools, wires, meta } = WorkflowSerializer.fromJSON(jsonString);
   * workflowStore.loadWorkflow(tools, wires, meta);
   */
  static fromJSON(json: string): {
    tools: Tool[];
    wires: Wire[];
    meta: WorkflowMeta;
    engines?: Record<string, EngineConfig>;
  } {
    try {
      const data = JSON.parse(json) as WorkflowJSON;

      // Validate structure
      const validation = this.validate(data);
      if (!validation.valid) {
        throw new Error(
          `Workflow validation failed: ${validation.errors?.join(", ")}`
        );
      }

      const loadedTools = data.tools.map((tool) => this.withLoadedEmitMap(tool));
      const toolIds = new Set(loadedTools.map((tool) => tool.id));
      const result: {
        tools: Tool[];
        wires: Wire[];
        meta: WorkflowMeta;
        engines?: Record<string, EngineConfig>;
      } = {
        tools: loadedTools,
        wires: data.wires,
        meta: this.withLoadedContainers(data.meta, toolIds),
      };

      if (data.engines) {
        result.engines = data.engines;
      }

      return result;
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error(`Invalid JSON: ${error.message}`);
      }
      throw error;
    }
  }

  /**
   * Mark every config key of a tool read from a saved workflow for emission.
   *
   * Saved files carry no `_emit` map, so a loaded config would otherwise get
   * a fresh map on its first edit that marks only the edited key, and the
   * next save would drop every other saved setting. Marking what was loaded
   * keeps a save-load-edit-save round trip lossless.
   */
  private static withLoadedEmitMap(tool: Tool): Tool {
    const config = tool.config;
    if (typeof config !== "object" || config === null || config._emit) {
      return tool;
    }
    const emit = emitMapForLoadedConfig(config);
    return emit ? { ...tool, config: { ...config, _emit: emit } } : tool;
  }

  /**
   * Validate workflow JSON structure
   *
   * @param data - Parsed JSON data to validate
   * @returns Validation result with any errors
   *
   * @example
   * const result = WorkflowSerializer.validate(data);
   * if (!result.valid) {
   *   console.error('Validation errors:', result.errors);
   * }
   */
  static validate(data: unknown): ValidationResult {
    const errors: string[] = [];

    // Type guard
    if (typeof data !== "object" || data === null) {
      return { valid: false, errors: ["Data must be an object"] };
    }

    const workflow = data as Partial<WorkflowJSON>;

    // Check required top-level fields
    if (!workflow.version) {
      errors.push("Missing required field: version");
    } else if (typeof workflow.version !== "string") {
      errors.push('Field "version" must be a string');
    }

    if (!workflow.meta) {
      errors.push("Missing required field: meta");
    } else if (typeof workflow.meta !== "object") {
      errors.push('Field "meta" must be an object');
    } else {
      // Validate meta fields
      const meta = workflow.meta as Partial<WorkflowMeta>;
      if (!meta.name) {
        errors.push("Missing required field: meta.name");
      }
      if (!meta.workflowId) {
        errors.push("Missing required field: meta.workflowId");
      }
      // defaultEngine is optional, but if present must be a string
      if (meta.defaultEngine !== undefined && typeof meta.defaultEngine !== "string") {
        errors.push('Field "meta.defaultEngine" must be a string if present');
      }
    }

    if (!workflow.tools) {
      errors.push("Missing required field: tools");
    } else if (!Array.isArray(workflow.tools)) {
      errors.push('Field "tools" must be an array');
    } else {
      // Validate each tool
      workflow.tools.forEach((tool, index) => {
        if (typeof tool !== "object" || tool === null) {
          errors.push(`Tool at index ${index} must be an object`);
          return;
        }

        const t = tool as Partial<Tool>;
        if (!t.id)
          errors.push(`Tool at index ${index} missing required field: id`);
        if (!t.type)
          errors.push(`Tool at index ${index} missing required field: type`);
        // engine is optional, but if present must be a string
        if (t.engine !== undefined && typeof t.engine !== "string")
          errors.push(`Tool at index ${index} field "engine" must be a string if present`);
        if (typeof t.x !== "number")
          errors.push(`Tool at index ${index} field "x" must be a number`);
        if (typeof t.y !== "number")
          errors.push(`Tool at index ${index} field "y" must be a number`);
        if (!t.config)
          errors.push(`Tool at index ${index} missing required field: config`);
        if (!t.sockets || !Array.isArray(t.sockets)) {
          errors.push(
            `Tool at index ${index} field "sockets" must be an array`
          );
        } else {
          // Validate sockets
          t.sockets.forEach((socket, socketIndex) => {
            if (typeof socket !== "object" || socket === null) {
              errors.push(
                `Tool ${index} socket ${socketIndex} must be an object`
              );
              return;
            }
            const s = socket as unknown as Record<string, unknown>;
            if (typeof s.id !== "string") {
              errors.push(
                `Tool ${index} socket ${socketIndex} field "id" must be a string`
              );
            }
            if (s.direction !== "input" && s.direction !== "output") {
              errors.push(
                `Tool ${index} socket ${socketIndex} field "direction" must be "input" or "output"`
              );
            }
            // 'multiple' is optional, only validate if present
            if (s.multiple !== undefined && typeof s.multiple !== "boolean") {
              errors.push(
                `Tool ${index} socket ${socketIndex} field "multiple" must be a boolean if present`
              );
            }
            // 'type' is optional, only validate if present
            if (s.type !== undefined && typeof s.type !== "string") {
              errors.push(
                `Tool ${index} socket ${socketIndex} field "type" must be a string if present`
              );
            }
          });
        }
      });
    }

    if (!workflow.wires) {
      errors.push("Missing required field: wires");
    } else if (!Array.isArray(workflow.wires)) {
      errors.push('Field "wires" must be an array');
    } else {
      // Validate each wire
      workflow.wires.forEach((wire, index) => {
        if (typeof wire !== "object" || wire === null) {
          errors.push(`Wire at index ${index} must be an object`);
          return;
        }

        const w = wire as Partial<Wire>;
        if (!w.from) {
          errors.push(`Wire at index ${index} missing required field: from`);
        } else {
          if (typeof w.from.tool !== "string") {
            errors.push(`Wire ${index} field "from.tool" must be a string`);
          }
          if (typeof w.from.socket !== "string") {
            errors.push(`Wire ${index} field "from.socket" must be a string`);
          }
        }

        if (!w.to) {
          errors.push(`Wire at index ${index} missing required field: to`);
        } else {
          if (typeof w.to.tool !== "string") {
            errors.push(`Wire ${index} field "to.tool" must be a string`);
          }
          if (typeof w.to.socket !== "string") {
            errors.push(`Wire ${index} field "to.socket" must be a string`);
          }
        }
      });
    }

    // Validate optional engines block
    if (workflow.engines !== undefined) {
      if (typeof workflow.engines !== "object" || workflow.engines === null || Array.isArray(workflow.engines)) {
        errors.push('Field "engines" must be an object if present');
      }
    }

    if (errors.length === 0) {
      return { valid: true, errors: undefined };
    }
    return { valid: false, errors };
  }

  /**
   * Create an empty workflow with default metadata
   *
   * @param name - Optional workflow name
   * @returns JSON string for a new empty workflow
   *
   * @example
   * const json = WorkflowSerializer.createEmpty('My New Workflow');
   * fs.writeFile('workflow.swwf', json);
   */
  static createEmpty(name: string = "New Workflow"): string {
    const meta: WorkflowMeta = {
      name,
      description: "",
      author: "",
      workflowId: `wf_${Date.now()}`,
      created: new Date().toISOString(),
      defaultEngine: DEFAULT_ENGINE,
    };

    return this.toJSON([], [], meta);
  }

  /**
   * Check if a string appears to be JSON
   *
   * @param content - File content to check
   * @returns true if content appears to be JSON
   *
   * @example
   * const content = fs.readFile('workflow.swwf');
   * if (WorkflowSerializer.isJSON(content)) {
   *   // Parse as JSON
   * } else {
   *   // Handle invalid format
   * }
   */
  static isJSON(content: string): boolean {
    const trimmed = content.trim();
    return trimmed.startsWith("{") || trimmed.startsWith("[");
  }

  /**
   * Get the version of a workflow JSON
   *
   * @param json - JSON string to parse
   * @returns Version string or null if invalid
   */
  static getVersion(json: string): string | null {
    try {
      const data = JSON.parse(json) as Partial<WorkflowJSON>;
      return data.version || null;
    } catch {
      return null;
    }
  }

  /**
   * Extract the upstream subgraph for a given tool.
   * 
   * Returns only the tools and wires that are upstream dependencies
   * of the target tool (including the target tool itself).
   * This is useful for previewing a tool without downstream errors
   * affecting the request.
   *
   * @param tools - All tools in the workflow
   * @param wires - All wires in the workflow
   * @param targetToolId - The tool to extract subgraph for
   * @returns Filtered tools and wires containing only upstream dependencies
   *
   * @example
   * const { tools: upstreamTools, wires: upstreamWires } = 
   *   WorkflowSerializer.extractUpstreamSubgraph(tools, wires, 'filter1');
   */
  static extractUpstreamSubgraph(
    tools: Tool[],
    wires: Wire[],
    targetToolId: string
  ): { tools: Tool[]; wires: Wire[] } {
    // Build set of required tool IDs by traversing upstream from target
    const requiredToolIds = new Set<string>();
    const queue: string[] = [targetToolId];

    while (queue.length > 0) {
      const currentToolId = queue.shift()!;
      
      if (requiredToolIds.has(currentToolId)) {
        continue; // Already processed
      }
      
      requiredToolIds.add(currentToolId);

      // Find all wires that feed into this tool
      for (const wire of wires) {
        if (wire.to.tool === currentToolId) {
          // Add the source tool to the queue
          queue.push(wire.from.tool);
        }
      }
    }

    // Filter tools to only include required ones
    const filteredTools = tools.filter(tool => requiredToolIds.has(tool.id));

    // Filter wires to only include those between required tools
    const filteredWires = wires.filter(
      wire => requiredToolIds.has(wire.from.tool) && requiredToolIds.has(wire.to.tool)
    );

    return {
      tools: filteredTools,
      wires: filteredWires,
    };
  }
}
