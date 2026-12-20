import { describe, expect, it, vi, afterEach } from 'vitest';
import { FigmaSvgExportAdapter } from '../../../../src/adapters/figma/index.js';
import { hash } from '../../../fixtures/sync.js';

const request = { sourceFileKey: 'file-A', nodeIds: ['1:1', '1:2', '1:3'], token: 'review-secret' };
const json = (images: Record<string, string | null>) =>
  new Response(JSON.stringify({ err: null, images }));
const adapter = (options = {}) =>
  new FigmaSvgExportAdapter({ retries: 1, retryDelayMs: 0, batchSize: 2, ...options });
afterEach(() => vi.unstubAllGlobals());

describe('FigmaSvgExportAdapter', () => {
  it('downloads SVG, computes hashes and reports null and missing URLs', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one', '1:2': null }))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(new Response('<svg>one</svg>'));
    vi.stubGlobal('fetch', fetchMock);
    const version = 'revision & 1';
    const result = await adapter().export({ ...request, version });
    expect(result.results).toEqual([
      { status: 'success', nodeId: '1:1', svg: '<svg>one</svg>', hash: hash('<svg>one</svg>') },
      { status: 'error', nodeId: '1:2', kind: 'invalid-response', message: 'Missing export URL' },
      { status: 'error', nodeId: '1:3', kind: 'invalid-response', message: 'Missing export URL' },
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toContain('ids=1%3A1,1%3A2&format=svg');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      headers: { 'X-Figma-Token': request.token },
    });
    for (const call of fetchMock.mock.calls.slice(0, 2)) {
      expect(new URL(String(call[0])).searchParams.get('version')).toBe(version);
    }
    expect(fetchMock.mock.calls[2]?.[1]).not.toHaveProperty('headers');
  });

  it('retains successful batches when another batch exhausts retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one', '1:2': 'https://cdn.test/two' }))
      .mockResolvedValueOnce(new Response('error', { status: 503 }))
      .mockResolvedValueOnce(new Response('error', { status: 503 }))
      .mockImplementation(() => new Response('<svg/>'));
    vi.stubGlobal('fetch', fetchMock);
    const result = await adapter().export(request);
    expect(result.results.map((entry) => entry.status)).toEqual(['success', 'success', 'error']);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([429, 503])('retries transient HTTP %i', async (status) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('temporary', { status }))
      .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one' }))
      .mockResolvedValueOnce(new Response('<svg/>'));
    vi.stubGlobal('fetch', fetchMock);
    expect((await adapter().export({ ...request, nodeIds: ['1:1'] })).results[0]?.status).toBe(
      'success',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns the rate-limit failure without retrying early for Retry-After over 30 seconds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
      );
    vi.stubGlobal('fetch', fetchMock);
    expect((await adapter().export({ ...request, nodeIds: ['1:1'] })).results[0]).toMatchObject({
      status: 'error',
      kind: 'rate-limit',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops after a rate-limited batch and still downloads URLs already received', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one' }))
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '120' } }))
      .mockResolvedValueOnce(new Response('<svg/>'));
    vi.stubGlobal('fetch', fetchMock);
    const result = await adapter({ batchSize: 1 }).export(request);
    expect(result.results).toMatchObject([
      { status: 'success', nodeId: '1:1' },
      { status: 'error', nodeId: '1:2', kind: 'rate-limit' },
      { status: 'error', nodeId: '1:3', kind: 'rate-limit' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]?.[0]).toBe('https://cdn.test/one');
  });

  it.each([401, 403, 404])('does not retry permanent HTTP %i', async (status) => {
    const fetchMock = vi.fn().mockImplementation(() => new Response('error', { status }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await adapter().export({ ...request, nodeIds: ['1:1'] })).results[0]?.status).toBe(
      'error',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a failed SVG download without losing other icons', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one' }))
      .mockResolvedValueOnce(new Response('temporary', { status: 503 }))
      .mockResolvedValueOnce(new Response('<svg/>'));
    vi.stubGlobal('fetch', fetchMock);
    expect((await adapter().export({ ...request, nodeIds: ['1:1'] })).results[0]?.status).toBe(
      'success',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(['not JSON', JSON.stringify({ wrong: true })])(
    'returns per-node errors for an invalid API response',
    async (body) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockImplementation(() => new Response(body)),
      );
      const result = await adapter().export({ ...request, nodeIds: ['1:1', '1:2'] });
      expect(result.results).toHaveLength(2);
      expect(
        result.results.every(
          (entry) => entry.status === 'error' && entry.kind === 'invalid-response',
        ),
      ).toBe(true);
    },
  );

  it.each([
    '<html>error</html>',
    '<!-- <svg/> --><html/>',
    '<svg><g></svg>',
    '<svg/><html/>',
    '<svg xmlns="https://other.example"/>',
  ])('rejects an invalid SVG response: %s', async (body) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one' }))
        .mockResolvedValueOnce(new Response(body)),
    );
    expect((await adapter().export({ ...request, nodeIds: ['1:1'] })).results[0]).toMatchObject({
      status: 'error',
      kind: 'invalid-response',
    });
  });

  it('accepts a namespaced SVG with an XML declaration and leading comment', async () => {
    const svg =
      '<?xml version="1.0"?><!-- exported --><s:svg xmlns:s="http://www.w3.org/2000/svg"/>';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(json({ '1:1': 'https://cdn.test/one' }))
        .mockResolvedValueOnce(new Response(svg)),
    );
    const result = await adapter().export({ ...request, nodeIds: ['1:1'] });
    expect(result.results[0]).toMatchObject({ status: 'success', svg, hash: hash(svg) });
  });

  it('bounds simultaneous downloads', async () => {
    let active = 0;
    let maximum = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('/images/'))
          return json(
            Object.fromEntries(request.nodeIds.map((id) => [id, `https://cdn.test/${id}`])),
          );
        active++;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        return new Response('<svg/>');
      }),
    );
    const result = await adapter({ batchSize: 10, concurrency: 2 }).export(request);
    expect(result.results.every((entry) => entry.status === 'success')).toBe(true);
    expect(maximum).toBe(2);
  });

  it('times out an unresponsive request with finite retries', async () => {
    const fetchMock = vi.fn().mockImplementation(
      (_url: string, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => {
              const reason: unknown = options.signal?.reason;
              reject(reason instanceof Error ? reason : new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await adapter({ timeoutMs: 5, retries: 1 }).export({
      ...request,
      nodeIds: ['1:1'],
    });
    expect(result.results[0]).toMatchObject({ status: 'error', kind: 'timeout' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('honours cancellation and reports every ID without making requests', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const result = await adapter().export({ ...request, signal: controller.signal });
    expect(result.results).toHaveLength(3);
    expect(result.results.every((entry) => entry.status === 'error')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not expose a raw network error containing a credential', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(request.token)));
    expect(JSON.stringify(await adapter().export(request))).not.toContain(request.token);
  });

  it('makes no calls for an empty request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect((await adapter().export({ ...request, nodeIds: [] })).results).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([{ batchSize: 0 }, { concurrency: 0 }, { retries: -1 }, { timeoutMs: 0 }])(
    'rejects invalid options %j',
    (options) => {
      expect(() => adapter(options)).toThrow(RangeError);
    },
  );
});
