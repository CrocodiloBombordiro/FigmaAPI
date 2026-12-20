import { z } from 'zod';
import { isSafeRelativePath, pathKey } from '../../core/paths/index.js';
import type { Manifest, ManifestEntry } from '../../ports/workspace-gateway.js';
import { WorkspaceError } from '../../ports/workspace-gateway.js';

const schema = z.strictObject({
  version: z.literal(1),
  outputDir: z.string().min(1),
  icons: z.array(
    z.strictObject({
      sourceFileKey: z.string().min(1),
      nodeId: z.string().min(1),
      path: z.string().refine((path) => isSafeRelativePath(path) && path.endsWith('.svg')),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
});

export function parseManifest(raw: string, outputDir: string): Manifest {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new WorkspaceError('Manifest is not valid JSON; existing state was preserved');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success)
    throw new WorkspaceError('Invalid or unsupported manifest; existing state was preserved');
  if (parsed.data.outputDir !== outputDir)
    throw new WorkspaceError('Manifest belongs to a different output directory');
  const paths = parsed.data.icons.map((entry) => pathKey(entry.path));
  if (new Set(paths).size !== paths.length)
    throw new WorkspaceError('Manifest contains duplicate paths');
  return parsed.data;
}

export function serializeManifest(manifest: Manifest): string {
  return (
    JSON.stringify({ ...manifest, icons: [...manifest.icons].sort(compareEntries) }, null, 2) + '\n'
  );
}

function compareEntries(a: ManifestEntry, b: ManifestEntry): number {
  const left = `${a.sourceFileKey}\0${a.nodeId}\0${a.path}`;
  const right = `${b.sourceFileKey}\0${b.nodeId}\0${b.path}`;
  return left < right ? -1 : left > right ? 1 : 0;
}
