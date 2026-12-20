import { createHash } from 'node:crypto';
import { z } from 'zod';
import { FigmaGatewayError } from '../../ports/figma-gateway.js';
import type {
  ExportRequestDto,
  ExportBatchResultDto,
  SvgExportResultDto,
  FigmaExportGateway,
} from '../../ports/figma-export-gateway.js';
import { downloadSvgText } from './figma-svg-downloader.js';
import { requestText } from './figma-http.js';

const responseSchema = z.object({
  err: z.string().nullable().optional(),
  images: z.record(z.string(), z.string().nullable()),
});

export interface FigmaSvgExportAdapterOptions {
  baseUrl?: string;
  timeoutMs?: number;
  batchSize?: number;
  concurrency?: number;
  retries?: number;
  retryDelayMs?: number;
}

function failure(nodeId: string, error: unknown): SvgExportResultDto {
  return {
    status: 'error',
    nodeId,
    kind: error instanceof FigmaGatewayError ? error.kind : 'unknown',
    message: error instanceof FigmaGatewayError ? error.message : 'SVG export failed',
  };
}

export class FigmaSvgExportAdapter implements FigmaExportGateway {
  private readonly options: Required<FigmaSvgExportAdapterOptions>;

  constructor(options: FigmaSvgExportAdapterOptions = {}) {
    this.options = {
      baseUrl: 'https://api.figma.com/v1',
      timeoutMs: 15000,
      batchSize: 50,
      concurrency: 5,
      retries: 3,
      retryDelayMs: 250,
      ...options,
    };
    for (const key of ['timeoutMs', 'batchSize', 'concurrency'] as const) {
      if (!Number.isSafeInteger(this.options[key]) || this.options[key] < 1)
        throw new RangeError(`${key} must be a positive integer`);
    }
    for (const key of ['retries', 'retryDelayMs'] as const) {
      if (!Number.isSafeInteger(this.options[key]) || this.options[key] < 0)
        throw new RangeError(`${key} must be a nonnegative integer`);
    }
  }

  async export(request: ExportRequestDto): Promise<ExportBatchResultDto> {
    const nodeIds = [...new Set(request.nodeIds)];
    const results = new Map<string, SvgExportResultDto>();
    const downloads: { nodeId: string; url: string }[] = [];
    const httpOptions = {
      timeoutMs: this.options.timeoutMs,
      retries: this.options.retries,
      retryDelayMs: this.options.retryDelayMs,
      ...(request.signal ? { signal: request.signal } : {}),
    };
    const version = request.version ? `&version=${encodeURIComponent(request.version)}` : '';
    for (let offset = 0; offset < nodeIds.length; offset += this.options.batchSize) {
      const batch = nodeIds.slice(offset, offset + this.options.batchSize);
      try {
        const ids = batch.map(encodeURIComponent).join(',');
        const url = `${this.options.baseUrl}/images/${encodeURIComponent(request.sourceFileKey)}?ids=${ids}&format=svg${version}`;
        const raw = await requestText(url, { ...httpOptions, token: request.token });
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          throw new FigmaGatewayError('Invalid SVG export JSON', 'invalid-response');
        }
        const parsed = responseSchema.safeParse(json);
        if (!parsed.success)
          throw new FigmaGatewayError('Invalid SVG export response', 'invalid-response');
        if (parsed.data.err)
          throw new FigmaGatewayError('Figma could not export this batch', 'unknown');
        for (const nodeId of batch) {
          const exportUrl = parsed.data.images[nodeId];
          if (exportUrl) downloads.push({ nodeId, url: exportUrl });
          else
            results.set(
              nodeId,
              failure(nodeId, new FigmaGatewayError('Missing export URL', 'invalid-response')),
            );
        }
      } catch (error: unknown) {
        const rateLimited = error instanceof FigmaGatewayError && error.kind === 'rate-limit';
        const failedIds = rateLimited ? nodeIds.slice(offset) : batch;
        for (const nodeId of failedIds) results.set(nodeId, failure(nodeId, error));
        if (rateLimited) break;
      }
    }
    let next = 0;
    const worker = async () => {
      for (;;) {
        const download = downloads[next++];
        if (!download) return;
        try {
          const svg = await downloadSvgText(download.url, httpOptions);
          results.set(download.nodeId, {
            status: 'success',
            nodeId: download.nodeId,
            svg,
            hash: createHash('sha256').update(svg).digest('hex'),
          });
        } catch (error: unknown) {
          results.set(download.nodeId, failure(download.nodeId, error));
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.options.concurrency, downloads.length) }, worker),
    );
    return {
      sourceFileKey: request.sourceFileKey,
      results: nodeIds.map(
        (nodeId) =>
          results.get(nodeId) ??
          failure(nodeId, new FigmaGatewayError('Missing export result', 'invalid-response')),
      ),
    };
  }
}
