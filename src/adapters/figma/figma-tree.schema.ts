import { z } from 'zod';
import type { FigmaNodeData } from '../../ports/figma-gateway.js';

// A scoped response can omit descendants of nodes outside the requested subtree.
const nodesWithChildren = new Set([
  'DOCUMENT',
  'CANVAS',
  'FRAME',
  'GROUP',
  'SECTION',
  'COMPONENT_SET',
  'COMPONENT',
  'INSTANCE',
  'TRANSFORM_GROUP',
  'BOOLEAN_OPERATION',
  'TABLE',
]);

export function validateFigmaTree(
  root: FigmaNodeData,
  scopeNodeId?: string,
): 'valid' | 'invalid-tree' | 'missing-node' {
  const seen = new Set<string>();
  let found = scopeNodeId === undefined;
  const pending = [{ node: root, insideScope: found }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { node } = entry;
    const scopeRoot = node.id === scopeNodeId;
    const insideScope = entry.insideScope || scopeRoot;
    if (
      !node.id ||
      seen.has(node.id) ||
      (insideScope && nodesWithChildren.has(node.type) && node.children === undefined)
    )
      return 'invalid-tree';
    found ||= scopeRoot;
    seen.add(node.id);
    for (const child of node.children ?? []) pending.push({ node: child, insideScope });
  }
  return found ? 'valid' : 'missing-node';
}

export const figmaNodeSchema: z.ZodType = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    children: z.array(figmaNodeSchema).optional(),
  }),
);

export const figmaFileResponseSchema = z.object({
  name: z.string(),
  version: z.string().min(1),
  document: z.object({
    id: z.string(),
    name: z.string(),
    type: z.literal('DOCUMENT'),
    children: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        type: z.literal('CANVAS'),
        children: z.array(figmaNodeSchema).optional(),
      }),
    ),
  }),
});

export const figmaNodesResponseSchema = z.object({
  name: z.string(),
  nodes: z.record(
    z.string(),
    z
      .object({
        document: figmaNodeSchema,
      })
      .nullable(),
  ),
});

export const figmaComponentMetaResponseSchema = z.object({
  meta: z.object({
    file_key: z.string().min(1),
    node_id: z.string().min(1),
  }),
});
