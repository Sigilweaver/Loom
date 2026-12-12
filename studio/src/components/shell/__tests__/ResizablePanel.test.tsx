import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ResizablePanel, { RESIZE_STEP, resetPanelWidths } from '../ResizablePanel';

const panel = (key?: string) => (
  <ResizablePanel defaultWidth={400} minWidth={300} maxWidth={500} {...(key ? { widthKey: key } : {})}>
    <p>content</p>
  </ResizablePanel>
);

describe('ResizablePanel', () => {
  afterEach(() => resetPanelWidths());

  it('resizes with the arrow keys within its limits', () => {
    render(panel());
    const handle = screen.getByRole('separator', { name: 'Resize panel' });
    expect(handle).toHaveAttribute('aria-valuenow', '400');
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle).toHaveAttribute('aria-valuenow', String(400 + RESIZE_STEP));
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(handle).toHaveAttribute('aria-valuenow', String(400 + RESIZE_STEP - RESIZE_STEP * 4));
    fireEvent.keyDown(handle, { key: 'Home' });
    expect(handle).toHaveAttribute('aria-valuenow', '300');
    fireEvent.keyDown(handle, { key: 'End' });
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(500);
  });

  it('resets to the default width on double-click', () => {
    render(panel());
    const handle = screen.getByRole('separator');
    fireEvent.keyDown(handle, { key: 'Home' });
    fireEvent.doubleClick(handle);
    expect(handle).toHaveAttribute('aria-valuenow', '400');
  });

  it('keeps the width for panels that share a key', () => {
    const { unmount } = render(panel('side'));
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'Home' });
    unmount();
    render(panel('side'));
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '300');
  });

  it('shrinks to fit a narrower window', () => {
    const original = window.innerWidth;
    render(panel());
    const handle = screen.getByRole('separator');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
    fireEvent(window, new Event('resize'));
    expect(handle).toHaveAttribute('aria-valuenow', '360');
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: original });
  });
});
