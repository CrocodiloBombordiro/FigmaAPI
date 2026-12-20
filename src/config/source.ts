export type SourceInput =
  | { type: 'fileKey'; fileKey: string; nodeId?: string }
  | { type: 'libraryKey'; libraryKey: string };

export class SourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceError';
  }
}

// Функция разбора ссылки Figma
export function parseFigmaUrl(url: string): { fileKey: string; nodeId?: string } {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new SourceError(`Некорректная ссылка Figma: ${url}`);
  }

  if (parsedUrl.protocol !== 'https:' || !['figma.com', 'www.figma.com'].includes(parsedUrl.host))
    throw new SourceError('Ссылка должна вести на https://figma.com или https://www.figma.com');

  // Ищем ID файла в пути (например, /design/ABC123/Name)
  const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
  const designIndex = pathParts.indexOf('design');

  // Сначала достаем возможный ключ, проверяя, что нашли 'design'
  const fileKey = designIndex !== -1 ? pathParts[designIndex + 1] : undefined;

  // Теперь проверяем, что ключ есть. TypeScript поймет, что если мы тут, то fileKey точно строка
  if (!fileKey) {
    throw new SourceError(`Не удалось найти file_key в ссылке: ${url}`);
  }

  const nodeIds = parsedUrl.searchParams.getAll('node-id');
  const nodeId = nodeIds[0]?.trim();
  if (nodeIds.length > 1 || nodeId === '')
    throw new SourceError('Ссылка Figma должна содержать один непустой node-id');

  return nodeId === undefined ? { fileKey } : { fileKey, nodeId: nodeId.replace('-', ':') };
}

// Главная функция, которая понимает, что ввёл пользователь
export function resolveSource(options: {
  fileKey?: string;
  url?: string;
  libraryKey?: string;
}): SourceInput {
  const sources = [options.fileKey, options.url, options.libraryKey].filter(
    (value) => value !== undefined,
  );
  if (sources.some((value) => value.trim() === ''))
    throw new SourceError('Источник Figma не должен быть пустым');

  const sourcesCount = sources.length;

  if (sourcesCount === 0) {
    throw new SourceError('Источник не указан. Используй --file-key, --url или --library-key.');
  }

  if (sourcesCount > 1) {
    throw new SourceError('Указано несколько источников. Нужно выбрать только один.');
  }

  if (options.fileKey) {
    return { type: 'fileKey', fileKey: options.fileKey };
  }

  if (options.url) {
    const { fileKey, nodeId } = parseFigmaUrl(options.url);
    return {
      type: 'fileKey',
      fileKey,
      ...(nodeId ? { nodeId } : {}),
    };
  }

  if (options.libraryKey) {
    return { type: 'libraryKey', libraryKey: options.libraryKey };
  }

  throw new SourceError('Неизвестная ошибка выбора источника');
}
