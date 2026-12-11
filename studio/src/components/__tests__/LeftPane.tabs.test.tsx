import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';

vi.mock('../shell/ResizablePanel', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../shell/ToolPalette', () => ({ default: () => <div>palette</div> }));
vi.mock('../shell/SettingsPane', () => ({ default: () => <div>settings pane</div> }));
vi.mock('../workflow/WorkflowConfiguration', () => ({ default: () => <div>workflow config</div> }));
vi.mock('../workflow/WorkflowViewer', () => ({ default: () => <div>code viewer</div> }));
vi.mock('../ai/AIChatPanel', () => ({ default: () => <div>ai chat</div> }));

import LeftPane from '../LeftPane';
import { useUIStore } from '@state/uiStore';
import { useAIStore } from '@state/aiStore';

describe('LeftPane tabs', () => {
  beforeEach(() => {
    useUIStore.setState({ leftPaneTab: 'tools' });
    useAIStore.setState({ enabled: false });
  });

  it('shows the panel tabs as a real tab list', () => {
    render(<LeftPane />);
    const list = screen.getByRole('tablist', { name: 'Side panel' });
    expect(list).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(screen.getByRole('tab', { name: /Tools/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('palette');
  });

  it('moves between tabs with the arrow keys', async () => {
    const user = userEvent.setup();
    render(<LeftPane />);
    screen.getByRole('tab', { name: /Tools/ }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /Workflow/ })).toHaveFocus();
    expect(useUIStore.getState().leftPaneTab).toBe('workflow');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('workflow config');
    await user.keyboard('{End}');
    expect(useUIStore.getState().leftPaneTab).toBe('settings');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('settings pane');
  });

  it('adds the AI tab only when AI is on', () => {
    useAIStore.setState({ enabled: true });
    render(<LeftPane />);
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    expect(screen.getByRole('tab', { name: /AI/ })).toBeInTheDocument();
  });
});
