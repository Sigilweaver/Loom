import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useUIStore } from '@state/uiStore';
import BottomPane from '../BottomPane';

describe('BottomPane resize handle', () => {
  beforeEach(() => {
    useUIStore.setState({ bottomPaneOpen: true, bottomPaneHeight: 300 });
  });

  it('resizes with the arrow keys and resets on double-click', () => {
    render(<BottomPane />);
    const handle = screen.getByRole('separator', { name: 'Resize results panel' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(useUIStore.getState().bottomPaneHeight).toBe(316);
    fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true });
    expect(useUIStore.getState().bottomPaneHeight).toBe(252);
    fireEvent.doubleClick(handle);
    expect(useUIStore.getState().bottomPaneHeight).toBe(300);
  });

  it('keeps its height inside a shorter window', () => {
    const original = window.innerHeight;
    render(<BottomPane />);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 400 });
    fireEvent(window, new Event('resize'));
    expect(useUIStore.getState().bottomPaneHeight).toBe(240);
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: original });
  });
});
