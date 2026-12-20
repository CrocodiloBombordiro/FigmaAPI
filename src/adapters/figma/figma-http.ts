import { setTimeout } from 'node:timers/promises';
import { FigmaGatewayError } from '../../ports/figma-gateway.js';

const MAX_RETRY_DELAY_MS = 30_000;

export interface HttpRequestOptions {
  readonly timeoutMs: number;
  readonly retries: number;
  readonly retryDelayMs: number;
  readonly token?: string;
  readonly signal?: AbortSignal;
}

function httpError(status: number): FigmaGatewayError {
  const kind =
    status === 401
      ? 'unauthorized'
      : status === 403
        ? 'forbidden'
        : status === 404
          ? 'not-found'
          : status === 429
            ? 'rate-limit'
            : 'unknown';
  return new FigmaGatewayError(`Figma request failed: HTTP ${String(status)}`, kind, status);
}

export async function requestText(url: string, options: HttpRequestOptions): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    let retryAfterMs = 0;
    try {
      options.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(options.timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const response = await fetch(url, {
        signal,
        ...(options.token ? { headers: { 'X-Figma-Token': options.token } } : {}),
      });
      if (!response.ok) {
        const retryAfter = response.headers.get('Retry-After');
        if (retryAfter) {
          const seconds = Number(retryAfter);
          retryAfterMs = Number.isFinite(seconds)
            ? seconds * 1000
            : Date.parse(retryAfter) - Date.now();
        }
        await response.body?.cancel();
        throw httpError(response.status);
      }
      return await response.text();
    } catch (error: unknown) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      const failure =
        error instanceof FigmaGatewayError
          ? error
          : new FigmaGatewayError(
              timedOut ? 'Figma request timed out' : 'Figma network request failed',
              timedOut ? 'timeout' : 'network',
            );
      const transient =
        failure.status === undefined || failure.status === 429 || failure.status >= 500;
      if (options.signal?.aborted || !transient || attempt >= options.retries) throw failure;
      if (retryAfterMs > MAX_RETRY_DELAY_MS) throw failure;
      const delay = Math.max(
        Number.isFinite(retryAfterMs) ? retryAfterMs : 0,
        Math.min(MAX_RETRY_DELAY_MS, options.retryDelayMs * 2 ** attempt),
      );
      if (delay > 0) {
        try {
          await setTimeout(delay, undefined, options.signal ? { signal: options.signal } : {});
        } catch {
          throw new FigmaGatewayError('Figma request cancelled', 'network');
        }
      }
    }
  }
}
