import type { ManifestEntry } from '../../ports/workspace-gateway.js';
import {
  hasDirectoryCaseConflict,
  hasPortableNameLengths,
  indexDirectoryCasing,
  isSafeRelativePath,
  pathKey,
} from '../paths/index.js';
import type {
  SyncPlan,
  SyncPlanInput,
  SyncWriteDto,
  SyncIssueDto,
  SyncConflictDto,
  SyncDeleteDto,
} from './types.js';
import { isFullSyncScope } from './types.js';

export function createSyncPlan(input: SyncPlanInput): SyncPlan {
  const { scope, remoteIcons, exportResult, workspace } = input;
  if (!scope.sourceFileKey || exportResult.sourceFileKey !== scope.sourceFileKey)
    throw new Error('Export source does not match sync source');
  const creates: SyncWriteDto[] = [];
  const updates: SyncWriteDto[] = [];
  const skips: ManifestEntry[] = [];
  const errors: SyncIssueDto[] = [];
  const conflicts = new Map<string, SyncConflictDto>();
  const files = new Map(workspace.files.map((file) => [pathKey(file.path), file]));
  const directories = new Set(workspace.directories?.map(pathKey));
  const nonDirectories = new Set([...files.keys(), ...(workspace.otherFiles ?? []).map(pathKey)]);
  const owners = new Map(workspace.manifest.icons.map((entry) => [pathKey(entry.path), entry]));
  const results = new Map(exportResult.results.map((result) => [result.nodeId, result]));
  const duplicateResults = new Set(
    exportResult.results
      .filter(
        (result, index, all) => all.findIndex((other) => other.nodeId === result.nodeId) !== index,
      )
      .map((result) => result.nodeId),
  );
  const icons = [...remoteIcons].sort(
    (a, b) => compare(a.relativePath, b.relativePath) || compare(a.nodeId, b.nodeId),
  );
  const desiredPaths = new Set(icons.map((icon) => pathKey(icon.relativePath)));
  const directoryCasing = indexDirectoryCasing(
    workspace.directories ?? [],
    icons.map((icon) => icon.relativePath).filter(isSvgPath),
  );
  const remoteByNode = new Map(icons.map((icon) => [icon.nodeId, icon]));
  for (const result of exportResult.results) {
    if (!remoteByNode.has(result.nodeId) && result.status === 'error') {
      errors.push({ nodeId: result.nodeId, message: result.message });
    }
  }
  const addConflict = (path: string, nodeIds: readonly string[], reason: string) => {
    const key = pathKey(path);
    const existing = conflicts.get(key);
    conflicts.set(key, {
      path: existing?.path ?? path,
      nodeIds: [...new Set([...(existing?.nodeIds ?? []), ...nodeIds])].sort(),
      reason,
    });
  };
  for (const collision of input.collisions) {
    const path = collision.relativePath ?? collision.fileName;
    addConflict(path, collision.conflictingNodes, 'Several icons use the same path');
  }
  const seenPaths = new Map<string, string>();
  const seenNodes = new Set<string>();
  for (const icon of icons) {
    if (!isSvgPath(icon.relativePath)) {
      errors.push({ nodeId: icon.nodeId, message: 'Unsafe SVG path' });
      continue;
    }
    const key = pathKey(icon.relativePath);
    const previous = seenPaths.get(key);
    if (previous)
      addConflict(icon.relativePath, [previous, icon.nodeId], 'Several icons use the same path');
    seenPaths.set(key, icon.nodeId);
    if (seenNodes.has(icon.nodeId)) {
      errors.push({ nodeId: icon.nodeId, message: 'Duplicate remote node ID' });
      for (const candidate of icons.filter((candidate) => candidate.nodeId === icon.nodeId))
        addConflict(candidate.relativePath, [icon.nodeId], 'Duplicate remote node ID');
    }
    seenNodes.add(icon.nodeId);
    const owner = owners.get(key);
    const file = files.get(key);
    if (directories.has(key) || hasFileAncestor(key, nonDirectories)) {
      addConflict(
        icon.relativePath,
        [icon.nodeId],
        'Output path is blocked by a directory or file',
      );
    } else if ((file && !owner) || (owner && owner.sourceFileKey !== scope.sourceFileKey)) {
      addConflict(
        icon.relativePath,
        [icon.nodeId],
        'Path belongs to an unmanaged file or another source',
      );
    } else if (
      hasDirectoryCaseConflict(icon.relativePath, directoryCasing) ||
      (owner && owner.path !== icon.relativePath) ||
      (file && file.path !== icon.relativePath)
    ) {
      addConflict(icon.relativePath, [icon.nodeId], 'Path differs only in letter case');
    }
  }
  const fullFile = isFullSyncScope(scope);
  const moves = new Map<string, { owner: string; path: string }>();
  if (fullFile) {
    for (const icon of icons) {
      const key = pathKey(icon.relativePath);
      const owner = owners.get(key);
      const file = files.get(key);
      if (
        !conflicts.has(key) &&
        owner?.sourceFileKey === scope.sourceFileKey &&
        owner.nodeId !== icon.nodeId &&
        (!file || file.path === icon.relativePath) &&
        results.get(icon.nodeId)?.status === 'success' &&
        !duplicateResults.has(icon.nodeId)
      ) {
        moves.set(icon.nodeId, { owner: owner.nodeId, path: icon.relativePath });
      }
    }
  }
  const renameCycles = findRenameCycles(moves);
  const cyclePaths = new Set(renameCycles.flat());
  for (const icon of icons) {
    const owner = owners.get(pathKey(icon.relativePath));
    if (!owner || owner.nodeId === icon.nodeId || owner.sourceFileKey !== scope.sourceFileKey)
      continue;
    const replacement = remoteByNode.get(owner.nodeId);
    const exported = results.get(owner.nodeId);
    const replacementOwner = replacement && owners.get(pathKey(replacement.relativePath));
    const replacementFile = replacement && files.get(pathKey(replacement.relativePath));
    const replacementIsCurrent =
      replacement &&
      replacement.relativePath !== icon.relativePath &&
      !conflicts.has(pathKey(replacement.relativePath)) &&
      replacementOwner?.sourceFileKey === scope.sourceFileKey &&
      replacementOwner.nodeId === owner.nodeId &&
      replacementOwner.path === replacement.relativePath &&
      replacementFile?.path === replacement.relativePath &&
      exported?.status === 'success' &&
      !duplicateResults.has(owner.nodeId) &&
      replacementOwner.hash === exported.hash &&
      replacementFile.hash === exported.hash;
    if (!fullFile || (replacement && !replacementIsCurrent && !cyclePaths.has(icon.relativePath))) {
      addConflict(
        icon.relativePath,
        [owner.nodeId, icon.nodeId],
        'Path belongs to another node that must be preserved',
      );
    }
  }
  for (const icon of icons) {
    const result = results.get(icon.nodeId);
    if (!result || result.status === 'error' || duplicateResults.has(icon.nodeId)) {
      errors.push({
        nodeId: icon.nodeId,
        message: result?.status === 'error' ? result.message : 'Missing or duplicate export result',
      });
      continue;
    }
    if (conflicts.has(pathKey(icon.relativePath)) || !isSvgPath(icon.relativePath)) continue;
    const entry: ManifestEntry = {
      sourceFileKey: scope.sourceFileKey,
      nodeId: icon.nodeId,
      path: icon.relativePath,
      hash: result.hash,
    };
    const file = files.get(pathKey(entry.path));
    if (file?.hash === result.hash && !cyclePaths.has(entry.path)) {
      skips.push(entry);
      continue;
    }
    const operation: SyncWriteDto = {
      ...entry,
      svg: result.svg,
      ...(file ? { expectedHash: file.hash } : {}),
    };
    const existing = workspace.manifest.icons.some(
      (local) => local.sourceFileKey === scope.sourceFileKey && local.nodeId === icon.nodeId,
    );
    (existing || file ? updates : creates).push(operation);
  }
  const exportsSucceeded = errors.length === 0 && duplicateResults.size === 0;
  const deletes: SyncDeleteDto[] = [];
  if (isFullSyncScope(scope) && exportsSucceeded && conflicts.size === 0) {
    for (const entry of workspace.manifest.icons) {
      if (entry.sourceFileKey !== scope.sourceFileKey || desiredPaths.has(pathKey(entry.path)))
        continue;
      const file = files.get(pathKey(entry.path));
      if (
        directories.has(pathKey(entry.path)) ||
        hasFileAncestor(pathKey(entry.path), nonDirectories)
      ) {
        addConflict(entry.path, [entry.nodeId], 'Managed path is blocked by a directory or file');
        continue;
      }
      if (
        hasDirectoryCaseConflict(entry.path, directoryCasing) ||
        (file && file.path !== entry.path)
      ) {
        addConflict(entry.path, [entry.nodeId], 'Path differs only in letter case');
        continue;
      }
      deletes.push({ ...entry, ...(file ? { expectedHash: file.hash } : {}) });
    }
  }
  deletes.sort((a, b) => compare(a.path, b.path));
  errors.sort((a, b) => compare(a.nodeId ?? '', b.nodeId ?? '') || compare(a.message, b.message));
  const orderedConflicts = [...conflicts.values()].sort((a, b) => compare(a.path, b.path));
  return {
    scope,
    exportComplete: exportsSucceeded && conflicts.size === 0,
    creates: Object.freeze(creates),
    updates: Object.freeze(updates),
    ...(renameCycles.length > 0 ? { renameCycles } : {}),
    deletes: Object.freeze(conflicts.size === 0 ? deletes : []),
    skips: Object.freeze(skips),
    conflicts: Object.freeze(orderedConflicts),
    errors: Object.freeze(errors),
  };
}

function isSvgPath(path: string): boolean {
  return isSafeRelativePath(path) && hasPortableNameLengths(path) && path.endsWith('.svg');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasFileAncestor(path: string, files: ReadonlySet<string>): boolean {
  for (
    let separator = path.indexOf('/');
    separator >= 0;
    separator = path.indexOf('/', separator + 1)
  ) {
    if (files.has(path.slice(0, separator))) return true;
  }
  return false;
}

function findRenameCycles(moves: ReadonlyMap<string, { owner: string; path: string }>): string[][] {
  const visited = new Set<string>();
  const cycles: string[][] = [];
  for (const node of moves.keys()) {
    const route = new Map<string, number>();
    const paths: string[] = [];
    let current = node;
    while (!visited.has(current)) {
      const start = route.get(current);
      if (start !== undefined) {
        cycles.push(paths.slice(start));
        break;
      }
      const move = moves.get(current);
      if (!move) break;
      route.set(current, paths.length);
      paths.push(move.path);
      current = move.owner;
    }
    for (const visitedNode of route.keys()) visited.add(visitedNode);
  }
  return cycles;
}
