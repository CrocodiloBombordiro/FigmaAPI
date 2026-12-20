import { describe, expect, it } from 'vitest';
import { parseFigmaUrl, resolveSource, SourceError } from '../../../src/config/source.js';

describe('parseFigmaUrl', () => {
  it('достаёт fileKey и nodeId из ссылки', () => {
    const url = 'https://www.figma.com/design/a4NFBn1KhwNuJIxToBYxlp/Untitled?node-id=1-7';
    const result = parseFigmaUrl(url);

    expect(result.fileKey).toBe('a4NFBn1KhwNuJIxToBYxlp');
    expect(result.nodeId).toBe('1:7'); // дефис поменялся на двоеточие
  });

  it('достаёт только fileKey, если нет node-id', () => {
    const url = 'https://www.figma.com/design/ABC123/Test';
    const result = parseFigmaUrl(url);

    expect(result.fileKey).toBe('ABC123');
    expect(result.nodeId).toBeUndefined();
  });

  it('падает, если ссылка некорректная', () => {
    expect(() => parseFigmaUrl('не ссылка')).toThrow(SourceError);
  });

  it('падает, если в ссылке нет /design/', () => {
    expect(() => parseFigmaUrl('https://www.figma.com/file/ABC123')).toThrow(SourceError);
  });
});

describe('resolveSource', () => {
  it('возвращает fileKey', () => {
    const source = resolveSource({ fileKey: 'ABC' });
    expect(source).toEqual({ type: 'fileKey', fileKey: 'ABC' });
  });

  it('возвращает libraryKey', () => {
    const source = resolveSource({ libraryKey: 'XYZ' });
    expect(source).toEqual({ type: 'libraryKey', libraryKey: 'XYZ' });
  });

  it('парсит ссылку и возвращает fileKey + nodeId', () => {
    const source = resolveSource({
      url: 'https://www.figma.com/design/ABC/Test?node-id=1-7',
    });
    expect(source).toEqual({ type: 'fileKey', fileKey: 'ABC', nodeId: '1:7' });
  });

  it('падает, если источник не указан', () => {
    expect(() => resolveSource({})).toThrow(SourceError);
  });

  it('падает, если указано два источника', () => {
    expect(() => resolveSource({ fileKey: 'ABC', libraryKey: 'XYZ' })).toThrow(SourceError);
  });
});
