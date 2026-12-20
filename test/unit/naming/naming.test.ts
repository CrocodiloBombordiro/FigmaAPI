import { describe, expect, it } from 'vitest';
import { planNaming, toKebabCase } from '../../../src/core/naming/index.js';
import { prepareIcon, stripPrefixes } from '../../../src/core/naming/index.js';
import type { DiscoveredIconDto } from '../../../src/core/discovery/types.js';

describe('toKebabCase', () => {
  it.each([
    ['ArrowLeft', 'arrow-left'],
    ['Icon/24/Arrow Left', 'icon-24-arrow-left'],
    ['some_icon_name', 'some-icon-name'],
    ['--Test--', 'test'],
  ])('превращает %s в %s', (input, expected) => {
    expect(toKebabCase(input)).toBe(expected);
  });
});

describe('planNaming', () => {
  const mockIcons: DiscoveredIconDto[] = [
    { nodeId: '1:1', name: 'Icon/ArrowLeft', pageName: 'Icons' },
    { nodeId: '1:2', name: 'Icon/User', pageName: 'Icons' },
    { nodeId: '1:3', name: 'User', pageName: 'Icons' },
    { nodeId: '1:4', name: 'Icon/', pageName: 'Icons' },
  ];

  it('правильно переименовывает и отрезает префиксы', () => {
    const plan = planNaming(mockIcons, { namePrefixes: ['Icon/'] });

    expect(plan.plannedIcons).toContainEqual(
      expect.objectContaining({ nodeId: '1:1', fileName: 'arrow-left.svg' }),
    );
    expect(plan.plannedIcons).toContainEqual(
      expect.objectContaining({ nodeId: '1:2', fileName: 'user.svg' }),
    );
  });

  it('находит коллизии и не добавляет дубликаты в план', () => {
    const plan = planNaming(mockIcons, { namePrefixes: ['Icon/'] });

    expect(plan.plannedIcons).toHaveLength(3);

    expect(plan.collisions).toHaveLength(1);
    expect(plan.collisions[0]).toEqual({
      fileName: 'user.svg',
      conflictingNodes: ['1:2', '1:3'],
    });
  });

  it('генерирует имя из ID, если после чистки префикса ничего не осталось', () => {
    const plan = planNaming(mockIcons, { namePrefixes: ['Icon/'] });

    expect(plan.plannedIcons).toContainEqual(
      expect.objectContaining({ nodeId: '1:4', fileName: 'icon-1-4.svg' }),
    );
  });
});
describe('stripPrefixes edge cases', () => {
  it('выбирает самый длинный префикс независимо от порядка', () => {
    expect(stripPrefixes('Icon/24/User', ['Icon/', 'Icon/24/'])).toBe('User');
    expect(stripPrefixes('Icon/24/User', ['Icon/24/', 'Icon/'])).toBe('User');
  });

  it('не удаляет префиксы цепочкой', () => {
    expect(stripPrefixes('Icon/Status/User', ['Icon/', 'Status/'])).toBe('Status/User');
  });
});

it('учитывает имя componentSet при формировании имени', () => {
  const iconsWithSets = [
    { nodeId: '2:1', name: 'Size=24', pageName: 'Icons', componentSetName: 'Icon/User' },
    { nodeId: '3:1', name: 'Size=24', pageName: 'Icons', componentSetName: 'Icon/Arrow' },
  ];

  const plan = planNaming(iconsWithSets);

  expect(plan.plannedIcons).toContainEqual(
    expect.objectContaining({ nodeId: '2:1', fileName: 'user-size24.svg' }),
  );
  expect(plan.plannedIcons).toContainEqual(
    expect.objectContaining({ nodeId: '3:1', fileName: 'arrow-size24.svg' }),
  );
  expect(plan.collisions).toHaveLength(0);
});

it('стабильно выбирает победителя коллизии (сортировка по nodeId)', () => {
  const icons = [
    { nodeId: '1:2', name: 'Icon/User', pageName: 'Icons' },
    { nodeId: '1:1', name: 'User', pageName: 'Icons' },
  ];

  const planDirect = planNaming(icons);
  const planReverse = planNaming([...icons].reverse());

  expect(planDirect.plannedIcons[0]?.nodeId).toBe('1:1');
  expect(planReverse.plannedIcons[0]?.nodeId).toBe('1:1');

  expect(planDirect.collisions[0]?.conflictingNodes).toEqual(['1:1', '1:2']);
});

it('normalizes Russian names, removes numeric folders and supports flat paths', () => {
  const icon = { nodeId: '1:1', name: 'Icon/24/Navigation/Стрелка Влево', pageName: 'Icons' };
  expect(prepareIcon({ ...icon, name: 'Icon/ЩукаЖёлтая' }).relativePath).toBe(
    'shchuka-zhyoltaya.svg',
  );
  expect(prepareIcon(icon).relativePath).toBe('navigation/strelka-vlevo.svg');
  expect(prepareIcon(icon, { preserveHierarchy: false }).relativePath).toBe(
    'navigation-strelka-vlevo.svg',
  );
  expect(
    prepareIcon(
      { ...icon, name: 'Icon/24/XMLLoader' },
      { removeSegments: [], removeNumericSegments: false },
    ).relativePath,
  ).toBe('icon/24/xml-loader.svg');
  expect(prepareIcon({ ...icon, name: '..//CON' }).relativePath).toBe('icon-1-1.svg');
  expect(prepareIcon({ ...icon, name: 'Стрелка' }, { transliteration: 'none' }).relativePath).toBe(
    'icon-1-1.svg',
  );
});

it('reports a collision only when the full nested paths match', () => {
  const icon = { nodeId: '1:1', name: 'Icon/Navigation/Arrow', pageName: 'Icons' };
  const icons = [
    icon,
    { ...icon, nodeId: '1:2', name: 'Icon/Controls/Arrow' },
    { ...icon, nodeId: '1:3' },
  ];
  expect(planNaming(icons).collisions).toEqual([
    {
      fileName: 'arrow.svg',
      relativePath: 'navigation/arrow.svg',
      conflictingNodes: ['1:1', '1:3'],
    },
  ]);
});

it('uses the same SVG path for canonically equivalent displayed Cyrillic names', () => {
  const common = { nodeId: '1:1', pageName: 'Icons' };
  const composed = prepareIcon({ ...common, name: 'Icon/Йод' });
  const decomposed = prepareIcon({ ...common, name: 'Icon/И\u0306од' });
  expect(composed.relativePath).toBe('yod.svg');
  expect(decomposed.relativePath).toBe(composed.relativePath);
});
