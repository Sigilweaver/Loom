/**
 * The "Allow this local model server" control under an OpenAI-compatible Base
 * URL: offered for local addresses with the built-in Server, replaced by what
 * to ask the admin for with any other Server, and absent for public addresses.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockPlatformBackend } from '../../../test-setup';
import { setShellServerUrl } from '@api/serverUrl';
import { useSettingsStore } from '@state/settingsStore';
import { useLocalModelServers } from '../../../ai/localModels';
import LocalModelServerAccess from '../LocalModelServerAccess';

const BUILT_IN = 'http://localhost:25811';

beforeEach(() => {
  setShellServerUrl(BUILT_IN);
  useSettingsStore.setState({ executionMode: 'bundled', executionModeDefaulted: false });
  useLocalModelServers.setState({ origins: [], loaded: false, saving: false, error: null, restartFailed: false });
  mockPlatformBackend.status.mockReset().mockResolvedValue({ state: 'external' });
  mockPlatformBackend.retry.mockReset().mockResolvedValue(undefined);
  mockPlatformBackend.localModelServers.mockReset().mockResolvedValue([]);
  mockPlatformBackend.setLocalModelServers.mockReset().mockResolvedValue({ state: 'ready', url: BUILT_IN });
});

afterEach(() => {
  setShellServerUrl(null);
});

describe('LocalModelServerAccess', () => {
  it('is off by default and allows the exact origin in one click', async () => {
    mockPlatformBackend.localModelServers
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(['http://localhost:11434']);
    render(<LocalModelServerAccess baseUrl="http://localhost:11434/v1" />);

    const box = screen.getByRole('checkbox', { name: /Allow this local model server/ });
    await waitFor(() => expect(box).not.toBeDisabled());
    expect(box).not.toBeChecked();
    expect(screen.getByText(/model server on this computer at http:\/\/localhost:11434/)).toBeInTheDocument();

    fireEvent.click(box);
    await waitFor(() => expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalledWith(['http://localhost:11434']));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /Allow this local model server/ })).toBeChecked());
  });

  it('uses the default address when no Base URL is set', async () => {
    mockPlatformBackend.localModelServers.mockResolvedValue(['http://localhost:11434']);
    render(<LocalModelServerAccess baseUrl="" />);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /Allow this local model server/ })).toBeChecked());
  });

  it('warns before allowing a local network address, and leaves it off', async () => {
    render(<LocalModelServerAccess baseUrl="http://192.168.1.20:1234/v1" />);
    const box = screen.getByRole('checkbox', { name: /Allow this local model server/ });
    await waitFor(() => expect(box).not.toBeDisabled());
    expect(box).not.toBeChecked();
    expect(screen.getByText(/is on your local network, not this computer/)).toBeInTheDocument();
    expect(mockPlatformBackend.setLocalModelServers).not.toHaveBeenCalled();
  });

  it('lists other allowed servers so they can be removed', async () => {
    mockPlatformBackend.localModelServers.mockResolvedValue(['http://localhost:1234', 'http://localhost:11434']);
    render(<LocalModelServerAccess baseUrl="http://localhost:11434/v1" />);
    const remove = await screen.findByRole('button', { name: 'Stop allowing http://localhost:1234' });
    fireEvent.click(remove);
    await waitFor(() => expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalledWith(['http://localhost:11434']));
  });

  it('shows why a change failed', async () => {
    mockPlatformBackend.setLocalModelServers.mockRejectedValueOnce(new Error('The Loom server is starting. Try again in a moment.'));
    render(<LocalModelServerAccess baseUrl="http://localhost:11434/v1" />);
    const box = screen.getByRole('checkbox', { name: /Allow this local model server/ });
    await waitFor(() => expect(box).not.toBeDisabled());
    fireEvent.click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('The Loom server is starting');
  });

  it('says what to ask the admin for with another Server', () => {
    setShellServerUrl(null);
    useSettingsStore.setState({
      executionMode: 'external',
      backend: { ...useSettingsStore.getState().backend, url: 'https://loom.example.com' },
    });
    render(<LocalModelServerAccess baseUrl="http://localhost:11434/v1" />);
    expect(screen.queryByRole('checkbox')).toBeNull();
    const note = screen.getByTestId('local-model-server-note');
    expect(note).toHaveTextContent('https://loom.example.com');
    expect(note).toHaveTextContent('http://localhost:11434 to AI_ALLOWED_PRIVATE_UPSTREAMS');
    expect(note).toHaveTextContent('localhost means the computer that Server runs on');
    expect(mockPlatformBackend.localModelServers).not.toHaveBeenCalled();
  });

  it('is absent for a public address when nothing is allowed', async () => {
    const { container } = render(<LocalModelServerAccess baseUrl="https://llm.example.com/v1" />);
    await waitFor(() => expect(mockPlatformBackend.localModelServers).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('still lists the allowed servers, with Remove, for a public address', async () => {
    mockPlatformBackend.localModelServers.mockResolvedValue(['http://localhost:11434']);
    render(<LocalModelServerAccess baseUrl="https://llm.example.com/v1" />);
    const remove = await screen.findByRole('button', { name: 'Stop allowing http://localhost:11434' });
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(remove);
    await waitFor(() => expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalledWith([]));
  });

  it('leaves the list to the main Base URL field when asked to', async () => {
    mockPlatformBackend.localModelServers.mockResolvedValue(['http://localhost:11434']);
    useLocalModelServers.setState({ origins: ['http://localhost:11434'], loaded: true });
    const { container } = render(<LocalModelServerAccess baseUrl="https://llm.example.com/v1" alwaysListAllowed={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is absent for a name that is not a recognised local address', () => {
    useLocalModelServers.setState({ loaded: true });
    const { container } = render(<LocalModelServerAccess baseUrl="http://gpu.tailnet.ts.net:11434/v1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says a restart can take a while', async () => {
    render(<LocalModelServerAccess baseUrl="http://localhost:11434/v1" />);
    expect(await screen.findByText(/can take up to about a minute/)).toBeInTheDocument();
  });

  it('offers Retry when the built-in Server did not come back', async () => {
    mockPlatformBackend.setLocalModelServers.mockResolvedValueOnce({ state: 'failed', message: 'Server process exited before becoming ready' });
    mockPlatformBackend.status.mockResolvedValue({ state: 'ready', url: BUILT_IN });
    render(<LocalModelServerAccess baseUrl="http://localhost:11434/v1" />);
    const box = screen.getByRole('checkbox', { name: /Allow this local model server/ });
    await waitFor(() => expect(box).not.toBeDisabled());
    fireEvent.click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('did not restart: Server process exited before becoming ready.');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mockPlatformBackend.retry).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
