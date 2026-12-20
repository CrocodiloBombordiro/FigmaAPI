import { readFileSync } from 'node:fs';

const fixture = JSON.parse(
  readFileSync(new URL('../../test/fixtures/figma-file.json', import.meta.url)),
);
const mode = process.env.ICONSYNC_FIXTURE_MODE ?? 'initial';
const icons = new Map([
  ['1:1', mode === 'initial' ? 'star' : 'star updated'],
  ['1:2', 'user'],
  ['1:9', 'old'],
  ['2:1', 'arrow'],
]);

if (mode !== 'initial') {
  fixture.document.children[0].children = fixture.document.children[0].children.filter(
    (node) => node.id !== '1:9',
  );
}
if (mode === 'partial') icons.set('2:1', 'arrow changed');

if (mode === 'localized') {
  fixture.document.children = [
    {
      id: '0:1',
      name: 'Icons',
      type: 'CANVAS',
      children: [
        {
          id: '1:1',
          name: 'Icon/Assets/24/Navigation/Стрелка Влево',
          type: 'COMPONENT',
          children: [],
        },
      ],
    },
  ];
}

if (mode === 'nested-component' || mode === 'truncated-component') {
  const parent = fixture.document.children[0].children[0];
  if (mode === 'nested-component') {
    parent.children = [{ id: '1:10', name: 'Icon/Nested', type: 'COMPONENT', children: [] }];
    icons.set('1:10', 'nested');
  } else {
    delete parent.children;
  }
}

if (mode === 'truncated-unrelated-containers') {
  fixture.document.children[0].children.push({
    id: '3:0',
    name: 'Unrelated frame',
    type: 'FRAME',
  });
  fixture.document.children.push({
    id: '0:3',
    name: 'Unrelated page',
    type: 'CANVAS',
  });
}

if (mode === 'duplicate-container') {
  fixture.document.children.push({
    id: '0:1',
    name: 'Duplicate page',
    type: 'CANVAS',
    children: [],
  });
}

if (mode === 'long-name') {
  fixture.document.children[0].children[0].name = 'Icon/' + 'x'.repeat(260);
}

if (mode === 'incomplete-container' || mode === 'empty-container') {
  fixture.document.children = [
    {
      id: '0:1',
      name: 'Icons',
      type: 'CANVAS',
      children: [
        {
          id: '2:0',
          name: 'Icon container',
          type: 'FRAME',
          ...(mode === 'empty-container' ? { children: [] } : {}),
        },
      ],
    },
  ];
}

globalThis.fetch = async (input) => {
  const url = new URL(input);
  if (url.hostname === 'api.figma.com') {
    if (url.pathname === '/v1/files/file-A') {
      if (mode === 'malformed-tree') {
        return Response.json({
          name: 'Fixture',
          version: fixture.version,
          document: { id: '0:0', name: 'Invalid root', type: 'FRAME' },
        });
      }
      if (mode === 'unavailable') return new Response(null, { status: 503 });
      return Response.json(fixture);
    }
    if (url.pathname === '/v1/components/throttled-set') return new Response(null, { status: 404 });
    if (url.pathname === '/v1/component_sets/throttled-set')
      return new Response(null, { status: 429 });
    if (url.pathname === '/v1/components/published-user') {
      return Response.json({ meta: { file_key: 'file-A', node_id: '1:2' } });
    }
    if (url.pathname === '/v1/images/file-A') {
      if (url.searchParams.get('version') !== fixture.version)
        return Response.json(
          { err: 'Expected the revision from the tree response' },
          { status: 400 },
        );
      const ids = (url.searchParams.get('ids') ?? '').split(',');
      return Response.json({
        images: Object.fromEntries(
          ids.map((id) => [
            id,
            mode === 'partial' && id === '1:2' ? null : `https://svg.fixture.invalid/${id}`,
          ]),
        ),
      });
    }
  }
  if (url.hostname === 'svg.fixture.invalid') {
    if (mode === 'html-export' && url.pathname === '/1:1')
      return new Response('<html><body><svg/></body></html>', {
        headers: { 'Content-Type': 'text/html' },
      });
    const name = icons.get(url.pathname.slice(1));
    return name
      ? new Response(`<svg xmlns="http://www.w3.org/2000/svg"><title>${name}</title></svg>`)
      : new Response(null, { status: 404 });
  }
  throw new Error('Unexpected request to Figma fixture');
};
