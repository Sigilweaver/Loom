import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CanvasToolSelectionMenu } from '../CanvasToolSelectionMenu';

function renderMenu(props: Partial<React.ComponentProps<typeof CanvasToolSelectionMenu>> = {}) {
  const onSelectTool = vi.fn();
  const onClose = vi.fn();
  render(
    <CanvasToolSelectionMenu
      open
      coords={{ x: 100, y: 100 }}
      onSelectTool={onSelectTool}
      onClose={onClose}
      {...props}
    />,
  );
  return { onSelectTool, onClose };
}

describe('CanvasToolSelectionMenu', () => {
  it('renders nothing while closed', () => {
    render(<CanvasToolSelectionMenu open={false} coords={null} onSelectTool={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lists the categories as menu items and focuses the first one', async () => {
    renderMenu();
    const menu = await screen.findByRole('menu', { name: 'Add a tool' });
    expect(menu).toBeInTheDocument();
    const items = screen.getAllByRole('menuitem');
    // The test setup draws each icon as its name, so match the label inside the item.
    const labels = ['Favorites', 'Connect', 'Compute', 'Reshape', 'Combine'];
    expect(items).toHaveLength(labels.length);
    items.forEach((item, i) => expect(item.textContent).toContain(labels[i]));
    await waitFor(() => expect(items[0]).toHaveFocus());
  });

  it('adds a tool using only the keyboard', async () => {
    const user = userEvent.setup();
    const { onSelectTool, onClose } = renderMenu();
    await screen.findByRole('menu', { name: 'Add a tool' });
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /Favorites/ })).toHaveFocus());

    // Down to Connect, open it, and add its first tool.
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Connect/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    const submenu = await screen.findByRole('menu', { name: 'Connect tools' });
    const firstTool = submenu.querySelector<HTMLElement>('[role="menuitem"]');
    expect(firstTool).not.toBeNull();
    await waitFor(() => expect(firstTool).toHaveFocus());
    await user.keyboard('{Enter}');

    expect(onSelectTool).toHaveBeenCalledTimes(1);
    expect(onSelectTool.mock.calls[0]![0]).toBe('Input');
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Escape without adding a tool', async () => {
    const user = userEvent.setup();
    const { onSelectTool, onClose } = renderMenu();
    await screen.findByRole('menu', { name: 'Add a tool' });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
    expect(onSelectTool).not.toHaveBeenCalled();
  });

  it('only offers tools with a socket in the wanted direction', async () => {
    const user = userEvent.setup();
    renderMenu({ filterDirection: 'input' });
    await screen.findByRole('menu', { name: 'Add a tool' });
    await user.click(screen.getByRole('menuitem', { name: /Connect/ }));
    const submenu = await screen.findByRole('menu', { name: 'Connect tools' });
    const names = Array.from(submenu.querySelectorAll('[role="menuitem"]')).map((i) => i.textContent ?? '');
    // Read and Text Input have no input socket, so a wire into an input can't reach them.
    expect(names.some((n) => n.endsWith('Read'))).toBe(false);
    expect(names.some((n) => n.endsWith('Text Input'))).toBe(false);
    expect(names.length).toBeGreaterThan(0);
  });
});
