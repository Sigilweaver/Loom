import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkServerHealth } from '../serverHealth';
import { setShellServerUrl } from '../serverUrl';
import { setSessionToken } from '../backend';

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  setShellServerUrl(null);
  setSessionToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('checkServerHealth', () => {
  it('reports Connected, with the version, when the health endpoint answers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: 'healthy', version: '1.4.0' }));

    const health = await checkServerHealth('http://my-server:25811/');

    expect(health).toEqual({ state: 'connected', url: 'http://my-server:25811', version: '1.4.0' });
    expect(fetchMock.mock.calls[0]![0]).toBe('http://my-server:25811/api/health/');
  });

  it('accepts an address that already ends in /api', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const health = await checkServerHealth('http://my-server:25811/api');
    expect(health).toEqual({ state: 'connected', url: 'http://my-server:25811' });
    expect(fetchMock.mock.calls[0]![0]).toBe('http://my-server:25811/api/health/');
  });

  it('sends the session token when Studio has one', async () => {
    setSessionToken('secret-token');
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    await checkServerHealth('http://localhost:25811');
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer secret-token');
  });

  it("reports Can't reach, with where to fix it, when nothing answers", async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const health = await checkServerHealth('http://nowhere:25811');

    expect(health.state).toBe('unreachable');
    if (health.state !== 'unreachable') return;
    expect(health.message).toBe(
      "Can't reach the Loom Server at http://nowhere:25811. Check that it is running " +
        'and that the address is right in Settings > Execution.'
    );
  });

  it("gives up after the timeout and reports Can't reach", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
    );

    const pending = checkServerHealth('http://slow:25811', { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);

    expect((await pending).state).toBe('unreachable');
  });

  it('reports a refusal with the Server\'s reason when it answers with an error', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { detail: 'Authentication required' }));

    const health = await checkServerHealth('http://locked:25811');

    expect(health).toEqual({
      state: 'refused',
      url: 'http://locked:25811',
      statusCode: 401,
      message:
        'The Server at http://locked:25811 answered but turned the request down (Authentication required).',
    });
  });

  it('says so when the address is not a web address, without fetching', async () => {
    const health = await checkServerHealth('not a url');
    expect(health.state).toBe('unreachable');
    if (health.state !== 'unreachable') return;
    expect(health.message).toContain('is not a web address');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the Server Studio uses when given no address', async () => {
    setShellServerUrl('http://localhost:31337');
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    const health = await checkServerHealth();
    expect(health.url).toBe('http://localhost:31337');
  });
});
