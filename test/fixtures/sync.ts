import { createHash } from 'node:crypto';
import type { PlannedIconDto } from '../../src/core/naming/index.js';
import type { SyncPlanInput } from '../../src/core/sync/index.js';
import type { ManifestEntry, WorkspaceSnapshotDto } from '../../src/ports/workspace-gateway.js';
import type { SvgExportSuccessDto } from '../../src/ports/figma-export-gateway.js';

export const svg = '<svg>star</svg>';
export const hash = (content: string) => createHash('sha256').update(content).digest('hex');
export const icon = (nodeId = '1:1', path = 'star.svg'): PlannedIconDto => ({
  nodeId,
  name: path,
  pageName: 'Icons',
  fileName: path,
  relativePath: path,
});
export const success = (nodeId = '1:1', content = svg): SvgExportSuccessDto => ({
  status: 'success',
  nodeId,
  svg: content,
  hash: hash(content),
});
export const managed = (
  nodeId = '1:1',
  path = 'star.svg',
  content = svg,
  sourceFileKey = 'file-A',
): ManifestEntry => ({ sourceFileKey, nodeId, path, hash: hash(content) });
export const snapshot = (entries: readonly ManifestEntry[] = []): WorkspaceSnapshotDto => ({
  manifest: { version: 1, outputDir: 'icons', icons: entries },
  files: entries.map((entry) => ({ path: entry.path, hash: entry.hash })),
});
export function planInput(overrides: Partial<SyncPlanInput> = {}): SyncPlanInput {
  return {
    scope: { sourceFileKey: 'file-A' },
    remoteIcons: [icon()],
    collisions: [],
    exportResult: { sourceFileKey: 'file-A', results: [success()] },
    workspace: snapshot(),
    ...overrides,
  };
}
