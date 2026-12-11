import { describe, expect, it } from 'vitest';
import { SAMPLE_WORKFLOWS, sampleToolsAndWires } from '../sampleWorkflows';
import { getToolDefinition } from '../tools';
import { validateWorkflow } from '@domain/workflow/services/workflowValidation';

const LAST_TOOL: Record<string, string> = {
  'sales-by-region': 'ranked',
  'tidy-contacts': 'one_per_email',
  'orders-and-customers': 'spend',
};

describe('sample workflows', () => {
  it.each(SAMPLE_WORKFLOWS.map((s) => [s.id, s] as const))(
    '%s opens like a saved file, needs no files and only asks for a Write tool',
    (id, sample) => {
      const { tools, wires } = sampleToolsAndWires(sample);
      expect(tools.some((t) => t.type === 'TextInput')).toBe(true);
      expect(tools.some((t) => t.type === 'Input')).toBe(false);
      for (const tool of tools) {
        const definition = getToolDefinition(tool.type);
        expect(definition, tool.type).toBeDefined();
        expect(tool.sockets, tool.id).toEqual(definition!.sockets);
      }
      // The result is left for the user to preview or write out.
      const issues = validateWorkflow(tools, wires).map((i) => [i.severity, i.message, i.toolId]);
      expect(issues).toEqual([
        ['error', 'Add a Write tool to run this workflow. Previews work without one.', undefined],
        ['warning', "Nothing uses this tool's output. Connect it to another tool or a Write tool.", LAST_TOOL[id]],
      ]);
    }
  );

  it('renames tools whose ids are already on the canvas, wires included', () => {
    const sample = SAMPLE_WORKFLOWS.find((s) => s.id === 'sales-by-region')!;
    const { tools, wires } = sampleToolsAndWires(sample, new Set(['sales', 'revenue_2']));
    expect(tools.map((t) => t.id)).toEqual(['sales_2', 'revenue', 'by_region', 'ranked']);
    expect(wires[0]).toEqual({ from: { tool: 'sales_2', socket: 'output' }, to: { tool: 'revenue', socket: 'input' } });
  });

  it('gives each sample a unique id and a description', () => {
    expect(new Set(SAMPLE_WORKFLOWS.map((s) => s.id)).size).toBe(SAMPLE_WORKFLOWS.length);
    for (const sample of SAMPLE_WORKFLOWS) expect(sample.description.length).toBeGreaterThan(10);
  });
});
