import type { SyncPlan, SyncIssueDto } from '../core/sync/index.js';

export interface ManifestEntry {
  readonly sourceFileKey: string;
  readonly nodeId: string;
  readonly path: string;
  readonly hash: string;
}

export interface Manifest {
  readonly version: 1;
  readonly outputDir: string;
  readonly icons: readonly ManifestEntry[];
}

export interface WorkspaceFileDto {
  readonly path: string;
  readonly hash: string;
}

export interface WorkspaceSnapshotDto {
  readonly manifest: Manifest;
  readonly files: readonly WorkspaceFileDto[];
  readonly directories?: readonly string[];
  readonly otherFiles?: readonly string[];
}

export interface WorkspaceApplyResultDto {
  readonly written: readonly ManifestEntry[];
  readonly deleted: readonly ManifestEntry[];
  /** Errors from applying operations. Planning errors and conflicts stay in SyncPlan. */
  readonly errors: readonly SyncIssueDto[];
}

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceError';
  }
}

export interface WorkspaceGateway {
  readSnapshot(): Promise<WorkspaceSnapshotDto>;
  apply(plan: SyncPlan): Promise<WorkspaceApplyResultDto>;
}
