import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@state/settingsStore';
import { DEFAULT_SETTINGS } from '../../types/settings';
import { getApiBase, getServerUrl, setShellServerUrl, unreachableServerMessage } from '../serverUrl';

function settings(executionMode: 'bundled' | 'external' | 'hub', url: string) {
  useSettingsStore.setState({
    executionMode,
    executionModeDefaulted: false,
    backend: { ...DEFAULT_SETTINGS.backend, url },
  });
}

beforeEach(() => {
  setShellServerUrl(null);
  settings('bundled', DEFAULT_SETTINGS.backend.url);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getServerUrl', () => {
  it('defaults to the usual local Server', () => {
    expect(getServerUrl()).toBe('http://localhost:25811');
    expect(getApiBase()).toBe('http://localhost:25811/api');
  });

  it('uses the Server URL from Settings when the shell runs no Server', () => {
    settings('bundled', 'http://localhost:9000/');
    expect(getServerUrl()).toBe('http://localhost:9000');
  });

  it('follows the Server the desktop shell started, whatever its port', () => {
    setShellServerUrl('http://localhost:31337');
    expect(getServerUrl()).toBe('http://localhost:31337');
    expect(getApiBase()).toBe('http://localhost:31337/api');
  });

  it('prefers an external Server the user chose over the bundled one', () => {
    setShellServerUrl('http://localhost:31337');
    settings('external', 'http://my-server:25811');
    expect(getServerUrl()).toBe('http://my-server:25811');
  });

  it('falls back to the shell or default when external mode has no URL', () => {
    settings('external', '  ');
    expect(getServerUrl()).toBe('http://localhost:25811');
    setShellServerUrl('http://localhost:31337');
    expect(getServerUrl()).toBe('http://localhost:31337');
  });

  it('uses VITE_API_URL while External is only the default for a shell without a Server', () => {
    vi.stubEnv('VITE_API_URL', 'http://build-server:8001/api');
    settings('external', DEFAULT_SETTINGS.backend.url);
    useSettingsStore.setState({ executionModeDefaulted: true });
    expect(getServerUrl()).toBe('http://build-server:8001');
  });

  it('prefers a Server URL the user chose over VITE_API_URL', () => {
    vi.stubEnv('VITE_API_URL', 'http://build-server:8001/api');
    settings('external', 'http://my-server:25811');
    useSettingsStore.setState({ executionModeDefaulted: false });
    expect(getServerUrl()).toBe('http://my-server:25811');
  });

  it('works as a store selector', () => {
    expect(
      getServerUrl({
        executionMode: 'external',
        executionModeDefaulted: false,
        backend: { url: 'http://picked:1/' },
      }),
    ).toBe('http://picked:1');
  });

  it('honours VITE_API_URL when the build sets it', () => {
    vi.stubEnv('VITE_API_URL', 'http://localhost:8001/api');
    expect(getServerUrl()).toBe('http://localhost:8001');
    expect(getApiBase()).toBe('http://localhost:8001/api');
  });
});

describe('unreachableServerMessage', () => {
  it('names the address and where to change it', () => {
    expect(unreachableServerMessage('http://my-server:25811/')).toBe(
      "Can't reach the Loom Server at http://my-server:25811. Check that it is running " +
        'and that the address is right in Settings > Execution.'
    );
  });

  it('says the bundled Server may have stopped when that is the one', () => {
    setShellServerUrl('http://localhost:31337');
    const message = unreachableServerMessage('http://localhost:31337');
    expect(message).toContain("Can't reach the Loom Server at http://localhost:31337");
    expect(message).toContain('restart Studio');
    expect(message).toContain('Settings > Execution');
  });

  it('in Hub mode points to the Hub, not to a Settings field that is not there', () => {
    settings('hub', DEFAULT_SETTINGS.backend.url);
    const message = unreachableServerMessage('http://hub-picked:25811');
    expect(message).toContain("Can't reach the Loom Server at http://hub-picked:25811");
    expect(message).toContain('Hub administrator');
    expect(message).not.toContain('Settings > Execution');
  });
});
