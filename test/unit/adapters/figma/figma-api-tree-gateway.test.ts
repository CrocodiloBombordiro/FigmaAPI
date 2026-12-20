import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { FigmaApiTreeGateway } from '../../../../src/adapters/figma/figma-api-tree-gateway.js';
import { FigmaGatewayError } from '../../../../src/ports/figma-gateway.js';

describe('FigmaApiTreeGateway', () => {
  const token = 'figd_test_token';
  let gateway: FigmaApiTreeGateway;

  beforeEach(() => {
    gateway = new FigmaApiTreeGateway({ timeoutMs: 1000 });
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('успешно загружает целый файл (тип file)', async () => {
    const mockFileResponse = {
      name: 'Design System',
      version: 'fixture-revision',
      document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [] },
    };

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify(mockFileResponse), { status: 200 }),
    );

    const result = await gateway.load({ type: 'file', fileKey: 'file123', token });

    expect(result).toMatchObject(mockFileResponse);
    expect(result.source).toEqual({ fileKey: 'file123' });
    expect(fetch).toHaveBeenCalledWith(
      'https://api.figma.com/v1/files/file123',
      expect.objectContaining({ headers: { 'X-Figma-Token': token } }),
    );
  });

  it('успешно загружает ноду с сохранением пути (тип file с nodeId через ?ids=)', async () => {
    const mockNodeResponse = {
      name: 'Design System',
      version: 'fixture-revision',
      document: {
        id: '0:0',
        name: 'Document',
        type: 'DOCUMENT',
        children: [
          {
            id: '0:1',
            name: 'Icons',
            type: 'CANVAS',
            children: [{ id: '1:7', name: 'Navigation', type: 'FRAME', children: [] }],
          },
        ],
      },
    };

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify(mockNodeResponse), { status: 200 }),
    );

    const result = await gateway.load({
      type: 'file',
      fileKey: 'file123',
      nodeId: '1:7',
      token,
    });

    expect(result).toEqual({ ...mockNodeResponse, source: { fileKey: 'file123', nodeId: '1:7' } });
    expect(fetch).toHaveBeenCalledWith(
      'https://api.figma.com/v1/files/file123?ids=1%3A7',
      expect.any(Object),
    );
  });

  it('успешно разрешает libraryKey через компонент (тип library)', async () => {
    const mockComponentMeta = {
      meta: { file_key: 'fileABC', node_id: '10:20' },
    };
    const mockFileResponse = {
      name: 'Library File',
      version: 'fixture-revision',
      document: {
        id: '0:0',
        name: 'Document',
        type: 'DOCUMENT',
        children: [
          {
            id: '0:1',
            name: 'Icons',
            type: 'CANVAS',
            children: [{ id: '10:20', name: 'Icon/Star', type: 'COMPONENT', children: [] }],
          },
        ],
      },
    };

    // 1. Первый вызов — проверка эндпоинта components/:key
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(mockComponentMeta), { status: 200 }))
      // 2. Второй вызов — загрузка ноды через файлы с путями
      .mockResolvedValueOnce(new Response(JSON.stringify(mockFileResponse), { status: 200 }));

    const result = await gateway.load({ type: 'library', libraryKey: 'libKey1', token });

    expect(result).toMatchObject(mockFileResponse);
    expect(result.source).toEqual({ fileKey: 'fileABC', nodeId: '10:20' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'https://api.figma.com/v1/components/libKey1',
      expect.any(Object),
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'https://api.figma.com/v1/files/fileABC?ids=10%3A20',
      expect.any(Object),
    );
  });

  it('делает fallback на component_sets, если component возвращает 404', async () => {
    const mockSetMeta = {
      meta: { file_key: 'fileXYZ', node_id: '30:40' },
    };
    const mockFileResponse = {
      name: 'Set File',
      version: 'fixture-revision',
      document: {
        id: '0:0',
        name: 'Document',
        type: 'DOCUMENT',
        children: [
          {
            id: '0:1',
            name: 'Icons',
            type: 'CANVAS',
            children: [{ id: '30:40', name: 'Icon/Star', type: 'COMPONENT_SET', children: [] }],
          },
        ],
      },
    };

    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('Not found', { status: 404, statusText: 'Not Found' }))
      .mockResolvedValueOnce(new Response(JSON.stringify(mockSetMeta), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(mockFileResponse), { status: 200 }));

    const result = await gateway.load({ type: 'library', libraryKey: 'libKeySet', token });

    expect(result).toMatchObject(mockFileResponse);
    expect(result.source).toEqual({ fileKey: 'fileXYZ', nodeId: '30:40' });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      'https://api.figma.com/v1/components/libKeySet',
      expect.any(Object),
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      'https://api.figma.com/v1/component_sets/libKeySet',
      expect.any(Object),
    );
  });

  it('выбрасывает unauthorized ошибку при HTTP 401', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }),
    );

    let error: unknown;
    try {
      await gateway.load({ type: 'file', fileKey: 'bad_token', token });
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(FigmaGatewayError);
    expect((error as FigmaGatewayError).kind).toBe('unauthorized');
    expect((error as FigmaGatewayError).status).toBe(401);
  });

  it('выбрасывает forbidden ошибку при HTTP 403', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Forbidden', { status: 403, statusText: 'Forbidden' }),
    );

    let error: unknown;
    try {
      await gateway.load({ type: 'file', fileKey: 'forbidden_file', token });
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(FigmaGatewayError);
    expect((error as FigmaGatewayError).kind).toBe('forbidden');
    expect((error as FigmaGatewayError).status).toBe(403);
  });

  it('выбрасывает not-found ошибку при HTTP 404', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Not Found', { status: 404, statusText: 'Not Found' }),
    );

    let error: unknown;
    try {
      await gateway.load({ type: 'file', fileKey: 'missing', token });
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(FigmaGatewayError);
    expect((error as FigmaGatewayError).kind).toBe('not-found');
    expect((error as FigmaGatewayError).status).toBe(404);
  });

  it('выбрасывает rate-limit ошибку при HTTP 429', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('Too Many Requests', { status: 429, statusText: 'Rate Limited' }),
    );

    let error: unknown;
    try {
      await gateway.load({ type: 'file', fileKey: 'rate_limited', token });
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(FigmaGatewayError);
    expect((error as FigmaGatewayError).kind).toBe('rate-limit');
    expect((error as FigmaGatewayError).status).toBe(429);
  });

  it('выбрасывает invalid-response при невалидной структуре JSON (Zod validation)', async () => {
    // Валидный JSON, но абсолютно левая структура (нет name и document)
    const invalidJson = { wrongField: true };

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify(invalidJson), { status: 200 }),
    );

    let error: unknown;
    try {
      await gateway.load({ type: 'file', fileKey: 'file123', token });
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(FigmaGatewayError);
    expect((error as FigmaGatewayError).kind).toBe('invalid-response');
  });

  it('rejects a file response without its revision', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({
        name: 'Design System',
        document: { id: '0:0', name: 'Document', type: 'DOCUMENT', children: [] },
      }),
    );
    await expect(gateway.load({ type: 'file', fileKey: 'file123', token })).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });

  it('выбрасывает network ошибку при сбое сети', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Failed to fetch'));

    let error: unknown;
    try {
      await gateway.load({ type: 'file', fileKey: 'file123', token });
    } catch (err) {
      error = err;
    }

    expect(error).toBeInstanceOf(FigmaGatewayError);
    expect((error as FigmaGatewayError).kind).toBe('network');
  });
});
