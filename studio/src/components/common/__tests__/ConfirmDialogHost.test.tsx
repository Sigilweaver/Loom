import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConfirmDialogHost from '../ConfirmDialogHost';
import { confirmAction, useConfirmStore } from '@state/confirmStore';

describe('ConfirmDialogHost', () => {
  beforeEach(() => {
    useConfirmStore.setState({ pending: null });
  });

  it('shows the question and resolves true on the confirm button', async () => {
    const user = userEvent.setup();
    render(<ConfirmDialogHost />);
    const answer = confirmAction({
      title: 'Delete the connection "warehouse"?',
      message: 'Workflows that use it will no longer be able to connect.',
      confirmLabel: 'Delete connection',
      destructive: true,
    });

    const dialog = await screen.findByRole('alertdialog', { name: 'Delete the connection "warehouse"?' });
    expect(dialog).toHaveTextContent('Workflows that use it will no longer be able to connect.');
    // Cancel has focus first, so Enter alone never confirms.
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Delete connection' }));
    await expect(answer).resolves.toBe(true);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('resolves false on Cancel and on Escape', async () => {
    const user = userEvent.setup();
    render(<ConfirmDialogHost />);

    const first = confirmAction({ title: 'Reset settings?', confirmLabel: 'Reset' });
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(first).resolves.toBe(false);

    const second = confirmAction({ title: 'Reset settings?', confirmLabel: 'Reset' });
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    await expect(second).resolves.toBe(false);
  });

  it('answers an open question with false when a new one is asked', async () => {
    const first = confirmAction({ title: 'First?', confirmLabel: 'Yes' });
    const second = confirmAction({ title: 'Second?', confirmLabel: 'Yes' });
    await expect(first).resolves.toBe(false);
    expect(useConfirmStore.getState().pending?.title).toBe('Second?');
    useConfirmStore.getState().answer(true);
    await expect(second).resolves.toBe(true);
  });
});
