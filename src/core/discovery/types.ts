import type { DesignTreeDto, FigmaNodeData } from '../../ports/figma-gateway.js';

export type { DesignTreeDto, FigmaNodeData };

export interface DiscoveredIconDto {
  readonly nodeId: string;
  readonly name: string;
  readonly pageName: string;
  readonly componentSetName?: string;
}

export interface DiscoveryOptions {
  readonly namePrefixes?: readonly string[];
  readonly scopeNodeId?: string;
  readonly pageNames?: readonly string[];
}
