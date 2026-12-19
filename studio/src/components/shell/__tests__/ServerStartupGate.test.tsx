import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockPlatformBackend } from '../../../test-setup';
import { ServerStartupGate, STATUS_POLL_MS } from '../ServerStartupGate';
import { getShellServerUrl, setShellServerUrl } from '../../../api/serverUrl';
import { useSettingsStore } from '@state/settingsStore';

afterEach(() => {
  vi.useRealTimers();
  mockPlatformBackend.status.mockReset();
  mockPlatformBackend.status.mockResolvedValue({ state: 'external' });
  mockPlatformBackend.retry.mockReset();
  mockPlatformBackend.retry.mockResolvedValue(undefined);
  setShellServerUrl(null);
  useSettingsStore.setState({ bundledServer: null });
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

  it('starts the Server again on Retry and opens the app once it is ready', async () => {
    const user = userEvent.setup();
    mockPlatformBackend.status.mockResolvedValue({ state: 'failed', message: 'Port trouble' });
    renderGate();
    await screen.findByText('The Loom server could not start');

    mockPlatformBackend.status.mockResolvedValue({ state: 'ready', url: 'http://localhost:31338' });
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(mockPlatformBackend.retry).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(getShellServerUrl()).toBe('http://localhost:31338');
  });

  it('shows the starting screen while a retry runs', async () => {
    const user = userEvent.setup();
    let finishRetry: () => void = () => {};
    mockPlatformBackend.retry.mockImplementation(
      () => new Promise<void>((resolve) => (finishRetry = resolve)),
    );
    mockPlatformBackend.status.mockResolvedValue({ state: 'failed', message: 'Port trouble' });
    renderGate();
    await user.click(await screen.findByRole('button', { name: 'Retry' }));

    expect(screen.getByText('Starting the Loom server')).toBeInTheDocument();
    mockPlatformBackend.status.mockResolvedValue({ state: 'failed', message: 'Still broken' });
    await act(async () => finishRetry());
    expect(await screen.findByText('Still broken')).toBeInTheDocument();
  });

  it("shows the Server's last output and copies it with the message", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    mockPlatformBackend.status.mockResolvedValue({
      state: 'failed',
      message: 'Server process exited before becoming ready',
      output: ['Traceback (most recent call last):', 'ImportError: no module'],
    });
    renderGate();

    await user.click(await screen.findByText('Server output (2 lines)'));
    expect(screen.getByLabelText('Server output')).toHaveTextContent('ImportError: no module');

    await user.click(screen.getByRole('button', { name: 'Copy details' }));
    expect(writeText).toHaveBeenCalledWith(
      'Server process exited before becoming ready\n\nServer output:\n' +
        'Traceback (most recent call last):\nImportError: no module',
    );
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('says so when the details cannot be copied', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    mockPlatformBackend.status.mockResolvedValue({ state: 'failed', message: 'Port trouble' });
    renderGate();

    await user.click(await screen.findByRole('button', { name: 'Copy details' }));
    expect(writeText).toHaveBeenCalledWith('Port trouble');
    expect(screen.getByRole('status')).toHaveTextContent('Could not copy');
    expect(screen.queryByText(/Server output/)).not.toBeInTheDocument();
  });

  it('tells the settings whether the shell has a bundled Server', async () => {
    mockPlatformBackend.status.mockResolvedValue({ state: 'external', bundled: false });
    const { unmount } = renderGate();
    await screen.findByText('the app');
    expect(useSettingsStore.getState().bundledServer).toBe(false);
    unmount();

    // A Full build with auto-start off runs no Server but still has one.
    mockPlatformBackend.status.mockResolvedValue({ state: 'external', bundled: true });
    renderGate();
    await screen.findByText('the app');
    expect(useSettingsStore.getState().bundledServer).toBe(true);
  });

  it('counts a Server the shell started as bundled', async () => {
    mockPlatformBackend.status.mockResolvedValue({ state: 'ready', url: 'http://localhost:31337' });
    renderGate();
    await screen.findByText('the app');
    expect(useSettingsStore.getState().bundledServer).toBe(true);
  });

  it('keeps the stored mode when the shell does not say whether it has a bundled Server', async () => {
    // What the desktop adapter returns when the status call itself fails.
    useSettingsStore.setState({ loaded: true, executionMode: 'bundled', bundledServer: null });
    mockPlatformBackend.status.mockResolvedValue({ state: 'external' });
    renderGate();
    await screen.findByText('the app');
    expect(useSettingsStore.getState().bundledServer).toBeNull();
    expect(useSettingsStore.getState().executionMode).toBe('bundled');
  });
});
