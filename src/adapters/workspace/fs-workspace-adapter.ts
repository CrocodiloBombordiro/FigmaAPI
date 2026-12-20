import { createHash } from 'node:crypto';
import { readFile, readdir, rm, mkdir, open } from 'node:fs/promises';
import { resolve, relative, sep, dirname, isAbsolute, parse } from 'node:path';
import type {
  Manifest,
  ManifestEntry,
  WorkspaceGateway,
  WorkspaceSnapshotDto,
  WorkspaceApplyResultDto,
  WorkspaceFileDto,
} from '../../ports/workspace-gateway.js';
import { WorkspaceError } from '../../ports/workspace-gateway.js';
import type { SyncPlan, SyncIssueDto, SyncWriteDto } from '../../core/sync/index.js';
import { isFullSyncScope } from '../../core/sync/index.js';
import {
  hasDirectoryCaseConflict,
  indexDirectoryCasing,
  isSafeRelativePath,
  pathKey,
} from '../../core/paths/index.js';
import { isMissing, safePath, writeAtomic } from '../filesystem/index.js';
import { parseManifest, serializeManifest } from './manifest.js';

export interface FsWorkspaceAdapterOptions {
  readonly projectRoot?: string;
  readonly outputDir: string;
  readonly manifestPath?: string;
}

export class FsWorkspaceAdapter implements WorkspaceGateway {
  private readonly projectRoot: string;
  private readonly outputDir: string;
  private readonly outputIdentity: string;
  private readonly outputBoundary: string;
  private readonly manifestPath: string;

  constructor(options: FsWorkspaceAdapterOptions) {
    this.projectRoot = resolve(options.projectRoot ?? process.cwd());
    this.outputDir = resolve(this.projectRoot, options.outputDir);
    const outputRelativePath = relative(this.projectRoot, this.outputDir);
    this.outputIdentity = outputRelativePath.split(sep).join('/') || '.';
    const external =
      isAbsolute(outputRelativePath) ||
      outputRelativePath === '..' ||
      outputRelativePath.startsWith(`..${sep}`);
    this.outputBoundary = external ? parse(this.outputDir).root : this.projectRoot;
    this.manifestPath = options.manifestPath ?? '.iconsync/manifest.json';
    if (!isSafeRelativePath(this.manifestPath)) throw new WorkspaceError('Unsafe manifest path');
  }

  async readSnapshot(): Promise<WorkspaceSnapshotDto> {
    const manifest = await this.readManifest();
    const files: WorkspaceFileDto[] = [];
    const directories: string[] = [];
    const otherFiles: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      const fullPath = await safePath(
        this.outputDir,
        directory ? `${directory}/.probe` : '.probe',
        this.outputBoundary,
      );
      // safePath checks the root and every directory without following links.
      const dirPath = dirname(fullPath);
      let entries;
      try {
        entries = await readdir(dirPath, { withFileTypes: true });
      } catch (error: unknown) {
        if (isMissing(error)) return;
        throw error;
      }
      for (const entry of entries) {
        const path = directory ? `${directory}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink())
          throw new WorkspaceError(`Symbolic link in output directory: ${path}`);
        if (entry.isDirectory()) {
          directories.push(path);
          await walk(path);
          continue;
        }
        if (!entry.name.toLowerCase().endsWith('.svg')) {
          otherFiles.push(path);
          continue;
        }
        const target = await safePath(this.outputDir, path, this.outputBoundary);
        if (!entry.isFile()) throw new WorkspaceError(`Unsupported SVG file: ${path}`);
        files.push({
          path,
          hash: createHash('sha256')
            .update(await readFile(target))
            .digest('hex'),
        });
      }
    };
    await walk('');
    if (new Set(files.map((file) => pathKey(file.path))).size !== files.length) {
      throw new WorkspaceError('Output contains paths that differ only in letter case');
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return {
      manifest,
      files,
      ...(directories.length > 0 ? { directories: directories.sort() } : {}),
      ...(otherFiles.length > 0 ? { otherFiles: otherFiles.sort() } : {}),
    };
  }

  async apply(plan: SyncPlan): Promise<WorkspaceApplyResultDto> {
    const lockPath = await safePath(this.projectRoot, `${this.manifestPath}.lock`);
    await mkdir(dirname(lockPath), { recursive: true });
    let lock;
    try {
      lock = await open(lockPath, 'wx');
    } catch {
      throw new WorkspaceError('Workspace is locked or cannot be locked');
    }
    try {
      return await this.applyLocked(plan);
    } finally {
      await lock.close();
      await rm(lockPath, { force: true });
    }
  }

  private async applyLocked(plan: SyncPlan): Promise<WorkspaceApplyResultDto> {
    const snapshot = await this.readSnapshot();
    await this.validatePlan(plan, snapshot);
    const icons = new Map(snapshot.manifest.icons.map((entry) => [pathKey(entry.path), entry]));
    const previouslyManagedPaths = new Set(icons.keys());
    const errors: SyncIssueDto[] = [];
    const written: ManifestEntry[] = [];
    const deleted: ManifestEntry[] = [];
    const cycles = plan.renameCycles ?? [];
    const cyclePaths = new Set(cycles.flat());
    const cycleBackups = new Map<string, Buffer | null>();
    const updatesByPath = new Map(plan.updates.map((entry) => [entry.path, entry]));
    for (const entry of plan.skips) icons.set(pathKey(entry.path), entry);
    for (const cycle of cycles) {
      const entries = cycle.map((path) => {
        const entry = updatesByPath.get(path);
        if (!entry) throw new WorkspaceError('Rename cycle has no matching update');
        return entry;
      });
      const applied = await this.applyRenameCycle(entries, cycleBackups, errors);
      for (const entry of applied) {
        const managed = manifestEntry(entry);
        icons.set(pathKey(entry.path), managed);
        written.push(managed);
      }
    }
    for (const entry of [...plan.creates, ...plan.updates]) {
      if (cyclePaths.has(entry.path)) continue;
      try {
        await writeAtomic(this.outputDir, entry.path, entry.svg, this.outputBoundary);
        const managed = manifestEntry(entry);
        icons.set(pathKey(entry.path), managed);
        written.push(managed);
      } catch (error: unknown) {
        errors.push(ioIssue(entry.nodeId, entry.path, error));
      }
    }
    // Persist ownership before deleting old paths, so a crash cannot orphan a renamed file.
    const manifest: Manifest = { ...snapshot.manifest, icons: [...icons.values()] };
    if (serializeManifest(manifest) !== serializeManifest(snapshot.manifest)) {
      try {
        await this.persistManifest(manifest);
      } catch (error: unknown) {
        errors.push(manifestIssue(this.manifestPath, error));
        const retained: ManifestEntry[] = [];
        for (const entry of written) {
          const backup = cycleBackups.get(entry.path);
          if (backup !== undefined) {
            if (!(await this.restoreRename(entry, backup, errors))) retained.push(entry);
            continue;
          }
          if (previouslyManagedPaths.has(pathKey(entry.path))) {
            retained.push(entry);
            continue;
          }
          try {
            await rm(await safePath(this.outputDir, entry.path, this.outputBoundary), {
              force: true,
            });
          } catch (rollbackError: unknown) {
            retained.push(entry);
            errors.push({
              nodeId: entry.nodeId,
              path: entry.path,
              message: `Cannot roll back new SVG (${errorCode(rollbackError)})`,
            });
          }
        }
        return { written: retained, deleted, errors };
      }
    }
    if (errors.length === 0 && plan.exportComplete && isFullSyncScope(plan.scope)) {
      for (const entry of plan.deletes) {
        try {
          await rm(await safePath(this.outputDir, entry.path, this.outputBoundary), {
            force: true,
          });
          icons.delete(pathKey(entry.path));
          deleted.push(entry);
        } catch (error: unknown) {
          errors.push(ioIssue(entry.nodeId, entry.path, error));
          break;
        }
      }
    }
    const finalManifest: Manifest = { ...manifest, icons: [...icons.values()] };
    if (serializeManifest(finalManifest) !== serializeManifest(manifest)) {
      try {
        await this.persistManifest(finalManifest);
      } catch (error: unknown) {
        errors.push(manifestIssue(this.manifestPath, error));
      }
    }
    return {
      written: Object.freeze(written),
      deleted: Object.freeze(deleted),
      errors: Object.freeze(errors),
    };
  }

  private async applyRenameCycle(
    entries: readonly SyncWriteDto[],
    backups: Map<string, Buffer | null>,
    errors: SyncIssueDto[],
  ): Promise<readonly SyncWriteDto[]> {
    const previous = new Map<string, Buffer | null>();
    const written: SyncWriteDto[] = [];
    for (const entry of entries) {
      try {
        const target = await safePath(this.outputDir, entry.path, this.outputBoundary);
        const content = await readFile(target);
        if (createHash('sha256').update(content).digest('hex') !== entry.expectedHash)
          throw new WorkspaceError('Rename target changed after planning');
        previous.set(entry.path, content);
      } catch (error: unknown) {
        if (isMissing(error) && entry.expectedHash === undefined) {
          previous.set(entry.path, null);
          continue;
        }
        errors.push(ioIssue(entry.nodeId, entry.path, error));
        return [];
      }
    }
    for (const entry of entries) {
      try {
        await writeAtomic(this.outputDir, entry.path, entry.svg, this.outputBoundary);
        written.push(entry);
      } catch (error: unknown) {
        errors.push(ioIssue(entry.nodeId, entry.path, error));
        const retained: SyncWriteDto[] = [];
        for (const changed of written.toReversed()) {
          const backup = previous.get(changed.path);
          if (backup !== undefined && !(await this.restoreRename(changed, backup, errors))) {
            backups.set(changed.path, backup);
            retained.push(changed);
          }
        }
        return retained;
      }
    }
    for (const [path, content] of previous) backups.set(path, content);
    return written;
  }

  private async restoreRename(
    entry: ManifestEntry,
    backup: Buffer | null,
    errors: SyncIssueDto[],
  ): Promise<boolean> {
    try {
      if (backup === null) {
        await rm(await safePath(this.outputDir, entry.path, this.outputBoundary), { force: true });
      } else {
        await writeAtomic(this.outputDir, entry.path, backup, this.outputBoundary);
      }
      return true;
    } catch (error: unknown) {
      errors.push({
        nodeId: entry.nodeId,
        path: entry.path,
        message: `Cannot roll back rename (${errorCode(error)})`,
      });
      return false;
    }
  }

  private async readManifest(): Promise<Manifest> {
    const path = await safePath(this.projectRoot, this.manifestPath);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error: unknown) {
      if (isMissing(error)) return { version: 1, outputDir: this.outputIdentity, icons: [] };
      throw new WorkspaceError('Cannot read manifest; existing state was preserved');
    }
    return parseManifest(raw, this.outputIdentity);
  }

  private async persistManifest(manifest: Manifest): Promise<void> {
    // Validate our own state before replacing the last valid manifest.
    const raw = serializeManifest(manifest);
    parseManifest(raw, this.outputIdentity);
    await writeAtomic(this.projectRoot, this.manifestPath, raw);
  }

  private async validatePlan(plan: SyncPlan, snapshot: WorkspaceSnapshotDto): Promise<void> {
    const owners = new Map(snapshot.manifest.icons.map((entry) => [pathKey(entry.path), entry]));
    const files = new Map(snapshot.files.map((file) => [pathKey(file.path), file]));
    const directories = new Set(snapshot.directories?.map(pathKey));
    const operations = [...plan.creates, ...plan.updates, ...plan.skips, ...plan.deletes];
    const directoryCasing = indexDirectoryCasing(
      snapshot.directories ?? [],
      operations.map((entry) => entry.path),
    );
    const blocked = new Set(plan.conflicts.map((conflict) => pathKey(conflict.path)));
    const writes = new Set<string>();
    if (!plan.scope.sourceFileKey) throw new WorkspaceError('Missing sync source');
    if (
      plan.deletes.length > 0 &&
      (!isFullSyncScope(plan.scope) ||
        !plan.exportComplete ||
        plan.errors.length > 0 ||
        plan.conflicts.length > 0)
    )
      throw new WorkspaceError('Deletes are forbidden for scoped or partial runs');
    for (const entry of operations) {
      if (entry.sourceFileKey !== plan.scope.sourceFileKey || !entry.path.endsWith('.svg'))
        throw new WorkspaceError('Operation belongs to a different source or is not SVG');
      await safePath(this.outputDir, entry.path, this.outputBoundary);
      if (directories.has(pathKey(entry.path)))
        throw new WorkspaceError('Operation targets a directory');
      if (hasDirectoryCaseConflict(entry.path, directoryCasing))
        throw new WorkspaceError('Operation uses a directory that differs only in letter case');
      if (blocked.has(pathKey(entry.path)))
        throw new WorkspaceError('Operation uses a conflicting path');
    }
    for (const entry of [...plan.creates, ...plan.updates]) {
      const key = pathKey(entry.path);
      if (writes.has(key)) throw new WorkspaceError('Duplicate write path');
      writes.add(key);
      const owner = owners.get(key);
      const file = files.get(key);
      if ((file && !owner) || (owner && owner.sourceFileKey !== plan.scope.sourceFileKey))
        throw new WorkspaceError('Cannot overwrite an unmanaged file or another source');
      if (
        owner &&
        (owner.path !== entry.path ||
          (owner.nodeId !== entry.nodeId && !isFullSyncScope(plan.scope)))
      )
        throw new WorkspaceError('Cannot replace a different managed path or node');
      if (file?.hash !== entry.expectedHash || (file && file.path !== entry.path))
        throw new WorkspaceError('Workspace changed after planning');
      if (createHash('sha256').update(entry.svg).digest('hex') !== entry.hash)
        throw new WorkspaceError('SVG hash does not match its content');
    }
    const cyclePaths = new Set<string>();
    const updatesByPath = new Map(plan.updates.map((entry) => [entry.path, entry]));
    for (const cycle of plan.renameCycles ?? []) {
      if (cycle.length < 2 || !isFullSyncScope(plan.scope))
        throw new WorkspaceError('Invalid rename cycle');
      const oldOwners = new Set<string>();
      const newOwners = new Set<string>();
      for (const path of cycle) {
        const update = updatesByPath.get(path);
        const owner = owners.get(pathKey(path));
        if (cyclePaths.has(path) || !update || !owner)
          throw new WorkspaceError('Invalid rename cycle path');
        cyclePaths.add(path);
        oldOwners.add(owner.nodeId);
        newOwners.add(update.nodeId);
      }
      if (
        oldOwners.size !== cycle.length ||
        newOwners.size !== cycle.length ||
        [...newOwners].some((owner) => !oldOwners.has(owner))
      )
        throw new WorkspaceError('Rename cycle ownership changed after planning');
    }
    for (const entry of plan.skips) {
      const owner = owners.get(pathKey(entry.path));
      if (
        owner?.sourceFileKey !== plan.scope.sourceFileKey ||
        owner.path !== entry.path ||
        (owner.nodeId !== entry.nodeId && !isFullSyncScope(plan.scope)) ||
        files.get(pathKey(entry.path))?.path !== entry.path ||
        files.get(pathKey(entry.path))?.hash !== entry.hash
      )
        throw new WorkspaceError('Skipped file changed after planning');
      if (writes.has(pathKey(entry.path))) throw new WorkspaceError('Duplicate operation path');
      writes.add(pathKey(entry.path));
    }
    for (const entry of plan.deletes) {
      const key = pathKey(entry.path);
      const owner = owners.get(key);
      if (
        owner?.sourceFileKey !== entry.sourceFileKey ||
        owner.path !== entry.path ||
        owner.nodeId !== entry.nodeId ||
        owner.hash !== entry.hash
      )
        throw new WorkspaceError('Cannot delete a file not owned by this source');
      if (writes.has(key)) throw new WorkspaceError('Cannot delete an active output path');
      const file = files.get(key);
      if ((file && file.path !== entry.path) || file?.hash !== entry.expectedHash)
        throw new WorkspaceError('Delete target changed after planning');
    }
  }
}

function manifestEntry(entry: SyncWriteDto): ManifestEntry {
  const { sourceFileKey, nodeId, path, hash } = entry;
  return { sourceFileKey, nodeId, path, hash };
}

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : 'IO_ERROR';
}

function manifestIssue(path: string, error: unknown): SyncIssueDto {
  return {
    path,
    message: `Cannot save manifest (${errorCode(error)}). Rerun sync to reconcile it with the files on disk.`,
  };
}

function ioIssue(nodeId: string, path: string, error: unknown): SyncIssueDto {
  return { nodeId, message: `Cannot update ${path} (${errorCode(error)})` };
}
