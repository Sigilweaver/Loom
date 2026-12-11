import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { mockPlatformBackend } from '../../../test-setup';
import { ServerStartupGate, STATUS_POLL_MS } from '../ServerStartupGate';
import { getShellServerUrl, setShellServerUrl } from '../../../api/serverUrl';

afterEach(() => {
  vi.useRealTimers();
  mockPlatformBackend.status.mockReset();
  mockPlatformBackend.status.mockResolvedValue({ state: 'external' });
  setShellServerUrl(null);
});

function renderGate() {
  return render(
    <ServerStartupGate>
      <p>the app</p>
    </ServerStartupGate>,
  );
}

describe('ServerStartupGate', () => {
  it('renders the app at once when the shell runs no Server', async () => {
    renderGate();
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(getShellServerUrl()).toBeNull();
  });

  it('shows a starting screen until the Server is ready, then uses its URL', async () => {
    vi.useFakeTimers();
    mockPlatformBackend.status
      .mockResolvedValueOnce({ state: 'starting' })
      .mockResolvedValueOnce({ state: 'starting' })
      .mockResolvedValue({ state: 'ready', url: 'http://localhost:31337' });

    renderGate();
    await act(async () => {});
    expect(screen.getByText('Starting the Loom server')).toBeInTheDocument();
    expect(screen.queryByText('the app')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 2);
    });
    expect(screen.getByText('the app')).toBeInTheDocument();
    expect(getShellServerUrl()).toBe('http://localhost:31337');
    expect(mockPlatformBackend.status).toHaveBeenCalledTimes(3);
  });

  it('says why when the Server could not start', async () => {
    mockPlatformBackend.status.mockResolvedValue({ state: 'failed', message: 'Port trouble' });
    renderGate();
    expect(await screen.findByText('The Loom server could not start')).toBeInTheDocument();
    expect(screen.getByText('Port trouble')).toBeInTheDocument();
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
  });
});
