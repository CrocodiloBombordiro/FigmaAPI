import { describe, expect, it, vi } from 'vitest';
import { runFetch } from '../../../src/application/index.js';
import type { FigmaTreeGateway, LoadedDesignTreeDto } from '../../../src/ports/figma-gateway.js';
import type { ResolvedConfig } from '../../../src/config/index.js';

const tree: LoadedDesignTreeDto = {
  source: { fileKey: 'resolved-file' },
  name: 'Test file',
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
        children: [
          { id: '1:1', name: 'Icon/Star', type: 'COMPONENT' },
          { id: '1:2', name: 'Icon/User', type: 'COMPONENT' },
          { id: '1:3', name: 'User', type: 'COMPONENT' },
        ],
      },
      {
        id: '0:2',
        name: 'Other',
        type: 'CANVAS',
        children: [{ id: '2:1', name: 'Icon/Arrow', type: 'COMPONENT' }],
      },
    ],
  },
};
const config: ResolvedConfig = {
  source: { type: 'fileKey', fileKey: 'resolved-file' },
  outputDir: 'not-created',
};
const gateway = (loaded = tree): FigmaTreeGateway => ({ load: vi.fn().mockResolvedValue(loaded) });

describe('runFetch', () => {
  it('returns all candidates and collisions using only the tree gateway', async () => {
    const result = await runFetch(config, 'test-token', { treeGateway: gateway() });
    expect(result.icons).toHaveLength(4);
    expect(result.icons[0]).toMatchObject({
      nodeId: '1:1',
      pageName: 'Icons',
      relativePath: 'star.svg',
    });
    expect(result.collisions).toEqual([{ fileName: 'user.svg', conflictingNodes: ['1:2', '1:3'] }]);
    expect(result.source).toEqual({ fileKey: 'resolved-file' });
  });
  it('applies both runtime filters', async () => {
    const result = await runFetch(
      { ...config, filters: { name: 'STAR', page: 'Icons' } },
      'test-token',
      { treeGateway: gateway() },
    );
    expect(result.icons.map((icon) => icon.nodeId)).toEqual(['1:1']);
    expect(result.collisions).toEqual([]);
  });
  it('keeps collision metadata when only one participant matches a filter', async () => {
    const result = await runFetch({ ...config, filters: { name: 'Icon/User' } }, 'test-token', {
      treeGateway: gateway(),
    });
    expect(result.icons.map((icon) => icon.nodeId)).toEqual(['1:2']);
    expect(result.collisions[0]?.conflictingNodes).toEqual(['1:2', '1:3']);
  });
  it('uses resolved library scope and exposes the real file key', async () => {
    const deps = {
      treeGateway: gateway({ ...tree, source: { fileKey: 'library-file', nodeId: '1:1' } }),
    };
    const result = await runFetch(
      { ...config, source: { type: 'libraryKey', libraryKey: 'published-key' } },
      'test-token',
      deps,
    );
    expect(result.icons.map((icon) => icon.nodeId)).toEqual(['1:1']);
    expect(result.source).toEqual({ fileKey: 'library-file', nodeId: '1:1' });
  });
  it('propagates runtime errors to the CLI boundary', async () => {
    const treeGateway: FigmaTreeGateway = {
      load: vi.fn().mockRejectedValue(new Error('network failed')),
    };
    await expect(runFetch(config, 'test-token', { treeGateway })).rejects.toThrow('network failed');
  });
  it('does not mutate the tree', async () => {
    const before = structuredClone(tree);
    await runFetch(config, 'test-token', { treeGateway: gateway() });
    expect(tree).toEqual(before);
  });
});
