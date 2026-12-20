import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
const key = ['--file-key', 'file-A'];
const credentials = 'fixture-token';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'iconsync-cli-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function cli(args: readonly string[], mode = 'initial', token = credentials) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      '--import',
      pathToFileURL(resolve('tooling/demo/figma-http.mjs')).href,
      resolve('src/cli/main.ts'),
      ...args,
    ],
    {
      cwd: root,
      env: { ...process.env, FIGMA_ACCESS_TOKEN: token, ICONSYNC_FIXTURE_MODE: mode },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  expect(result.error).toBeUndefined();
  return result;
}

function sync(mode?: string, args: readonly string[] = []) {
  return cli(['sync', ...key, '--output-dir', 'icons', '--no-color', ...args], mode);
}

async function readLog(stdout: string) {
  const path = /^JSON-отчёт: (.+)$/m.exec(stdout)?.[1];
  if (!path) throw new Error('Missing report path');
  const log = await readFile(join(root, path), 'utf8');
  expect(log).not.toContain(credentials);
  return JSON.parse(log) as unknown;
}

describe('IconSync CLI', () => {
  it('previews, applies, removes stale files, and never rewrites an unchanged SVG or manifest', async () => {
    const listed = cli(['fetch', ...key]);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain('1:1\tIcon/Star\tIcons\tstar.svg');
    const preview = sync('initial', ['--dry-run']);
    expect(preview.status).toBe(0);
    expect(preview.stdout).toContain('Новые: 4');
    expect(await readdir(root)).toEqual([]);

    const initial = sync();
    expect(initial.status).toBe(0);
    expect(await readLog(initial.stdout)).toMatchObject({
      version: 1,
      creates: ['arrow.svg', 'old.svg', 'star.svg', 'user.svg'],
      exitCode: 0,
    });
    await writeFile(join(root, 'icons/custom.svg'), '<svg/>');
    const changed = sync('updated');
    expect(changed.status).toBe(0);
    expect(await readLog(changed.stdout)).toMatchObject({
      updates: ['star.svg'],
      deletes: ['old.svg'],
      skips: ['arrow.svg', 'user.svg'],
    });
    expect(await readdir(join(root, 'icons'))).toEqual([
      'arrow.svg',
      'custom.svg',
      'star.svg',
      'user.svg',
    ]);

    const tracked = ['icons/star.svg', '.iconsync/manifest.json'].map((file) => join(root, file));
    const before = await Promise.all(tracked.map((file) => stat(file, { bigint: true })));
    const repeat = sync('updated');
    expect(repeat.status).toBe(0);
    expect(await readLog(repeat.stdout)).toMatchObject({
      creates: [],
      updates: [],
      deletes: [],
      skips: ['arrow.svg', 'star.svg', 'user.svg'],
    });
    expect(
      await Promise.all(tracked.map(async (file) => (await stat(file, { bigint: true })).mtimeNs)),
    ).toEqual(before.map((file) => file.mtimeNs));
  }, 20000);

  it('keeps the failed SVG and stale files after partial export, with a structured log', async () => {
    expect(sync().status).toBe(0);
    const before = await readFile(join(root, 'icons/user.svg'), 'utf8');
    const result = sync('partial');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('1:2: Missing export URL');
    expect(await readLog(result.stdout)).toMatchObject({
      updates: ['arrow.svg', 'star.svg'],
      deletes: [],
      errors: [{ nodeId: '1:2', message: 'Missing export URL' }],
      exitCode: 1,
    });
    expect(await readFile(join(root, 'icons/user.svg'), 'utf8')).toBe(before);
    expect(await readFile(join(root, 'icons/old.svg'), 'utf8')).toContain('<title>old</title>');
  });

  it('preserves the existing SVG and manifest when an export returns HTML with inline SVG', async () => {
    expect(sync().status).toBe(0);
    const paths = ['icons/star.svg', 'icons/old.svg', '.iconsync/manifest.json'];
    const before = await Promise.all(paths.map((path) => readFile(join(root, path), 'utf8')));
    const result = sync('html-export');
    expect(result.status).toBe(1);
    expect(await readLog(result.stdout)).toMatchObject({
      updates: [],
      deletes: [],
      errors: [{ nodeId: '1:1' }],
      exitCode: 1,
    });
    expect(await Promise.all(paths.map((path) => readFile(join(root, path), 'utf8')))).toEqual(
      before,
    );
  });

  it('resolves a library key and a scoped URL using config and CLI overrides', async () => {
    await writeFile(
      join(root, 'iconsync.json'),
      JSON.stringify({
        source: { libraryKey: 'published-user' },
        outputDir: 'from-config',
      }),
    );
    const library = cli(['sync', '--config', 'iconsync.json']);
    expect(library.status).toBe(0);
    expect(await readdir(join(root, 'from-config'))).toEqual(['user.svg']);
    const scoped = cli([
      'sync',
      '--config',
      'iconsync.json',
      '--url',
      'https://www.figma.com/design/file-A/Example?node-id=0-1',
      '--filter-page',
      'Icons',
      '--filter-name',
      'star',
    ]);
    expect(scoped.status).toBe(0);
    expect(await readLog(scoped.stdout)).toMatchObject({ creates: ['star.svg'], deletes: [] });
    expect(await readdir(join(root, 'from-config'))).toEqual(['star.svg', 'user.svg']);
  });

  it.each([['fetch'], ['sync', '--dry-run'], ['sync']])(
    'reports a missing Figma node before writing with %s',
    (...command) => {
      const result = cli([
        ...command,
        '--url',
        'https://www.figma.com/design/file-A/Example?node-id=999-1',
        '--output-dir',
        'icons',
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Figma node 999:1 was not found');
      return expect(readdir(root)).resolves.toEqual([]);
    },
  );

  it('accepts an existing empty scoped node and preserves previously managed SVGs', async () => {
    expect(sync().status).toBe(0);
    const result = cli(
      [
        'sync',
        '--url',
        'https://www.figma.com/design/file-A/Example?node-id=2-0',
        '--output-dir',
        'icons',
      ],
      'empty-container',
    );
    expect(result.status).toBe(0);
    expect(await readLog(result.stdout)).toMatchObject({ creates: [], deletes: [], errors: [] });
    expect(await readdir(join(root, 'icons'))).toEqual([
      'arrow.svg',
      'old.svg',
      'star.svg',
      'user.svg',
    ]);
  });

  it('reports a collision with a custom file separately from export and write errors', async () => {
    await writeFile(join(root, 'star.svg'), '<svg>custom</svg>');
    const result = cli(['sync', ...key, '--output-dir', '.']);
    expect(result.status).toBe(1);
    expect(await readLog(result.stdout)).toMatchObject({
      creates: ['arrow.svg', 'old.svg', 'user.svg'],
      deletes: [],
      conflicts: [{ path: 'star.svg' }],
      errors: [],
    });
    expect(await readFile(join(root, 'star.svg'), 'utf8')).toBe('<svg>custom</svg>');
  });

  it.each(['', '  '])(
    'rejects blank output directory %j before creating files',
    async (outputDir) => {
      const result = cli(['sync', ...key, '--output-dir', outputDir]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('Папка вывода не должна быть пустой');
      expect(await readdir(root)).toEqual([]);
    },
  );

  it.each(['malformed-tree', 'incomplete-container'])(
    'rejects an invalid Figma tree before deleting managed SVGs: %s',
    async (mode) => {
      expect(sync().status).toBe(0);
      const manifest = await readFile(join(root, '.iconsync/manifest.json'), 'utf8');
      const result = sync(mode);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        mode === 'malformed-tree'
          ? 'Invalid file response structure'
          : 'Incomplete or ambiguous Figma file tree',
      );
      expect(await readdir(join(root, 'icons'))).toEqual([
        'arrow.svg',
        'old.svg',
        'star.svg',
        'user.svg',
      ]);
      expect(await readFile(join(root, '.iconsync/manifest.json'), 'utf8')).toBe(manifest);
      expect(await readdir(join(root, '.iconsync/logs'))).toHaveLength(1);
    },
  );

  it.each(['truncated-component', 'duplicate-container'])(
    'preserves existing files when a full file tree is incomplete or ambiguous: %s',
    async (mode) => {
      expect(sync('nested-component').status).toBe(0);
      const nested = await readFile(join(root, 'icons/nested.svg'), 'utf8');
      const manifest = await readFile(join(root, '.iconsync/manifest.json'), 'utf8');
      const result = sync(mode);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Incomplete or ambiguous Figma file tree');
      expect(await readFile(join(root, 'icons/nested.svg'), 'utf8')).toBe(nested);
      expect(await readFile(join(root, '.iconsync/manifest.json'), 'utf8')).toBe(manifest);
      expect(await readdir(join(root, '.iconsync/logs'))).toHaveLength(1);
    },
  );

  it('rejects an ambiguous scope instead of using the first node with that ID', async () => {
    const result = cli(
      [
        'sync',
        '--url',
        'https://www.figma.com/design/file-A/Example?node-id=0-1',
        '--output-dir',
        'icons',
      ],
      'duplicate-container',
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Incomplete or ambiguous Figma file tree');
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    { nodeId: '1-1', exitCode: 1 },
    { nodeId: '1-2', exitCode: 0 },
  ])(
    'requires complete children only inside the requested scope $nodeId',
    async ({ nodeId, exitCode }) => {
      const result = cli(
        [
          'sync',
          '--dry-run',
          '--url',
          `https://www.figma.com/design/file-A/Example?node-id=${nodeId}`,
          '--output-dir',
          'icons',
        ],
        'truncated-component',
      );
      expect(result.status).toBe(exitCode);
      expect(await readdir(root)).toEqual([]);
    },
  );

  it('continues a scoped export when Figma omits unrelated pages or frames', async () => {
    const result = cli(
      [
        'sync',
        '--dry-run',
        '--url',
        'https://www.figma.com/design/file-A/Example?node-id=1-2',
        '--output-dir',
        'icons',
      ],
      'truncated-unrelated-containers',
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('user.svg');
    expect(await readdir(root)).toEqual([]);
  });

  it('previews and writes an ID-based fallback for an overlong name', async () => {
    await mkdir(join(root, 'icons'));
    const preview = sync('long-name', ['--dry-run']);
    expect(preview.status).toBe(0);
    expect(preview.stdout).toContain('icon-1-1.svg');
    expect(await readdir(join(root, 'icons'))).toEqual([]);
    const result = sync('long-name');
    expect(result.status).toBe(0);
    expect(await readLog(result.stdout)).toMatchObject({
      creates: ['arrow.svg', 'icon-1-1.svg', 'user.svg'],
      errors: [],
    });
    expect(await readdir(join(root, 'icons'))).toEqual(['arrow.svg', 'icon-1-1.svg', 'user.svg']);
  });

  it('allows deletion when the container has an explicitly empty children array', async () => {
    expect(sync().status).toBe(0);
    const result = sync('empty-container');
    expect(result.status).toBe(0);
    expect(await readLog(result.stdout)).toMatchObject({
      deletes: ['arrow.svg', 'old.svg', 'star.svg', 'user.svg'],
      errors: [],
    });
    expect(await readdir(join(root, 'icons'))).toEqual([]);
  });

  it('reports a directory at the SVG path consistently in preview and apply', async () => {
    await mkdir(join(root, 'icons/star.svg'), { recursive: true });
    const preview = sync('initial', ['--dry-run']);
    expect(preview.status).toBe(1);
    expect(preview.stderr).toContain('star.svg');
    expect(preview.stdout).toContain('Новые: 3');
    expect(await readdir(join(root, 'icons'))).toEqual(['star.svg']);
    const normal = sync();
    expect(normal.status).toBe(1);
    expect(await readLog(normal.stdout)).toMatchObject({
      creates: ['arrow.svg', 'old.svg', 'user.svg'],
      conflicts: [{ path: 'star.svg' }],
      errors: [],
    });
  });

  it('preserves rate-limit status when resolving a library component set', () => {
    const result = cli(['fetch', '--library-key', 'throttled-set'], 'initial');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('HTTP 429');
  });

  it('applies naming options from config and writes into nested paths', async () => {
    await writeFile(
      join(root, 'iconsync.json'),
      JSON.stringify({
        source: { fileKey: 'file-A' },
        outputDir: 'icons',
        naming: {
          transliteration: 'ru-latin',
          preserveHierarchy: true,
          removeSegments: ['Icon', 'Assets'],
        },
      }),
    );
    const result = cli(['sync', '--config', 'iconsync.json'], 'localized');
    expect(result.status).toBe(0);
    expect(await readLog(result.stdout)).toMatchObject({
      creates: ['navigation/strelka-vlevo.svg'],
    });
    expect(await readFile(join(root, 'icons/navigation/strelka-vlevo.svg'), 'utf8')).toContain(
      '<svg',
    );
  });

  it('returns the right exit codes and leaves the directory intact on early failures', async () => {
    expect(cli(['sync', ...key], 'initial', '').status).toBe(2);
    await writeFile(join(root, 'bad.json'), '{broken');
    expect(cli(['sync', '--config', 'bad.json']).status).toBe(2);
    const runtime = sync('unavailable');
    expect(runtime.status).toBe(1);
    expect(runtime.stderr).toContain('HTTP 503');
    expect(await readdir(root)).toEqual(['bad.json']);
  });
});
