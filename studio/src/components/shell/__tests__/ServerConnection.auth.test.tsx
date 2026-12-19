import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useSettingsStore } from '@state/settingsStore';
import { DEFAULT_SETTINGS } from '../../../types/settings';
import { setShellServerUrl } from '../../../api/serverUrl';
import { ConnectServerPrompt } from '../ServerConnection';

let finishAuth: () => void = () => {};
let authDone: Promise<void> = Promise.resolve();

vi.mock('@api/backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/backend')>()),
  whenAuthInitialized: () => authDone,
}));

const fetchMock = vi.fn();

beforeEach(() => {
  authDone = new Promise<void>((resolve) => (finishAuth = resolve));
  fetchMock.mockReset();
  fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetchMock);
  setShellServerUrl(null);
  useSettingsStore.setState({
    ...DEFAULT_SETTINGS,
    executionMode: 'external',
    loaded: true,
    bundledServer: false,
    executionModeDefaulted: false,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ConnectServerPrompt at start', () => {
  it('checks the Server only once the session token has loaded', async () => {
    render(<ConnectServerPrompt />);
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchMock).not.toHaveBeenCalled();

    finishAuth();
    expect(await screen.findByRole('dialog', { name: 'Connect to a Loom Server' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
