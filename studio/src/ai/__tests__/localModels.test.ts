/**
 * Local model servers: which addresses count as local, the exact origin that
 * gets allowed, the Server's refusal turned into what to do about it, and the
 * allowed list kept by the desktop shell. No request reaches a real provider:
 * fetch is stubbed throughout.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APICallError } from 'ai';
import { mockPlatformBackend } from '../../test-setup';
import { getShellServerUrl, setShellServerUrl } from '@api/serverUrl';
import { useConfirmStore } from '@state/confirmStore';
import { useExecutionStore } from '@state/executionStore';
import { useSettingsStore } from '@state/settingsStore';
import { useAIStore } from '@state/aiStore';
import {
  hostKind,
  originKind,
  privateUpstreamMessage,
  privateUpstreamRefusal,
  RESTART_POLL_MS,
  upstreamOrigin,
  usesBuiltInServer,
  useLocalModelServers,
  withOrigin,
} from '../localModels';
import { classifyError } from '../errors';
import { fetchProviderModels, testProviderConnection } from '../providers';

const BUILT_IN = 'http://localhost:25811';
const REFUSAL =
  'Upstream URL must not target private or internal networks. To use a model server on your own machine or'
  + ' network, the Server operator can add its origin (http://127.0.0.1:11434) to AI_ALLOWED_PRIVATE_UPSTREAMS.';

function useBuiltIn(): void {
  setShellServerUrl(BUILT_IN);
  useSettingsStore.setState({ executionMode: 'bundled', executionModeDefaulted: false });
}

function useExternal(): void {
  setShellServerUrl(null);
  useSettingsStore.setState({
    executionMode: 'external',
    executionModeDefaulted: false,
    backend: { ...useSettingsStore.getState().backend, url: 'https://loom.example.com' },
  });
}

beforeEach(() => {
  useAIStore.setState({ enabled: true });
  useLocalModelServers.setState({ origins: [], loaded: false, saving: false, error: null, restartFailed: false });
  mockPlatformBackend.status.mockReset().mockResolvedValue({ state: 'external' });
  mockPlatformBackend.retry.mockReset().mockResolvedValue(undefined);
  mockPlatformBackend.localModelServers.mockReset().mockResolvedValue([]);
  mockPlatformBackend.setLocalModelServers.mockReset().mockResolvedValue({ state: 'ready', url: BUILT_IN });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setShellServerUrl(null);
  useAIStore.setState({ enabled: false });
  useSettingsStore.setState({ executionMode: 'bundled', executionModeDefaulted: false });
});

describe('addresses', () => {
  it('tells this computer and local networks from everything else', () => {
    for (const host of ['localhost', 'ollama.localhost', '127.0.0.1', '127.8.9.10', '[::1]']) {
      expect(hostKind(host), host).toBe('loopback');
    }
    for (const host of ['10.0.0.5', '172.16.0.1', '172.31.255.1', '192.168.1.20', '100.100.1.2', '[fd12::1]', 'gpu-box', 'gpu-box.local', 'nas.lan', 'pc.home.arpa']) {
      expect(hostKind(host), host).toBe('private');
    }
    for (const host of ['api.openai.com', '8.8.8.8', '172.32.0.1', '169.254.169.254', '0.0.0.0', '[fe80::1]', 'metadata.google.internal', '[2001:db8::1]']) {
      expect(hostKind(host), host).toBe('other');
    }
  });

  it('applies the same rule as the desktop shell to odd and numeric forms', () => {
    for (const host of [
      // Numbers the resolver reads as IPv4 addresses, and non-canonical quads.
      '0', '0x7f.1', '0x7f000001', '2851995305', '127.1', '010.0.0.1', '127.0.0.01', '0.0.0.0.local', 'box.0x10.local',
      '127.0.0.1.nip.io',
      // IPv6 forms that are not ::1 or fc00::/7.
      '[::]', '[::ffff:a9fe:a9fe]', '[fc::1]', '[ff02::1]', '[64:ff9b::a9fe:a9fe]',
      // Names outside the local suffixes, and malformed names.
      'gpu.tailnet.ts.net', 'home.arpa', 'localhost.evil.com', 'localhost.', 'a..local', '-box.local', 'box-.lan', '',
    ]) {
      expect(hostKind(host), host).toBe('other');
    }
    for (const host of ['[fc00::1]', '[fdab:cdef::1]', 'ai.home.arpa', '100.127.255.255']) {
      expect(hostKind(host), host).toBe('private');
    }
  });

  it('reads numeric hosts as URL does, so the origin sent to the shell is canonical', () => {
    expect(upstreamOrigin('http://0x7f.1:11434/v1')).toBe('http://127.0.0.1:11434');
    expect(originKind('http://127.0.0.1:11434')).toBe('loopback');
    expect(upstreamOrigin('http://2852039166/')).toBe('http://169.254.169.254:80');
    expect(originKind('http://169.254.169.254:80')).toBe('other');
    expect(originKind(upstreamOrigin('http://[::ffff:169.254.169.254]:80') ?? '')).toBe('other');
  });

  it('allows the exact origin of a Base URL, port spelled out', () => {
    expect(upstreamOrigin('http://localhost:11434/v1')).toBe('http://localhost:11434');
    expect(upstreamOrigin(' HTTP://LocalHost:1234/v1/ ')).toBe('http://localhost:1234');
    expect(upstreamOrigin('http://gpu-box.local')).toBe('http://gpu-box.local:80');
    expect(upstreamOrigin('https://192.168.1.20/v1')).toBe('https://192.168.1.20:443');
    expect(upstreamOrigin('http://[::1]:11434')).toBe('http://[::1]:11434');
    expect(upstreamOrigin('')).toBeNull();
    expect(upstreamOrigin('localhost:11434')).toBeNull();
    expect(upstreamOrigin('ftp://localhost')).toBeNull();
    expect(originKind('http://[::1]:11434')).toBe('loopback');
    expect(originKind('https://api.mistral.ai:443')).toBe('other');
  });

  it('adds and removes one origin without touching the rest', () => {
    expect(withOrigin(['a', 'b'], 'c', true)).toEqual(['a', 'b', 'c']);
    expect(withOrigin(['a', 'b'], 'a', true)).toEqual(['b', 'a']);
    expect(withOrigin(['a', 'b'], 'a', false)).toEqual(['b']);
  });

  it('knows when AI requests go to the built-in Server', () => {
    useBuiltIn();
    expect(usesBuiltInServer()).toBe(true);
    useExternal();
    expect(usesBuiltInServer()).toBe(false);
  });
});

describe("the Server's refusal", () => {
  it('is found in an AI SDK error body and names the origin', () => {
    const err = new APICallError({
      message: 'Bad Request',
      url: `${BUILT_IN}/api/ai/proxy/openai-compatible/v1/chat/completions`,
      requestBodyValues: {},
      statusCode: 400,
      responseBody: JSON.stringify({ detail: REFUSAL }),
    });
    expect(privateUpstreamRefusal(err)).toEqual({ origin: 'http://127.0.0.1:11434' });
    expect(privateUpstreamRefusal({ lastError: err, errors: [err] })).toEqual({ origin: 'http://127.0.0.1:11434' });
    expect(privateUpstreamRefusal(new Error('Bad Request'))).toBeUndefined();
  });

  it('works with an older Server that does not name the origin', () => {
    const old = new Error('Upstream URL must not target internal services. ... add its origin (for example http://localhost:11434) to AI_ALLOWED_PRIVATE_UPSTREAMS.');
    expect(privateUpstreamRefusal(old)).toEqual({ origin: null });
    expect(privateUpstreamMessage(null, false)).toContain("the model server's origin");
  });

  it('says where to allow it with the built-in Server, and whom to ask otherwise', () => {
    expect(privateUpstreamMessage('http://localhost:11434', true)).toBe(
      "Loom's built-in Server is not allowed to reach http://localhost:11434 yet. Allow it under Base URL in Settings -> AI.",
    );
    expect(privateUpstreamMessage('http://gpu.tailnet.ts.net:11434', true)).toBe(
      "Loom's built-in Server can't reach http://gpu.tailnet.ts.net:11434: it is not a recognised local address. "
      + "Use the model server's IP address, or a name ending in .local or .lan, as the Base URL.",
    );
    expect(privateUpstreamMessage('http://localhost:11434', false)).toBe(
      "Your Server doesn't allow local model addresses. Ask its admin to add http://localhost:11434 to AI_ALLOWED_PRIVATE_UPSTREAMS.",
    );
  });

  it('is classified for every AI error path', () => {
    useExternal();
    const external = classifyError(Object.assign(new Error(REFUSAL), { statusCode: 400 }));
    expect(external.category).toBe('local-model-blocked');
    expect(external.retryable).toBe(false);
    expect(external.displayMessage).toContain('Ask its admin to add http://127.0.0.1:11434');

    useBuiltIn();
    expect(classifyError(new Error(REFUSAL)).displayMessage).toContain('Allow it under Base URL');
  });

  it('reaches Test Connection through the proxy path', async () => {
    useExternal();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ detail: REFUSAL }), {
      status: 400,
      statusText: 'Bad Request',
      headers: { 'content-type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await testProviderConnection('openai-compatible', 'llama3.2', '', 'http://127.0.0.1:11434/v1');

    expect(result.success).toBe(false);
    expect(result.error).toBe(
      "Your Server doesn't allow local model addresses. Ask its admin to add http://127.0.0.1:11434 to AI_ALLOWED_PRIVATE_UPSTREAMS.",
    );
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe('https://loom.example.com/api/ai/proxy/openai-compatible/v1/chat/completions');
  });

  it('reaches the model list', async () => {
    useBuiltIn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: REFUSAL }), { status: 400 })));
    const result = await fetchProviderModels('openai-compatible', '', 'http://127.0.0.1:11434/v1');
    expect(result.error).toContain("Loom's built-in Server is not allowed to reach http://127.0.0.1:11434");
  });
});

describe('model listing upstream', () => {
  function bodyOf(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return JSON.parse(String(init.body)) as Record<string, unknown>;
  }

  it('looks for an OpenAI-compatible server at the default address when no Base URL is set', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ models: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchProviderModels('openai-compatible', '');
    expect(bodyOf(fetchMock).base_url).toBe('http://localhost:11434');
  });

  it('never sends a Base URL for a cloud provider', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ models: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchProviderModels('openai', 'k', 'http://localhost:11434/v1');
    expect(bodyOf(fetchMock).base_url).toBeNull();
  });
});

describe('the allowed list', () => {
  it('loads what the shell keeps', async () => {
    mockPlatformBackend.localModelServers.mockResolvedValueOnce(['http://localhost:11434']);
    await useLocalModelServers.getState().load();
    expect(useLocalModelServers.getState()).toMatchObject({ origins: ['http://localhost:11434'], loaded: true });
  });

  it('sends the whole new list, follows the restarted Server and reads the list back', async () => {
    useLocalModelServers.setState({ origins: ['http://localhost:11434'], loaded: true });
    mockPlatformBackend.setLocalModelServers.mockResolvedValueOnce({ state: 'ready', url: 'http://localhost:30123' });
    mockPlatformBackend.localModelServers.mockResolvedValueOnce(['http://localhost:11434', 'http://localhost:1234']);

    await useLocalModelServers.getState().setAllowed('http://localhost:1234', true);

    expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalledWith(['http://localhost:11434', 'http://localhost:1234']);
    expect(useLocalModelServers.getState()).toMatchObject({
      origins: ['http://localhost:11434', 'http://localhost:1234'],
      saving: false,
      error: null,
    });
    useSettingsStore.setState({ executionMode: 'bundled', executionModeDefaulted: false });
    expect(usesBuiltInServer()).toBe(true);
    expect((await import('@api/serverUrl')).getServerUrl()).toBe('http://localhost:30123');
  });

  it('removes an origin', async () => {
    useLocalModelServers.setState({ origins: ['http://localhost:11434', 'http://10.0.0.5:8000'], loaded: true });
    await useLocalModelServers.getState().setAllowed('http://10.0.0.5:8000', false);
    expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalledWith(['http://localhost:11434']);
  });

  it('says when the shell refused the change, and keeps the list', async () => {
    useLocalModelServers.setState({ origins: [], loaded: true });
    mockPlatformBackend.setLocalModelServers.mockRejectedValueOnce(new Error('The Loom server is starting. Try again in a moment.'));
    await useLocalModelServers.getState().setAllowed('http://localhost:11434', true);
    expect(useLocalModelServers.getState()).toMatchObject({
      origins: [],
      saving: false,
      error: 'The Loom server is starting. Try again in a moment.',
    });
  });

  it('says when the built-in Server did not come back', async () => {
    useLocalModelServers.setState({ origins: [], loaded: true });
    mockPlatformBackend.setLocalModelServers.mockResolvedValueOnce({ state: 'failed', message: 'Server process exited before becoming ready' });
    await useLocalModelServers.getState().setAllowed('http://localhost:11434', true);
    expect(useLocalModelServers.getState()).toMatchObject({
      error: 'The built-in Server did not restart: Server process exited before becoming ready.',
      restartFailed: true,
    });
  });

  it('retries a failed restart and follows the Server once it is up', async () => {
    useLocalModelServers.setState({ origins: ['http://localhost:11434'], loaded: true, error: 'x', restartFailed: true });
    mockPlatformBackend.status
      .mockResolvedValueOnce({ state: 'starting' })
      .mockResolvedValueOnce({ state: 'ready', url: 'http://localhost:30999' });
    vi.useFakeTimers();
    try {
      const done = useLocalModelServers.getState().retryServer();
      await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
      await done;
    } finally {
      vi.useRealTimers();
    }
    expect(mockPlatformBackend.retry).toHaveBeenCalled();
    expect(mockPlatformBackend.status).toHaveBeenCalledTimes(2);
    expect(useLocalModelServers.getState()).toMatchObject({ saving: false, error: null, restartFailed: false });
    expect(getShellServerUrl()).toBe('http://localhost:30999');
  });

  it('keeps offering Retry when the Server fails again', async () => {
    useLocalModelServers.setState({ origins: [], loaded: true, restartFailed: true });
    mockPlatformBackend.status.mockResolvedValueOnce({ state: 'failed', message: 'Server failed to start within 45s' });
    setShellServerUrl(BUILT_IN);
    await useLocalModelServers.getState().retryServer();
    expect(useLocalModelServers.getState()).toMatchObject({
      error: 'The built-in Server did not restart: Server failed to start within 45s.',
      restartFailed: true,
    });
    // Requests still go to the built-in Server's address, so they fail with its message.
    expect(getShellServerUrl()).toBe(BUILT_IN);
  });

  describe('while a workflow runs', () => {
    afterEach(() => {
      useExecutionStore.setState({ isExecuting: false, executions: {} });
      useConfirmStore.setState({ pending: null });
    });

    it('asks before restarting, and changes nothing on Cancel', async () => {
      useExecutionStore.setState({ executions: { other: { ...useExecutionStore.getState(), isExecuting: true, logs: [] } } });
      useLocalModelServers.setState({ origins: [], loaded: true });
      const change = useLocalModelServers.getState().setAllowed('http://localhost:11434', true);
      await vi.waitFor(() => expect(useConfirmStore.getState().pending?.title).toBe('Restart the built-in Server?'));
      useConfirmStore.getState().answer(false);
      await change;
      expect(mockPlatformBackend.setLocalModelServers).not.toHaveBeenCalled();
    });

    it('restarts once confirmed', async () => {
      useExecutionStore.setState({ isExecuting: true });
      useLocalModelServers.setState({ origins: [], loaded: true });
      const change = useLocalModelServers.getState().setAllowed('http://localhost:11434', true);
      await vi.waitFor(() => expect(useConfirmStore.getState().pending).not.toBeNull());
      useConfirmStore.getState().answer(true);
      await change;
      expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalledWith(['http://localhost:11434']);
    });
  });

  it('does not ask when no workflow runs', async () => {
    useLocalModelServers.setState({ origins: [], loaded: true });
    await useLocalModelServers.getState().setAllowed('http://localhost:11434', true);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(mockPlatformBackend.setLocalModelServers).toHaveBeenCalled();
  });
});
