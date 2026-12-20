import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../../../src/config/resolved-config.js';

describe('resolveConfig', () => {
  it('объединяет CLI и конфиг (приоритет у CLI)', () => {
    const config = resolveConfig(
      { fileKey: 'CLI_KEY', outputDir: 'cli-dir' },
      { source: { url: 'https://figma.com' }, outputDir: 'config-dir' },
    );
    expect(config.source).toEqual({ type: 'fileKey', fileKey: 'CLI_KEY' });
    expect(config.outputDir).toBe('cli-dir');
  });

  it('берет данные из конфига, если в CLI их нет', () => {
    const config = resolveConfig(
      {},
      { source: { fileKey: 'CONFIG_KEY' }, outputDir: 'config-dir' },
    );
    expect(config.source).toEqual({ type: 'fileKey', fileKey: 'CONFIG_KEY' });
    expect(config.outputDir).toBe('config-dir');
  });
});

it('defaults outputDir and merges runtime filters field by field', () => {
  expect(resolveConfig({ fileKey: 'file-A' }).outputDir).toBe('src/assets/icons');
  const config = resolveConfig(
    { fileKey: 'file-A', filterName: 'arrow' },
    { filters: { name: 'user', page: 'Icons' } },
  );
  expect(config.filters).toEqual({ name: 'arrow', page: 'Icons' });
});
