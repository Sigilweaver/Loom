import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@state/settingsStore';
import { DEFAULT_SETTINGS } from '../../types/settings';
import { getApiBase, getServerUrl, setShellServerUrl } from '../serverUrl';

function settings(executionMode: 'bundled' | 'external' | 'hub', url: string) {
  useSettingsStore.setState({ executionMode, backend: { ...DEFAULT_SETTINGS.backend, url } });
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

  it('honours VITE_API_URL when the build sets it', () => {
    vi.stubEnv('VITE_API_URL', 'http://localhost:8001/api');
    expect(getServerUrl()).toBe('http://localhost:8001');
    expect(getApiBase()).toBe('http://localhost:8001/api');
  });
});
