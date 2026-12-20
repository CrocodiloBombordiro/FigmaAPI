import type { DesignTreeDto, FigmaNodeData } from '../../ports/figma-gateway.js';
import type { DiscoveredIconDto, DiscoveryOptions } from './types.js';

export function discoverIcons(
  tree: DesignTreeDto,
  options: DiscoveryOptions = {},
): readonly DiscoveredIconDto[] {
  const icons: DiscoveredIconDto[] = [];
  const hasPageRules = (options.pageNames?.length ?? 0) > 0;
  const hasPrefixRules = (options.namePrefixes?.length ?? 0) > 0;

  function traverse(node: FigmaNodeData, pageName: string, componentSetName?: string): void {
    const isComponent = node.type === 'COMPONENT';
    const isComponentSet = node.type === 'COMPONENT_SET';

    const currentComponentSetName = isComponentSet ? node.name : componentSetName;

    if (isComponent) {
      const pageMatches = options.pageNames?.includes(pageName) ?? false;
      const prefixMatches =
        options.namePrefixes?.some(
          (prefix) =>
            node.name.startsWith(prefix) || (componentSetName?.startsWith(prefix) ?? false),
        ) ?? false;

      const matchesDiscoveryRules =
        (!hasPageRules && !hasPrefixRules) ||
        (hasPageRules && pageMatches) ||
        (hasPrefixRules && prefixMatches);

      if (matchesDiscoveryRules) {
        icons.push({
          nodeId: node.id,
          name: node.name,
          pageName,
          ...(componentSetName ? { componentSetName } : {}),
        });
      }
    }

    if (node.children) {
      for (const child of node.children) {
        traverse(child, pageName, currentComponentSetName);
      }
    }
  }

  function findAndTraverse(
    node: FigmaNodeData,
    pageName: string,
    targetId: string,
    componentSetName?: string,
    found: { value: boolean } = { value: false },
  ): void {
    if (found.value) return;

    const currentComponentSetName = node.type === 'COMPONENT_SET' ? node.name : componentSetName;

    if (node.id === targetId) {
      found.value = true;
      traverse(node, pageName, currentComponentSetName);
      return;
    }

    if (node.children) {
      for (const child of node.children) {
        findAndTraverse(child, pageName, targetId, currentComponentSetName, found);
      }
    }
  }

  if (tree.document.children) {
    if (options.scopeNodeId && options.scopeNodeId !== tree.document.id) {
      const scopeTargetId = options.scopeNodeId;
      let targetFound = false;

      for (const page of tree.document.children) {
        if (page.type === 'CANVAS') {
          const pageName = page.name;
          const foundBox = { value: false };
          findAndTraverse(page, pageName, scopeTargetId, undefined, foundBox);
          if (foundBox.value) {
            targetFound = true;
            break;
          }
        }
      }

      if (!targetFound) {
        return Object.freeze([]);
      }
    } else {
      for (const page of tree.document.children) {
        if (page.type === 'CANVAS') {
          const pageName = page.name;
          if (page.children) {
            for (const child of page.children) {
              traverse(child, pageName);
            }
          }
        }
      }
    }
  }

  return Object.freeze(icons);
}
