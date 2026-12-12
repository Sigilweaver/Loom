import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useAIStore, getAIMode } from '@state/aiStore';
import AIModesSection from '../AIModesSection';

afterEach(() => {
  useAIStore.setState({ enabled: false, externalAgentAccess: false });
  localStorage.clear();
});

describe('AIModesSection', () => {
  it.each([
    [false, false, 'manual', 'Manual'],
    [false, true, 'external', 'External agent only'],
    [true, false, 'builtin', 'Built-in AI only'],
    [true, true, 'both', 'Built-in AI and external agent'],
  ] as const)('built-in %s, external %s is %s', (enabled, externalAgentAccess, mode, label) => {
    expect(getAIMode({ enabled, externalAgentAccess })).toBe(mode);
    useAIStore.setState({ enabled, externalAgentAccess });
    render(<AIModesSection externalAgentDetails={<div data-testid="details" />} />);
    expect(screen.getByTestId('ai-mode-label').textContent).toBe(label);
    expect(screen.queryByTestId('details') !== null).toBe(externalAgentAccess);
  });

  it('toggles each switch on its own', () => {
    render(<AIModesSection />);
    fireEvent.click(screen.getByRole('checkbox', { name: /External agent access/ }));
    expect(useAIStore.getState()).toMatchObject({ enabled: false, externalAgentAccess: true });
    fireEvent.click(screen.getByRole('checkbox', { name: /Built-in Studio AI/ }));
    expect(useAIStore.getState()).toMatchObject({ enabled: true, externalAgentAccess: true });
    expect(screen.getByTestId('ai-mode-label').textContent).toBe('Built-in AI and external agent');
    const saved = JSON.parse(localStorage.getItem('ai-settings') ?? '{}') as Record<string, unknown>;
    expect(saved.externalAgentAccess).toBe(true);
  });
});
