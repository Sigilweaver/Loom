import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { useCallback, useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { JoinConfiguration } from '../JoinConfiguration';
import { Tool, Wire, WorkflowMeta, ToolConfig } from '@domain/workflow/entities/workflow';
import * as hooks from '@api/hooks';
import { useWorkflowStore } from '@state/workflowStore';
import { JoinSockets } from '@domain/workflow/constants/socketIds';

// Mock the hooks
vi.mock('@api/hooks', () => ({
  useMetadata: vi.fn(() => ({
    metadata: null,
    columns: [],
    fetchMetadata: vi.fn(),
    loading: false,
    error: null,
  })),
}));

// Mock WorkflowSerializer
vi.mock('@domain/workflow/services/WorkflowSerializer', () => ({
  WorkflowSerializer: {
    extractUpstreamSubgraph: vi.fn(() => ({ tools: [], wires: [] })),
    toJSON: vi.fn(() => '{}'),
  },
}));

describe('JoinConfiguration', () => {
  const defaultConfig: ToolConfig = {
    joinType: 'inner',
    leftKeys: [],
    rightKeys: [],
  };

  const defaultProps = {
    config: defaultConfig,
    onChange: vi.fn(),
    toolId: 'join1',
    tools: [] as Tool[],
    wires: [] as Wire[],
    workflowMeta: {
      workflowId: 'test',
      name: 'Test',
      description: '',
      author: '',
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
    } as WorkflowMeta,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders info section', () => {
    render(<JoinConfiguration {...defaultProps} />);
    expect(screen.getByText('Join Tool')).toBeInTheDocument();
    expect(screen.getByText(/Combines two datasets/)).toBeInTheDocument();
  });

  it('shows an upstream error for the input that could not be read', () => {
    const input: Tool = { id: 'input1', type: 'Input', x: 0, y: 0, config: {}, sockets: [] };
    useWorkflowStore.setState({ tools: [input], wires: [], selectedTool: null });
    // Each useMetadata instance answers for the socket its panel asked about.
    const bySocket: Record<string, Partial<ReturnType<typeof hooks.useMetadata>>> = {
      [JoinSockets.INPUT_LEFT]: {
        columns: [],
        error: 'File not found: /data/orders.csv',
        errorToolId: 'input1',
      },
      [JoinSockets.INPUT_RIGHT]: {
        columns: [{ name: 'id', dtype: 'Int64', nullable: true }],
        error: null,
        errorToolId: null,
      },
    };
    const original = vi.mocked(hooks.useMetadata).getMockImplementation()!;
    vi.mocked(hooks.useMetadata).mockImplementation(() => {
      const [socket, setSocket] = useState<string | null>(null);
      const fetchMetadata = useCallback(async (_tool: string, _workflow: unknown, socketId: string) => {
        setSocket(socketId);
      }, []);
      return {
        metadata: null,
        columns: [],
        loading: false,
        error: null,
        errorToolId: null,
        ...(socket ? bySocket[socket] : {}),
        fetchMetadata,
      } as ReturnType<typeof hooks.useMetadata>;
    });
    onTestFinished(() => {
      vi.mocked(hooks.useMetadata).mockImplementation(original);
    });
    const wires: Wire[] = [
      { from: { tool: 'input1', socket: 'output' }, to: { tool: 'join1', socket: JoinSockets.INPUT_LEFT } },
      { from: { tool: 'input2', socket: 'output' }, to: { tool: 'join1', socket: JoinSockets.INPUT_RIGHT } },
    ];
    render(<JoinConfiguration {...defaultProps} wires={wires} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Read has a problem, so this tool can\'t list the columns of its Left (L) input.');
    expect(alert).toHaveTextContent('File not found: /data/orders.csv');
    expect(screen.getByRole('button', { name: 'Select Read for the Left (L) input' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry the Left (L) input' })).toBeInTheDocument();
  });

  it('shows connection warning when no inputs connected', () => {
    render(<JoinConfiguration {...defaultProps} />);
    expect(screen.getByText(/Connect both inputs/)).toBeInTheDocument();
  });

  it('shows left connection warning when only right connected', () => {
    const wires: Wire[] = [
      {
        from: { tool: 'input1', socket: 'output' },
        to: { tool: 'join1', socket: 'input-right' },
      },
    ];
    render(<JoinConfiguration {...defaultProps} wires={wires} />);
    expect(screen.getByText(/Connect the Left/)).toBeInTheDocument();
  });

  it('shows right connection warning when only left connected', () => {
    const wires: Wire[] = [
      {
        from: { tool: 'input1', socket: 'output' },
        to: { tool: 'join1', socket: 'input-left' },
      },
    ];
    render(<JoinConfiguration {...defaultProps} wires={wires} />);
    expect(screen.getByText(/Connect the Right/)).toBeInTheDocument();
  });

  it('always shows a blank row for adding new keys', () => {
    const wires: Wire[] = [
      {
        from: { tool: 'input1', socket: 'output' },
        to: { tool: 'join1', socket: 'input-left' },
      },
      {
        from: { tool: 'input2', socket: 'output' },
        to: { tool: 'join1', socket: 'input-right' },
      },
    ];
    render(<JoinConfiguration {...defaultProps} wires={wires} />);
    
    // Should have one blank row (2 dropdowns)
    const selects = screen.getAllByRole('combobox');
    expect(selects.length).toBe(2);
  });

  it('shows populated rows plus one blank row', () => {
    const config: ToolConfig = {
      joinType: 'inner',
      leftKeys: ['id'],
      rightKeys: ['user_id'],
    };
    
    const wires: Wire[] = [
      {
        from: { tool: 'input1', socket: 'output' },
        to: { tool: 'join1', socket: 'input-left' },
      },
      {
        from: { tool: 'input2', socket: 'output' },
        to: { tool: 'join1', socket: 'input-right' },
      },
    ];
    render(<JoinConfiguration {...defaultProps} config={config} wires={wires} />);
    
    // Should have 2 rows (1 populated + 1 blank) = 4 dropdowns
    const selects = screen.getAllByRole('combobox');
    expect(selects.length).toBe(4);
  });

  it('renders suffix input with default value', () => {
    render(<JoinConfiguration {...defaultProps} />);
    const suffixInput = screen.getByPlaceholderText('_right');
    expect(suffixInput).toBeInTheDocument();
    expect(suffixInput).toHaveValue('_right');
  });

  it('calls onChange when suffix is changed', () => {
    const onChange = vi.fn();
    render(<JoinConfiguration {...defaultProps} onChange={onChange} />);
    
    const suffixInput = screen.getByPlaceholderText('_right');
    fireEvent.change(suffixInput, { target: { value: '_r' } });
    fireEvent.blur(suffixInput);
    
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        rightSuffix: '_r',
      })
    );
  });

  it('renders key pair dropdowns when inputs connected', () => {
    const wires: Wire[] = [
      {
        from: { tool: 'input1', socket: 'output' },
        to: { tool: 'join1', socket: 'input-left' },
      },
      {
        from: { tool: 'input2', socket: 'output' },
        to: { tool: 'join1', socket: 'input-right' },
      },
    ];
    render(<JoinConfiguration {...defaultProps} wires={wires} />);
    
    // Should have column headers
    expect(screen.getByText('Left Column')).toBeInTheDocument();
    expect(screen.getByText('Right Column')).toBeInTheDocument();
    
    // Should have two dropdowns (left and right)
    const selects = screen.getAllByRole('combobox');
    expect(selects.length).toBe(2);
  });

  it('shows warning when key counts mismatch', () => {
    const config: ToolConfig = {
      joinType: 'inner',
      leftKeys: ['id'],
      rightKeys: [],
    };
    
    const wires: Wire[] = [
      {
        from: { tool: 'input1', socket: 'output' },
        to: { tool: 'join1', socket: 'input-left' },
      },
      {
        from: { tool: 'input2', socket: 'output' },
        to: { tool: 'join1', socket: 'input-right' },
      },
    ];
    
    render(<JoinConfiguration {...defaultProps} config={config} wires={wires} />);
    expect(screen.getByText(/must have the same count/)).toBeInTheDocument();
  });
});
