import type { PartialConfig } from './config-file.js';
import { resolveSource, SourceError, type SourceInput } from './source.js';

export interface CliOptions {
  fileKey?: string;
  url?: string;
  libraryKey?: string;
  token?: string;
  outputDir?: string;
  filterName?: string;
  filterPage?: string;
}

export interface ResolvedConfig {
  source: SourceInput;
  outputDir: string;
  discovery?: PartialConfig['discovery'];
  filters?: PartialConfig['filters'];
  naming?: PartialConfig['naming'];
}

export function resolveConfig(cli: CliOptions, file: PartialConfig = {}): ResolvedConfig {
  const hasCliSource = [cli.fileKey, cli.url, cli.libraryKey].some((value) => value !== undefined);
  const source = resolveSource(hasCliSource ? cli : (file.source ?? {}));

  const outputDir = cli.outputDir ?? file.outputDir ?? 'src/assets/icons';
  if (outputDir.trim() === '') throw new SourceError('Папка вывода не должна быть пустой');
  const filters = {
    ...file.filters,
    ...(cli.filterName !== undefined ? { name: cli.filterName } : {}),
    ...(cli.filterPage !== undefined ? { page: cli.filterPage } : {}),
  };
  if (Object.values(filters).some((value) => value?.trim() === ''))
    throw new SourceError('Фильтр не должен быть пустым');

  return {
    source,
    outputDir,
    ...(file.discovery ? { discovery: file.discovery } : {}),
    ...(file.naming ? { naming: file.naming } : {}),
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
  };
}
