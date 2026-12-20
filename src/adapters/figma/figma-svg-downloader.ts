import { SaxesParser } from 'saxes';
import { FigmaGatewayError } from '../../ports/figma-gateway.js';
import { requestText, type HttpRequestOptions } from './figma-http.js';

export async function downloadSvgText(url: string, options: HttpRequestOptions): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new FigmaGatewayError('Invalid SVG export URL', 'invalid-response');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new FigmaGatewayError('Invalid SVG export URL protocol', 'invalid-response');
  }
  const downloadOptions = {
    timeoutMs: options.timeoutMs,
    retries: options.retries,
    retryDelayMs: options.retryDelayMs,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const svg = await requestText(url, downloadOptions);
  if (!isSvgDocument(svg))
    throw new FigmaGatewayError('Export response is not SVG', 'invalid-response');
  return svg;
}

function isSvgDocument(content: string): boolean {
  let svgRoot: boolean | undefined;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', (tag) => {
    svgRoot ??= tag.local === 'svg' && (tag.uri === '' || tag.uri === 'http://www.w3.org/2000/svg');
  });
  try {
    parser.write(content).close();
    return svgRoot === true;
  } catch {
    return false;
  }
}
