import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Tool, ToolContainer } from '@domain/workflow/entities/workflow';
import { TOOL_DEFINITIONS } from '@data/tools';
import { CanvasCommandPalette } from '../CanvasCommandPalette';

const tools: Tool[] = [{ id: 't1', type: 'Filter', x: 0, y: 0, config: {}, sockets: [] }];
const containers: ToolContainer[] = [
  { id: 'c1', title: 'Inputs', color: 'blue', x: 0, y: 0, width: 200, height: 150, toolIds: ['t1'] },
];

function setup(extra: { insertAfterName?: string } = {}) {
  const props = {
    ...extra,
    open: true,
    onOpenChange: vi.fn(),
    tools,
    containers,
    definitions: TOOL_DEFINITIONS,
    onJumpToTool: vi.fn(),
    onJumpToContainer: vi.fn(),
    onInsertTool: vi.fn(),
  };
  render(<CanvasCommandPalette {...props} />);
  return { props, input: screen.getByRole('combobox', { name: /search the canvas/i }) };
}

describe('CanvasCommandPalette', () => {
  it('jumps to a container with Enter', () => {
    const { props, input } = setup();
    fireEvent.change(input, { target: { value: 'inputs' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onJumpToContainer).toHaveBeenCalledWith('c1');
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('moves with the arrow keys and inserts a tool', () => {
    const { props, input } = setup();
    fireEvent.change(input, { target: { value: 'filter' } });
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onInsertTool).toHaveBeenCalledWith('Filter');
  });

  it('jumps to a canvas tool on click', () => {
    const { props, input } = setup();
    fireEvent.change(input, { target: { value: 'filter' } });
    fireEvent.click(screen.getAllByRole('option')[0]!);
    expect(props.onJumpToTool).toHaveBeenCalledWith('t1');
  });

  it('says when nothing matches', () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: 'qqqqzz' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText(/No matches/)).toBeInTheDocument();
  });

  it('says a new tool goes after the selected tool when it takes an input', () => {
    const { input } = setup({ insertAfterName: 'Read' });
    fireEvent.change(input, { target: { value: 'dedupe' } });
    const unique = screen.getByRole('option', { name: /Unique/ });
    expect(unique).toHaveTextContent('Insert after Read');
    expect(unique).toHaveTextContent('Remove duplicate rows');
    fireEvent.change(input, { target: { value: 'text input' } });
    expect(screen.getByRole('option', { name: /Text Input/ })).not.toHaveTextContent('Insert after');
  });
});
