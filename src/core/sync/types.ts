import type { PlannedIconDto, NamingCollision } from '../naming/index.js';
import type { ExportBatchResultDto } from '../../ports/figma-export-gateway.js';
import type { ManifestEntry, WorkspaceSnapshotDto } from '../../ports/workspace-gateway.js';

export interface SyncScopeDto {
  readonly sourceFileKey: string;
  readonly nodeId?: string;
  readonly discoveryRestricted?: boolean;
  readonly filters?: { readonly name?: string; readonly page?: string };
}

export interface SyncIssueDto {
  readonly nodeId?: string;
  readonly path?: string;
  readonly message: string;
}

export interface SyncConflictDto {
  readonly path: string;
  readonly nodeIds: readonly string[];
  readonly reason: string;
}

export interface SyncWriteDto extends ManifestEntry {
  readonly svg: string;
  readonly expectedHash?: string;
}

export interface SyncDeleteDto extends ManifestEntry {
  readonly expectedHash?: string;
}

export interface SyncPlanInput {
  readonly scope: SyncScopeDto;
  readonly remoteIcons: readonly PlannedIconDto[];
  readonly collisions: readonly NamingCollision[];
  readonly exportResult: ExportBatchResultDto;
  readonly workspace: WorkspaceSnapshotDto;
}

export interface SyncPlan {
  readonly scope: SyncScopeDto;
  readonly exportComplete: boolean;
  readonly creates: readonly SyncWriteDto[];
  readonly updates: readonly SyncWriteDto[];
  readonly renameCycles?: readonly (readonly string[])[];
  readonly deletes: readonly SyncDeleteDto[];
  readonly skips: readonly ManifestEntry[];
  readonly conflicts: readonly SyncConflictDto[];
  readonly errors: readonly SyncIssueDto[];
}

export function isFullSyncScope(scope: SyncScopeDto): boolean {
  return (
    !scope.nodeId &&
    !scope.discoveryRestricted &&
    scope.filters?.name === undefined &&
    scope.filters?.page === undefined
  );
}
