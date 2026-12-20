import type { ResolvedConfig } from '../config/index.js';
import {
  createSyncPlan,
  type SyncPlan,
  type SyncConflictDto,
  type SyncIssueDto,
  type SyncScopeDto,
} from '../core/sync/index.js';
import type { FigmaExportGateway } from '../ports/figma-export-gateway.js';
import type { FigmaTreeGateway } from '../ports/figma-gateway.js';
import type { WorkspaceGateway } from '../ports/workspace-gateway.js';
import { runFetch } from './fetch-orchestrator.js';

export interface DryRunDeps {
  readonly treeGateway: FigmaTreeGateway;
  readonly exportGateway: FigmaExportGateway;
  readonly workspace: Pick<WorkspaceGateway, 'readSnapshot'>;
}

export interface SyncReportDto {
  readonly scope: SyncScopeDto;
  readonly creates: readonly string[];
  readonly updates: readonly string[];
  readonly deletes: readonly string[];
  readonly skips: readonly string[];
  readonly conflicts: readonly SyncConflictDto[];
  readonly errors: readonly SyncIssueDto[];
  readonly exitCode: 0 | 1;
}

async function prepareSyncPlan(
  config: ResolvedConfig,
  token: string,
  deps: DryRunDeps,
): Promise<SyncPlan> {
  const { source, version, icons, collisions } = await runFetch(config, token, deps);
  const workspace = await deps.workspace.readSnapshot();
  const exportResult = await deps.exportGateway.export({
    sourceFileKey: source.fileKey,
    version,
    nodeIds: icons.map((icon) => icon.nodeId),
    token,
  });
  return createSyncPlan({
    scope: {
      sourceFileKey: source.fileKey,
      ...(source.nodeId ? { nodeId: source.nodeId } : {}),
      filters: {
        ...(config.filters?.name !== undefined ? { name: config.filters.name } : {}),
        ...(config.filters?.page !== undefined ? { page: config.filters.page } : {}),
      },
      discoveryRestricted:
        (config.discovery?.pageNames?.length ?? 0) > 0 ||
        (config.discovery?.namePrefixes?.length ?? 0) > 0,
    },
    remoteIcons: icons,
    collisions,
    exportResult,
    workspace,
  });
}

export async function runDryRun(
  config: ResolvedConfig,
  token: string,
  deps: DryRunDeps,
): Promise<SyncReportDto> {
  const plan = await prepareSyncPlan(config, token, deps);
  return {
    scope: plan.scope,
    creates: plan.creates.map((entry) => entry.path),
    updates: plan.updates.map((entry) => entry.path),
    deletes: plan.deletes.map((entry) => entry.path),
    skips: plan.skips.map((entry) => entry.path),
    conflicts: plan.conflicts,
    errors: plan.errors,
    exitCode: plan.exportComplete ? 0 : 1,
  };
}

export async function runSync(
  config: ResolvedConfig,
  token: string,
  deps: DryRunDeps & { readonly workspace: WorkspaceGateway },
): Promise<SyncReportDto> {
  const plan = await prepareSyncPlan(config, token, deps);
  const applied = await deps.workspace.apply(plan);
  const written = new Set(applied.written.map((entry) => entry.path));
  const errors = [...plan.errors, ...applied.errors];
  return {
    scope: plan.scope,
    creates: plan.creates.filter((entry) => written.has(entry.path)).map((entry) => entry.path),
    updates: plan.updates.filter((entry) => written.has(entry.path)).map((entry) => entry.path),
    deletes: applied.deleted.map((entry) => entry.path),
    skips: plan.skips.map((entry) => entry.path),
    conflicts: plan.conflicts,
    errors,
    exitCode: plan.exportComplete && errors.length === 0 ? 0 : 1,
  };
}
