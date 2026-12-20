import type { DiscoveredIconDto } from '../discovery/index.js';

export interface NamingRules {
  readonly namePrefixes?: readonly string[];
  readonly transliteration?: 'ru-latin' | 'none' | undefined;
  readonly preserveHierarchy?: boolean | undefined;
  readonly removeSegments?: readonly string[] | undefined;
  readonly removeNumericSegments?: boolean | undefined;
}

export interface PlannedIconDto extends DiscoveredIconDto {
  readonly fileName: string;
  readonly relativePath: string;
}

export interface NamingCollision {
  readonly fileName: string;
  readonly relativePath?: string;
  readonly conflictingNodes: readonly string[];
}

export interface NamingPlan {
  readonly plannedIcons: readonly PlannedIconDto[];
  readonly collisions: readonly NamingCollision[];
}
