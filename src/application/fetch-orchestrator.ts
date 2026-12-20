import type {
  FigmaTreeGateway,
  FigmaTreeTarget,
  ResolvedFigmaSourceDto,
} from '../ports/figma-gateway.js';
import type { ResolvedConfig } from '../config/index.js';
import { discoverIcons } from '../core/discovery/index.js';
import {
  planNaming,
  prepareIcon,
  type PlannedIconDto,
  type NamingCollision,
} from '../core/naming/index.js';

export interface FetchOrchestratorDeps {
  readonly treeGateway: FigmaTreeGateway;
}

export interface FetchResultDto {
  readonly source: ResolvedFigmaSourceDto;
  readonly version: string;
  readonly icons: readonly PlannedIconDto[];
  readonly collisions: readonly NamingCollision[];
}

export async function runFetch(
  config: ResolvedConfig,
  token: string,
  deps: FetchOrchestratorDeps,
): Promise<FetchResultDto> {
  const target: FigmaTreeTarget =
    config.source.type === 'fileKey'
      ? {
          type: 'file',
          fileKey: config.source.fileKey,
          ...(config.source.nodeId ? { nodeId: config.source.nodeId } : {}),
          token,
        }
      : { type: 'library', libraryKey: config.source.libraryKey, token };
  const tree = await deps.treeGateway.load(target);
  const discovered = discoverIcons(tree, {
    ...(config.discovery?.pageNames ? { pageNames: config.discovery.pageNames } : {}),
    ...(config.discovery?.namePrefixes ? { namePrefixes: config.discovery.namePrefixes } : {}),
    ...(tree.source.nodeId ? { scopeNodeId: tree.source.nodeId } : {}),
  });
  const rules = {
    ...config.naming,
    ...(config.discovery?.namePrefixes ? { namePrefixes: config.discovery.namePrefixes } : {}),
  };
  const prepared = discovered.map((icon) => prepareIcon(icon, rules));
  const name = config.filters?.name?.toLowerCase();
  const page = config.filters?.page;
  const icons = prepared.filter(
    (icon) =>
      (name === undefined ||
        icon.name.toLowerCase().includes(name) ||
        icon.relativePath.includes(name)) &&
      (page === undefined || icon.pageName === page),
  );
  const selectedNodes = new Set(icons.map((icon) => icon.nodeId));
  const collisions = planNaming(discovered, rules).collisions.filter((collision) =>
    collision.conflictingNodes.some((nodeId) => selectedNodes.has(nodeId)),
  );
  return {
    source: tree.source,
    version: tree.version,
    icons: Object.freeze(icons),
    collisions: Object.freeze(collisions),
  };
}
