import { describe, expect, it, vi } from 'vitest';
import { runDryRun } from '../../../src/application/index.js';
import type { ResolvedConfig } from '../../../src/config/index.js';
import type { LoadedDesignTreeDto } from '../../../src/ports/figma-gateway.js';
import { managed, snapshot, success } from '../../fixtures/sync.js';

const config: ResolvedConfig = {
  source: { type: 'fileKey', fileKey: 'file-A' },
  outputDir: 'icons',
};
const star = { id: '1:1', name: 'Icon/Star', type: 'COMPONENT' };
const user = { id: '1:2', name: 'Icon/User', type: 'COMPONENT' };
const stale = managed('1:9', 'stale.svg');

function fixture(children = [star], nodeId?: string) {
  const tree: LoadedDesignTreeDto = {
    source: { fileKey: 'file-A', ...(nodeId ? { nodeId } : {}) },
    name: 'Mock file',
    version: 'fixture-revision',
    document: {
      id: '0:0',
      name: 'Document',
      type: 'DOCUMENT',
      children: [{ id: '0:1', name: 'Icons', type: 'CANVAS', children }],
    },
  };
  return {
    treeGateway: { load: vi.fn().mockResolvedValue(tree) },
    exportGateway: {
      export: vi.fn().mockResolvedValue({
        sourceFileKey: 'file-A',
        results: children.map((icon) => success(icon.id)),
      }),
    },
    workspace: { readSnapshot: vi.fn().mockResolvedValue(snapshot([stale])) },
  };
}

describe('runDryRun', () => {
  it('reports what is removable when the remote file has no icons left', async () => {
    const deps = fixture([]);
    const result = await runDryRun(config, 'dummy', deps);
    expect(result.deletes).toEqual(['stale.svg']);
    expect(result.exitCode).toBe(0);
  });

  it('continues after a partial export and suppresses deletes', async () => {
    const deps = fixture([star, user]);
    deps.exportGateway.export.mockResolvedValue({
      sourceFileKey: 'file-A',
      results: [
        success(),
        { status: 'error', nodeId: user.id, kind: 'network', message: 'download failed' },
      ],
    });
    const result = await runDryRun(config, 'dummy', deps);
    expect(result.creates).toEqual(['star.svg']);
    expect(result.deletes).toEqual([]);
    expect(result.errors).toEqual([{ nodeId: user.id, message: 'download failed' }]);
    expect(result.exitCode).toBe(1);
  });

  it('exports only the resolved library node using the actual file key', async () => {
    const deps = fixture([star, user], star.id);
    const result = await runDryRun(
      { ...config, source: { type: 'libraryKey', libraryKey: 'published-key' } },
      'dummy',
      deps,
    );
    expect(deps.exportGateway.export).toHaveBeenCalledWith({
      sourceFileKey: 'file-A',
      version: 'fixture-revision',
      nodeIds: [star.id],
      token: 'dummy',
    });
    expect(result.deletes).toEqual([]);
    expect(result.creates).toEqual(['star.svg']);
  });

  it.each([
    { filters: { name: 'star' } },
    { filters: { page: 'Icons' } },
    { discovery: { pageNames: ['Icons'] } },
    { discovery: { namePrefixes: ['Icon/'] } },
  ])('suppresses deletes for restricted discovery %j', async (options) => {
    const result = await runDryRun({ ...config, ...options }, 'dummy', fixture());
    expect(result.deletes).toEqual([]);
    expect(result.creates).toEqual(['star.svg']);
  });

  it('reports collisions without planning writes to the conflicting path', async () => {
    const result = await runDryRun(
      config,
      'dummy',
      fixture([star, user, { ...user, id: '1:3', name: 'User' }]),
    );
    expect(result.creates).toEqual(['star.svg']);
    expect(result.deletes).toEqual([]);
    expect(result.conflicts[0]).toMatchObject({ path: 'user.svg', nodeIds: ['1:2', '1:3'] });
    expect(result.exitCode).toBe(1);
  });
});
