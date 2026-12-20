import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { runFetch } from '../../src/application/index.js';
import { FigmaApiTreeGateway, FigmaSvgExportAdapter } from '../../src/adapters/figma/index.js';
import { FsWorkspaceAdapter } from '../../src/adapters/workspace/index.js';
import { createSyncPlan } from '../../src/core/sync/index.js';
import { icon, success, planInput } from '../fixtures/sync.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'iconsync-integration-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});
const tree = {
  name: 'Library',
  version: 'fixture-revision',
  document: {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      {
        id: '0:1',
        name: 'Icons',
        type: 'CANVAS',
        children: [{ id: '1:1', name: 'Icon/Star', type: 'COMPONENT', children: [] }],
      },
    ],
  },
};

describe('tasks 05–08 integration', () => {
  it('resolves a library, fetches read-only, exports from the real file key, plans and applies through workspace', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string) => {
        requests.push(input);
        if (input.includes('/components/'))
          return new Response(
            JSON.stringify({ meta: { file_key: 'resolved-file', node_id: '1:1' } }),
          );
        if (input.includes('/files/')) return new Response(JSON.stringify(tree));
        if (input.includes('/images/resolved-file?'))
          return new Response(JSON.stringify({ images: { '1:1': 'https://cdn.test/star.svg' } }));
        if (input === 'https://cdn.test/star.svg') return new Response('<svg>star</svg>');
        throw new Error('Unexpected fixture request');
      }),
    );
    const listed = await runFetch(
      { source: { type: 'libraryKey', libraryKey: 'published-key' }, outputDir: 'icons' },
      'fixture-token',
      { treeGateway: new FigmaApiTreeGateway() },
    );
    expect(requests).toHaveLength(2);
    expect(await readdir(root)).toEqual([]);
    const exported = await new FigmaSvgExportAdapter({ retryDelayMs: 0 }).export({
      sourceFileKey: listed.source.fileKey,
      nodeIds: listed.icons.map((icon) => icon.nodeId),
      token: 'fixture-token',
    });
    const ws = new FsWorkspaceAdapter({ projectRoot: root, outputDir: 'icons' });
    const plan = createSyncPlan({
      scope: {
        sourceFileKey: listed.source.fileKey,
        ...(listed.source.nodeId ? { nodeId: listed.source.nodeId } : {}),
      },
      remoteIcons: listed.icons,
      collisions: listed.collisions,
      exportResult: exported,
      workspace: await ws.readSnapshot(),
    });
    expect(plan.deletes).toEqual([]);
    expect((await ws.apply(plan)).errors).toEqual([]);
    expect(await readFile(join(root, 'icons/star.svg'), 'utf8')).toBe('<svg>star</svg>');
    expect((await ws.readSnapshot()).manifest.icons[0]?.sourceFileKey).toBe('resolved-file');
    expect(requests.some((url) => url.includes('/images/unknown'))).toBe(false);
  });

  it('saves successful exports but preserves failed and stale icons during partial export', async () => {
    const ws = new FsWorkspaceAdapter({ projectRoot: root, outputDir: 'icons' });
    const allIcons = [icon(), icon('1:2', 'user.svg'), icon('1:9', 'stale.svg')];
    await ws.apply(
      createSyncPlan(
        planInput({
          workspace: await ws.readSnapshot(),
          remoteIcons: allIcons,
          exportResult: {
            sourceFileKey: 'file-A',
            results: [success(), success('1:2'), success('1:9')],
          },
        }),
      ),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((input: string) => {
        if (input.includes('/images/'))
          return new Response(
            JSON.stringify({ images: { '1:1': 'https://cdn.test/star.svg', '1:2': null } }),
          );
        return new Response('<svg>updated</svg>');
      }),
    );
    const exported = await new FigmaSvgExportAdapter({ retryDelayMs: 0 }).export({
      sourceFileKey: 'file-A',
      nodeIds: ['1:1', '1:2'],
      token: 'fixture-token',
    });
    const plan = createSyncPlan(
      planInput({
        workspace: await ws.readSnapshot(),
        remoteIcons: allIcons.slice(0, 2),
        exportResult: exported,
      }),
    );
    expect(plan.deletes).toEqual([]);
    const result = await ws.apply(plan);
    expect(plan.errors).toHaveLength(1);
    expect(result.errors).toEqual([]);
    expect(await readFile(join(root, 'icons/star.svg'), 'utf8')).toBe('<svg>updated</svg>');
    expect(await readFile(join(root, 'icons/user.svg'), 'utf8')).toBe('<svg>star</svg>');
    expect(await readFile(join(root, 'icons/stale.svg'), 'utf8')).toBe('<svg>star</svg>');
  });
});

it('reports a partial dry-run twice without touching SVG, manifest or logs', async () => {
  const ws = new FsWorkspaceAdapter({ projectRoot: root, outputDir: 'icons' });
  const local = [icon(), icon('1:9', 'stale.svg')];
  await ws.apply(
    createSyncPlan(
      planInput({
        workspace: await ws.readSnapshot(),
        remoteIcons: local,
        exportResult: { sourceFileKey: 'file-A', results: [success(), success('1:9')] },
      }),
    ),
  );
  await rm(join(root, 'icons/star.svg'));
  const manifestPath = join(root, '.iconsync/manifest.json');
  const manifest = await readFile(manifestPath, 'utf8');
  await mkdir(join(root, '.iconsync/logs'));
  const logPath = join(root, '.iconsync/logs/old.log');
  await writeFile(logPath, 'existing log');

  const preload = join(root, 'figma-fixture.mjs');
  const remote = structuredClone(tree);
  remote.document.children[0]?.children.push({
    id: '1:2',
    name: 'Icon/User',
    type: 'COMPONENT',
    children: [],
  });
  await writeFile(
    preload,
    [
      'globalThis.fetch = (input) => {',
      '  if (input.includes("/files/")) return Promise.resolve(Response.json(' +
        JSON.stringify(remote) +
        '));',
      '  if (input.includes("/images/")) return Promise.resolve(Response.json({images: {"1:1": "https://fixture.invalid/star.svg", "1:2": null}}));',
      '  if (input === "https://fixture.invalid/star.svg") return Promise.resolve(new Response("<svg>star</svg>"));',
      '  throw new Error("Unexpected request");',
      '};',
    ].join('\n'),
  );
  const run = () =>
    spawnSync(
      process.execPath,
      [
        '--import',
        pathToFileURL(preload).href,
        '--import',
        import.meta.resolve('tsx'),
        resolve('src/cli/main.ts'),
        'sync',
        '--dry-run',
        '--file-key',
        'file-A',
        '--output-dir',
        'icons',
      ],
      {
        cwd: root,
        env: { ...process.env, FIGMA_ACCESS_TOKEN: 'fixture-token' },
        encoding: 'utf8',
        timeout: 10000,
      },
    );

  const first = run();
  const second = run();
  expect(first.error).toBeUndefined();
  expect(first.status).toBe(1);
  expect(first.stdout).toContain('Обновить: 1\n  star.svg');
  expect(first.stdout).toContain('Удалить: 0');
  expect(first.stderr).toContain('1:2: Missing export URL');
  expect(second.status).toBe(first.status);
  expect(second.stdout).toBe(first.stdout);
  expect(second.stderr).toBe(first.stderr);
  expect(await readFile(manifestPath, 'utf8')).toBe(manifest);
  expect(await readFile(logPath, 'utf8')).toBe('existing log');
  expect(await readdir(join(root, '.iconsync/logs'))).toEqual(['old.log']);
  expect(await readdir(join(root, 'icons'))).toEqual(['stale.svg']);
  expect(await readFile(join(root, 'icons/stale.svg'), 'utf8')).toBe('<svg>star</svg>');
});
