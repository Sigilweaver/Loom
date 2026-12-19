import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSettingsStore } from '@state/settingsStore';
import { DEFAULT_SETTINGS } from '../../../types/settings';
import { setShellServerUrl } from '../../../api/serverUrl';
import { ConnectServerPrompt, ServerStatusPanel } from '../ServerConnection';

const fetchMock = vi.fn();

function healthy(): Response {
  return new Response(JSON.stringify({ status: 'healthy', version: '1.4.0' }), { status: 200 });
}

function settings(executionMode: 'bundled' | 'external' | 'hub', url = DEFAULT_SETTINGS.backend.url) {
  useSettingsStore.setState({
    ...DEFAULT_SETTINGS,
    executionMode,
    backend: { ...DEFAULT_SETTINGS.backend, url },
    loaded: true,
    bundledServer: false,
    executionModeDefaulted: false,
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  setShellServerUrl(null);
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ServerStatusPanel', () => {
  it('checks the Server and says Connected only when it answers', async () => {
    settings('external', 'http://my-server:25811');
    let answer: (r: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (answer = resolve)));

    render(<ServerStatusPanel />);

    expect(await screen.findByRole('status', { name: 'Server status' })).toHaveTextContent(
      'Checking http://my-server:25811'
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    answer(healthy());
    expect(await screen.findByText(/Connected/)).toBeInTheDocument();
    expect(screen.getByText('http://my-server:25811')).toBeInTheDocument();
  });

  it("says Can't reach, and where to fix it, when nothing answers", async () => {
    settings('external', 'http://nowhere:25811');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<ServerStatusPanel />);

    expect(await screen.findByText("Can't reach")).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Server status' })).toHaveTextContent('Settings > Execution');
    expect(screen.queryByText(/Connected/)).not.toBeInTheDocument();
  });

  it('checks again on Test', async () => {
    const user = userEvent.setup();
    settings('external', 'http://my-server:25811');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(healthy());

    render(<ServerStatusPanel />);
    await screen.findByText("Can't reach");

    await user.click(screen.getByRole('button', { name: 'Test the connection to the Server' }));
    expect(await screen.findByText(/Connected/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('ConnectServerPrompt', () => {
  it('asks for a Server when External mode starts and nothing answers', async () => {
    settings('external');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<ConnectServerPrompt />);

    expect(await screen.findByRole('dialog', { name: 'Connect to a Loom Server' })).toBeInTheDocument();
    expect(screen.getByLabelText('Server URL')).toHaveValue('http://localhost:25811');
  });

  it('stays out of the way when the Server answers', async () => {
    settings('external');
    fetchMock.mockResolvedValue(healthy());

    render(<ConnectServerPrompt />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('never checks in Bundled or Hub mode', async () => {
    for (const mode of ['bundled', 'hub'] as const) {
      settings(mode);
      const { unmount } = render(<ConnectServerPrompt />);
      await new Promise((r) => setTimeout(r, 0));
      unmount();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('tests an address, then saves it as an explicit External choice and closes', async () => {
    const user = userEvent.setup();
    settings('external');
    useSettingsStore.setState({ executionModeDefaulted: true });
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<ConnectServerPrompt />);
    const field = await screen.findByLabelText('Server URL');
    await user.clear(field);
    await user.type(field, 'http://team-server:25811');

    fetchMock.mockResolvedValue(healthy());
    await user.click(screen.getByRole('button', { name: 'Test the Server URL' }));
    expect(await screen.findByText(/Connected/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]![0]).toBe('http://team-server:25811/api/health/');

    await user.click(screen.getByRole('button', { name: 'Save the Server URL' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const state = useSettingsStore.getState();
    expect(state.backend.url).toBe('http://team-server:25811');
    expect(state.executionMode).toBe('external');
    expect(state.executionModeDefaulted).toBe(false);
  });

  it('stays open with the reason when the saved address does not answer', async () => {
    const user = userEvent.setup();
    settings('external');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<ConnectServerPrompt />);
    const field = await screen.findByLabelText('Server URL');
    await user.clear(field);
    await user.type(field, 'http://wrong:1');
    await user.click(screen.getByRole('button', { name: 'Save the Server URL' }));

    await waitFor(() =>
      expect(screen.getByRole('status', { name: 'Server status' })).toHaveTextContent(
        "Can't reach the Loom Server at http://wrong:1"
      )
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(useSettingsStore.getState().backend.url).toBe('http://wrong:1');
  });
});
