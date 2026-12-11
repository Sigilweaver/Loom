/**
 * Sample workflows offered on the empty canvas.
 *
 * Each sample is a saved workflow file that starts from Text Input tools, so
 * it needs no files and runs on any Server. The Server's
 * tests/test_sample_workflows.py runs every file here and checks its result.
 */

import type { Tool, Wire } from "@domain/workflow/entities/workflow";
import { WorkflowSerializer } from "@domain/workflow/services/WorkflowSerializer";
import salesByRegion from "./samples/sales-by-region.json";
import tidyContacts from "./samples/tidy-contacts.json";
import ordersAndCustomers from "./samples/orders-and-customers.json";

export interface SampleWorkflow {
  id: string;
  /** Button label. */
  name: string;
  /** One line on what the sample shows. */
  description: string;
  /** The saved workflow file. */
  file: unknown;
}

export const SAMPLE_WORKFLOWS: SampleWorkflow[] = [
  {
    id: "sales-by-region",
    name: "Sales by region",
    description: "Calculate revenue, total it by region and sort.",
    file: salesByRegion,
  },
  {
    id: "tidy-contacts",
    name: "Tidy a contact list",
    description: "Fix spacing and case, then drop repeated emails.",
    file: tidyContacts,
  },
  {
    id: "orders-and-customers",
    name: "Match orders to customers",
    description: "Join two tables and total each customer's orders.",
    file: ordersAndCustomers,
  },
];

/**
 * The tools and wires of a sample, read the way a saved file is opened, with
 * tool ids that do not clash with `takenIds`.
 */
export function sampleToolsAndWires(
  sample: SampleWorkflow,
  takenIds: ReadonlySet<string> = new Set()
): { tools: Tool[]; wires: Wire[] } {
  const { tools, wires } = WorkflowSerializer.fromJSON(JSON.stringify(sample.file));
  const rename = new Map<string, string>();
  for (const tool of tools) {
    let id = tool.id;
    for (let n = 2; takenIds.has(id) || [...rename.values()].includes(id); n++) id = `${tool.id}_${n}`;
    rename.set(tool.id, id);
  }
  const renamed = (id: string) => rename.get(id) ?? id;
  return {
    tools: tools.map((tool) => ({ ...tool, id: renamed(tool.id) })),
    wires: wires.map((wire) => ({
      from: { ...wire.from, tool: renamed(wire.from.tool) },
      to: { ...wire.to, tool: renamed(wire.to.tool) },
    })),
  };
}
