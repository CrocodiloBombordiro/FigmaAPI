import { lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isSafeRelativePath } from '../../core/paths/index.js';
import { WorkspaceError } from '../../ports/workspace-gateway.js';

export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export async function safePath(
  root: string,
  relativePath: string,
  boundary = root,
): Promise<string> {
  if (!isSafeRelativePath(relativePath))
    throw new WorkspaceError(`Unsafe workspace path: ${relativePath}`);
  const target = resolve(root, relativePath);
  let current = resolve(boundary);
  const checkedPath = relative(current, target);
  if (isAbsolute(checkedPath) || checkedPath === '..' || checkedPath.startsWith(`..${sep}`))
    throw new WorkspaceError(`Unsafe workspace path: ${relativePath}`);
  for (const segment of ['', ...checkedPath.split(sep)]) {
    if (segment) current = join(current, segment);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink())
        throw new WorkspaceError(
          `Symbolic links are not allowed in workspace paths: ${relativePath}`,
        );
      if (!stat.isDirectory() && !stat.isFile())
        throw new WorkspaceError(`Unsupported workspace file: ${relativePath}`);
    } catch (error: unknown) {
      if (!isMissing(error)) throw error;
    }
  }
  return current;
}

export async function writeAtomic(
  root: string,
  relativePath: string,
  content: string | Uint8Array,
  boundary = root,
): Promise<void> {
  const target = await safePath(root, relativePath, boundary);
  await mkdir(dirname(target), { recursive: true });
  await safePath(root, relativePath, boundary);
  const temporary = join(dirname(target), `.iconsync-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx');
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await safePath(root, relativePath, boundary);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
