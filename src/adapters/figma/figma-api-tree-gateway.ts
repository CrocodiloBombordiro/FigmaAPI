import type {
  LoadedDesignTreeDto,
  FigmaTreeGateway,
  FigmaTreeTarget,
} from '../../ports/figma-gateway.js';
import { FigmaGatewayError, type FigmaGatewayErrorKind } from '../../ports/figma-gateway.js';
import {
  figmaComponentMetaResponseSchema,
  figmaFileResponseSchema,
  validateFigmaTree,
} from './figma-tree.schema.js';

export interface FigmaApiTreeGatewayOptions {
  baseUrl?: string;
  timeoutMs?: number;
}

export class FigmaApiTreeGateway implements FigmaTreeGateway {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: FigmaApiTreeGatewayOptions = {}) {
    this.baseUrl = options.baseUrl ?? 'https://api.figma.com/v1';
    this.timeoutMs = options.timeoutMs ?? 10000;
  }

  async load(target: FigmaTreeTarget): Promise<LoadedDesignTreeDto> {
    switch (target.type) {
      case 'file': {
        const tree = await this.loadFile(target.fileKey, target.token, target.nodeId);
        return {
          ...tree,
          source: { fileKey: target.fileKey, ...(target.nodeId ? { nodeId: target.nodeId } : {}) },
        };
      }
      case 'library':
        return this.loadLibrary(target.libraryKey, target.token);
    }
  }

  private async loadFile(
    fileKey: string,
    token: string,
    nodeId?: string,
  ): Promise<Omit<LoadedDesignTreeDto, 'source'>> {
    // The ids query keeps the requested node's ancestors and the DOCUMENT root.
    const query = nodeId ? `?ids=${encodeURIComponent(nodeId)}` : '';
    const rawJson = await this.fetchJson(`${this.baseUrl}/files/${fileKey}${query}`, token);
    const parsed = figmaFileResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new FigmaGatewayError(
        'Invalid file response structure from Figma API',
        'invalid-response',
      );
    }
    const tree = parsed.data as Omit<LoadedDesignTreeDto, 'source'>;
    const validation = validateFigmaTree(tree.document, nodeId);
    if (validation === 'invalid-tree') {
      throw new FigmaGatewayError('Incomplete or ambiguous Figma file tree', 'invalid-response');
    }
    if (validation === 'missing-node' && nodeId !== undefined) {
      throw new FigmaGatewayError(`Figma node ${nodeId} was not found in the file`, 'not-found');
    }
    return tree;
  }

  /**
   * Разрешаем libraryKey: пробуем component, если 404 — пробуем component_set.
   */
  private async loadLibrary(libraryKey: string, token: string): Promise<LoadedDesignTreeDto> {
    let meta: { file_key: string; node_id: string };

    try {
      const componentJson = await this.fetchJson(`${this.baseUrl}/components/${libraryKey}`, token);
      const parsed = figmaComponentMetaResponseSchema.safeParse(componentJson);
      if (!parsed.success) {
        throw new FigmaGatewayError('Invalid component meta structure', 'invalid-response');
      }
      meta = parsed.data.meta;
    } catch (error: unknown) {
      if (error instanceof FigmaGatewayError && error.status === 404) {
        try {
          const setJson = await this.fetchJson(
            `${this.baseUrl}/component_sets/${libraryKey}`,
            token,
          );
          const parsedSet = figmaComponentMetaResponseSchema.safeParse(setJson);
          if (!parsedSet.success) {
            throw new FigmaGatewayError('Invalid component set meta structure', 'invalid-response');
          }
          meta = parsedSet.data.meta;
        } catch (setError: unknown) {
          if (!(setError instanceof FigmaGatewayError) || setError.status !== 404) throw setError;
          throw new FigmaGatewayError(
            `Library key ${libraryKey} not found in components or component_sets`,
            'not-found',
            404,
          );
        }
      } else {
        throw error;
      }
    }

    const tree = await this.loadFile(meta.file_key, token, meta.node_id);
    return { ...tree, source: { fileKey: meta.file_key, nodeId: meta.node_id } };
  }

  private async fetchJson(url: string, token: string): Promise<unknown> {
    let response: Response;

    try {
      response = await fetch(url, {
        headers: { 'X-Figma-Token': token },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new FigmaGatewayError(
          `Request timed out after ${String(this.timeoutMs)}ms`,
          'timeout',
        );
      }
      throw new FigmaGatewayError(
        `Network error: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'network',
      );
    }

    if (!response.ok) {
      const kind = this.mapStatusToKind(response.status);
      throw new FigmaGatewayError(
        `Figma API error: HTTP ${String(response.status)} ${response.statusText}`,
        kind,
        response.status,
      );
    }

    try {
      return await response.json();
    } catch {
      throw new FigmaGatewayError('Failed to parse response JSON: SyntaxError', 'invalid-response');
    }
  }

  private mapStatusToKind(status: number): FigmaGatewayErrorKind {
    switch (status) {
      case 401:
        return 'unauthorized';
      case 403:
        return 'forbidden';
      case 404:
        return 'not-found';
      case 429:
        return 'rate-limit';
      default:
        return 'unknown';
    }
  }
}
