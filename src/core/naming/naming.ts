import type { DiscoveredIconDto } from '../discovery/index.js';
import { hasPortableNameLengths, isSafeRelativePath } from '../paths/index.js';
import type { NamingPlan, NamingRules, PlannedIconDto, NamingCollision } from './types.js';

export function toKebabCase(input: string): string {
  return input
    .trim()
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[\s_/]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function stripPrefixes(name: string, prefixes: readonly string[] = []): string {
  const actualPrefixes = prefixes.length > 0 ? prefixes : ['Icon/'];
  let longestMatch = '';

  for (const prefix of actualPrefixes) {
    if (name.startsWith(prefix) && prefix.length > longestMatch.length) {
      longestMatch = prefix;
    }
  }

  return longestMatch ? name.slice(longestMatch.length) : name;
}

const latinLetters =
  'a b v g d e yo zh z i y k l m n o p r s t u f kh ts ch sh shch _ y _ e yu ya'.split(' ');
const russianLetters = new Map(
  Array.from('абвгдеёжзийклмнопрстуфхцчшщъыьэюя').map((letter, index) => [
    letter,
    latinLetters[index] ?? '',
  ]),
);

function transliterate(name: string): string {
  return name
    .normalize('NFC')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1-$2')
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1-$2')
    .replace(/[а-яё]/gi, (letter) => {
      const latin = russianLetters.get(letter.toLowerCase()) ?? '';
      return latin === '_' ? '' : latin;
    });
}

function nameSegments(name: string, rules: NamingRules): string[] {
  const removed = new Set(
    (rules.removeSegments ?? ['Icon']).map((segment) => segment.toLowerCase()),
  );
  const trimmed = rules.namePrefixes?.length ? stripPrefixes(name, rules.namePrefixes) : name;
  return trimmed
    .split('/')
    .map((segment) => segment.trim())
    .filter(
      (segment) =>
        !removed.has(segment.toLowerCase()) &&
        (!(rules.removeNumericSegments ?? true) || !/^\d+$/.test(segment)),
    )
    .map((segment) =>
      toKebabCase(rules.transliteration === 'none' ? segment : transliterate(segment)),
    )
    .filter(Boolean);
}

export function prepareIcon(icon: DiscoveredIconDto, rules: NamingRules = {}): PlannedIconDto {
  const segments = nameSegments(icon.name, rules);
  if (icon.componentSetName) {
    const set = nameSegments(icon.componentSetName, rules);
    const setName = set.pop();
    if (setName) {
      const variant = segments.shift();
      segments.unshift(...set, variant ? `${setName}-${variant}` : setName);
    }
  }
  const name = segments.join((rules.preserveHierarchy ?? true) ? '/' : '-');
  const candidate = `${name}.svg`;
  const fallback = toKebabCase(icon.nodeId.replaceAll(':', '-')) || 'unnamed';
  const relativePath =
    name && isSafeRelativePath(candidate) && hasPortableNameLengths(candidate)
      ? candidate
      : `icon-${fallback}.svg`;
  const fileName = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  return { ...icon, fileName, relativePath };
}

export function planNaming(
  icons: readonly DiscoveredIconDto[],
  rules: NamingRules = {},
): NamingPlan {
  const plannedIcons: PlannedIconDto[] = [];
  const seenFileNames = new Map<string, string[]>();

  const sortedIcons = [...icons].sort((a, b) =>
    a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0,
  );

  for (const icon of sortedIcons) {
    const prepared = prepareIcon(icon, rules);
    const { relativePath } = prepared;

    const existingNodes = seenFileNames.get(relativePath);
    if (existingNodes) {
      existingNodes.push(icon.nodeId);
    } else {
      seenFileNames.set(relativePath, [icon.nodeId]);
      plannedIcons.push(prepared);
    }
  }

  const collisions: NamingCollision[] = [];
  for (const [relativePath, nodeIds] of seenFileNames.entries()) {
    if (nodeIds.length > 1) {
      const fileName = relativePath.slice(relativePath.lastIndexOf('/') + 1);
      collisions.push({
        fileName,
        ...(fileName !== relativePath ? { relativePath } : {}),
        conflictingNodes: [...nodeIds].sort(),
      });
    }
  }

  return {
    plannedIcons: Object.freeze(plannedIcons),
    collisions: Object.freeze(collisions),
  };
}
