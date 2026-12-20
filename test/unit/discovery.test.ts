import { describe, expect, it } from 'vitest';
import { type DesignTreeDto, discoverIcons } from '../../src/core/discovery/index.js';

describe('discoverIcons (Task T3)', () => {
  const mockTree: DesignTreeDto = {
    name: 'Test Figma File',
    document: {
      id: '0:0',
      name: 'Document',
      type: 'DOCUMENT',
      children: [
        {
          id: '0:1',
          name: 'IconsPage',
          type: 'CANVAS',
          children: [
            {
              id: '1:2',
              name: 'arrow-left',
              type: 'COMPONENT',
            },
            {
              id: '2:0',
              name: 'Social Icons',
              type: 'COMPONENT_SET',
              children: [
                { id: '2:1', name: 'variant=github', type: 'COMPONENT' },
                { id: '2:2', name: 'variant=twitter', type: 'COMPONENT' },
              ],
            },
            {
              id: '3:0',
              name: 'Unused Frame',
              type: 'FRAME',
              children: [{ id: '3:1', name: 'check-mark', type: 'COMPONENT' }],
            },
            {
              id: '5:0',
              name: 'Controls',
              type: 'COMPONENT_SET',
              children: [{ id: '5:1', name: 'Icon/Arrow', type: 'COMPONENT' }],
            },
          ],
        },
        {
          id: '0:2',
          name: 'OtherPage',
          type: 'CANVAS',
          children: [
            {
              id: '4:1',
              name: 'Icon/Other',
              type: 'COMPONENT',
            },
            {
              id: '4:2',
              name: 'regular-icon',
              type: 'COMPONENT',
            },
          ],
        },
      ],
    },
  };

  it('должен находить компоненты, раскрывать COMPONENT_SET и игнорировать контейнеры', () => {
    const icons = discoverIcons(mockTree);

    expect(icons).toHaveLength(7);
    expect(icons).toEqual([
      { nodeId: '1:2', name: 'arrow-left', pageName: 'IconsPage' },
      {
        nodeId: '2:1',
        name: 'variant=github',
        pageName: 'IconsPage',
        componentSetName: 'Social Icons',
      },
      {
        nodeId: '2:2',
        name: 'variant=twitter',
        pageName: 'IconsPage',
        componentSetName: 'Social Icons',
      },
      { nodeId: '3:1', name: 'check-mark', pageName: 'IconsPage' },
      {
        nodeId: '5:1',
        name: 'Icon/Arrow',
        pageName: 'IconsPage',
        componentSetName: 'Controls',
      },
      { nodeId: '4:1', name: 'Icon/Other', pageName: 'OtherPage' },
      { nodeId: '4:2', name: 'regular-icon', pageName: 'OtherPage' },
    ]);
  });

  it('set Controls с дочерним Icon/Arrow находится по префиксу Icon/', () => {
    const icons = discoverIcons(mockTree, { namePrefixes: ['Icon/'] });

    expect(icons).toContainEqual({
      nodeId: '5:1',
      name: 'Icon/Arrow',
      pageName: 'IconsPage',
      componentSetName: 'Controls',
    });
  });

  it("при pageNames: ['IconsPage'] и namePrefixes: ['Icon/'] отрабатывает OR-семантика: находятся arrow-left (по странице), Icon/Arrow и Icon/Other (по префиксу), но regular-icon не попадает", () => {
    const icons = discoverIcons(mockTree, {
      pageNames: ['IconsPage'],
      namePrefixes: ['Icon/'],
    });

    // arrow-left подходит по странице IconsPage
    expect(icons).toContainEqual({
      nodeId: '1:2',
      name: 'arrow-left',
      pageName: 'IconsPage',
    });

    // Icon/Arrow подходит по странице и префиксу
    expect(icons).toContainEqual({
      nodeId: '5:1',
      name: 'Icon/Arrow',
      pageName: 'IconsPage',
      componentSetName: 'Controls',
    });

    // Icon/Other подходит по префиксу 'Icon/' (хотя он на OtherPage)
    expect(icons).toContainEqual({
      nodeId: '4:1',
      name: 'Icon/Other',
      pageName: 'OtherPage',
    });

    // regular-icon с другой страницы не должен попадать ни по странице, ни по префиксу
    const regularIconFound = icons.some((icon) => icon.nodeId === '4:2');
    expect(regularIconFound).toBe(false);
  });

  it('должен корректно отрабатывать существующий scopeNodeId', () => {
    // Ограничиваем область поиска фреймом "Unused Frame" (id: '3:0')
    const icons = discoverIcons(mockTree, { scopeNodeId: '3:0' });

    expect(icons).toEqual([{ nodeId: '3:1', name: 'check-mark', pageName: 'IconsPage' }]);
  });

  it('должен возвращать пустой массив для несуществующего scopeNodeId', () => {
    const icons = discoverIcons(mockTree, { scopeNodeId: '999:999' });

    expect(icons).toEqual([]);
  });

  it('исходный документ после вызова не должен изменяться (immutability)', () => {
    const originalDocumentName = mockTree.document.name;
    const originalChildrenCount = mockTree.document.children?.length ?? 0;

    discoverIcons(mockTree);

    expect(mockTree.document.name).toBe(originalDocumentName);
    expect(mockTree.document.children?.length ?? 0).toBe(originalChildrenCount);
  });
});
