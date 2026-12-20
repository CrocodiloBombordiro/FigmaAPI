import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  writeFile,
  rm,
  symlink,
  access,
  stat,
  utimes,
  rename,
  realpath,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { FsWorkspaceAdapter } from '../../../../src/adapters/workspace/index.js';
import { WorkspaceError } from '../../../../src/ports/workspace-gateway.js';
import { createSyncPlan, type SyncPlanInput } from '../../../../src/core/sync/index.js';
import { icon, success, planInput, hash, managed } from '../../../fixtures/sync.js';

const fault = vi.hoisted(() => ({ mode: '', svgContent: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      if (fault.mode && basename(path).startsWith('.iconsync-')) {
        const manifest = basename(dirname(path)) === '.iconsync';
        return {
          writeFile: async (content: string) => {
            if (
              (fault.mode === 'manifest' && manifest) ||
              (fault.mode === 'svg' && !manifest && content === fault.svgContent)
            ) {
              if (!manifest) fault.mode = '';
              await handle.writeFile(content.slice(0, 7));
              throw Object.assign(new Error('simulated partial write'), { code: 'EFBIG' });
            }
            await handle.writeFile(content);
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      }
      return handle;
    },
  };
});

let root: string;
let output: string;
let ws: FsWorkspaceAdapter;
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
beforeEach(async () => {
  fault.mode = '';
  root = await mkdtemp(join(tmpdir(), 'iconsync-safe-'));
  output = join(root, 'icons');
  ws = new FsWorkspaceAdapter({ projectRoot: root, outputDir: 'icons' });
});
afterEach(async () => {
  fault.mode = '';
  await rm(root, { recursive: true, force: true });
});
async function apply(overrides: Partial<SyncPlanInput> = {}) {
  const plan = createSyncPlan(planInput({ workspace: await ws.readSnapshot(), ...overrides }));
  return { plan, result: await ws.apply(plan) };
}

describe('FsWorkspaceAdapter', () => {
  it('reads a missing workspace without creating any files', async () => {
    expect(await ws.readSnapshot()).toEqual({
      manifest: { version: 1, outputDir: 'icons', icons: [] },
      files: [],
    });
    expect(await readdir(root)).toEqual([]);
  });

  it('writes nested SVG paths and a versioned source-aware manifest', async () => {
    const { result } = await apply({ remoteIcons: [icon('1:1', 'nested/star.svg')] });
    expect(result.errors).toEqual([]);
    expect(await readFile(join(output, 'nested/star.svg'), 'utf8')).toBe('<svg>star</svg>');
    const state = await ws.readSnapshot();
    expect(state.manifest.icons).toEqual([managed('1:1', 'nested/star.svg')]);
    expect(await exists(join(root, '.iconsync/manifest.json'))).toBe(true);
    expect(await exists(join(output, 'manifest.json'))).toBe(false);
  });

  it('writes an SVG with a 224-byte filename using a short temporary name', async () => {
    const path = `${'a'.repeat(220)}.svg`;
    const { plan, result } = await apply({ remoteIcons: [icon('1:1', path)] });
    expect(plan.conflicts).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(await readdir(output)).toEqual([path]);
    expect(await readFile(join(output, path), 'utf8')).toBe('<svg>star</svg>');
  });

  it('rejects a parent directory whose casing changed after planning', async () => {
    const plan = createSyncPlan(
      planInput({
        workspace: await ws.readSnapshot(),
        remoteIcons: [icon('1:1', 'navigation/star.svg')],
      }),
    );
    await mkdir(join(output, 'Navigation'), { recursive: true });
    await expect(ws.apply(plan)).rejects.toThrow('directory that differs only in letter case');
    expect(await readdir(output)).toEqual(['Navigation']);
    expect(await readdir(join(output, 'Navigation'))).toEqual([]);
  });

  it.each([
    '{broken',
    'null',
    '{"version":2,"outputDir":"icons","icons":[]}',
    '{"version":1,"outputDir":"icons","icons":{}}',
  ])('rejects malformed manifests without changing them: %s', async (raw) => {
    await mkdir(join(root, '.iconsync'));
    const path = join(root, '.iconsync/manifest.json');
    await writeFile(path, raw);
    await expect(ws.readSnapshot()).rejects.toThrow(WorkspaceError);
    expect(await readFile(path, 'utf8')).toBe(raw);
  });

  it('fails explicitly on manifest read errors', async () => {
    await mkdir(join(root, '.iconsync/manifest.json'), { recursive: true });
    await expect(ws.readSnapshot()).rejects.toThrow('Cannot read manifest');
  });

  it('refuses an occupied workspace lock without replacing it', async () => {
    await mkdir(join(root, '.iconsync'));
    const path = join(root, '.iconsync/manifest.json.lock');
    await writeFile(path, 'other process');
    await expect(apply()).rejects.toThrow('locked');
    expect(await readFile(path, 'utf8')).toBe('other process');
    expect(await exists(output)).toBe(false);
  });

  it('rejects manifest traversal, duplicate ownership and a different output directory', async () => {
    await mkdir(join(root, '.iconsync'));
    const path = join(root, '.iconsync/manifest.json');
    for (const data of [
      { version: 1, outputDir: 'icons', icons: [managed('1:1', '../outside.svg')] },
      { version: 1, outputDir: 'icons', icons: [managed(), managed('1:2')] },
      { version: 1, outputDir: 'elsewhere', icons: [] },
    ]) {
      await writeFile(path, JSON.stringify(data));
      await expect(ws.readSnapshot()).rejects.toThrow(WorkspaceError);
    }
  });

  it.each(['../outside.svg', '/outside.svg', 'C:/outside.svg', 'nested/../../outside.svg'])(
    'rejects forged write and delete paths: %s',
    async (path) => {
      const outside = join(root, 'outside.svg');
      await writeFile(outside, 'keep');
      const plan = createSyncPlan(planInput());
      const write = plan.creates[0];
      expect(write).toBeDefined();
      if (!write) throw new Error('missing test write');
      await expect(ws.apply({ ...plan, creates: [{ ...write, path }] })).rejects.toThrow(
        WorkspaceError,
      );
      await expect(
        ws.apply({
          ...plan,
          creates: [],
          deletes: [{ ...managed('1:1', path), expectedHash: hash('keep') }],
        }),
      ).rejects.toThrow(WorkspaceError);
      expect(await readFile(outside, 'utf8')).toBe('keep');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'rejects output symlinks, including directory and root symlinks',
    async () => {
      await mkdir(output);
      const external = join(root, 'external');
      await mkdir(external);
      await writeFile(join(external, 'star.svg'), 'keep');
      await symlink(external, join(output, 'linked'));
      await expect(ws.readSnapshot()).rejects.toThrow('Symbolic');
      await rm(join(output, 'linked'));
      await symlink(join(external, 'star.svg'), join(output, 'star.svg'));
      await expect(ws.readSnapshot()).rejects.toThrow('Symbolic');
      await rm(output, { recursive: true });
      await symlink(external, output);
      await expect(ws.readSnapshot()).rejects.toThrow('Symbolic');
      expect(await readFile(join(external, 'star.svg'), 'utf8')).toBe('keep');
    },
  );

  it.skipIf(process.platform === 'win32')('rejects a symlinked metadata directory', async () => {
    const external = join(root, 'external');
    await mkdir(external);
    await symlink(external, join(root, '.iconsync'));
    await expect(ws.readSnapshot()).rejects.toThrow('Symbolic');
    expect(await readdir(external)).toEqual([]);
  });

  it('keeps unmanaged files and refuses a forged overwrite or delete', async () => {
    await mkdir(output);
    await writeFile(join(output, 'star.svg'), '<svg>custom</svg>');
    const { plan, result } = await apply();
    expect(plan.conflicts).toHaveLength(1);
    expect(result.errors).toEqual([]);
    const forged = createSyncPlan(planInput());
    await expect(ws.apply(forged)).rejects.toThrow('unmanaged');
    await expect(
      ws.apply({
        ...forged,
        creates: [],
        deletes: [{ ...managed(), expectedHash: hash('<svg>custom</svg>') }],
      }),
    ).rejects.toThrow('not owned');
    expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>custom</svg>');
  });

  it('preserves different sources with the same node IDs and deletes only the current source', async () => {
    await apply();
    await apply({
      scope: { sourceFileKey: 'file-B' },
      remoteIcons: [icon('1:1', 'moon.svg')],
      exportResult: { sourceFileKey: 'file-B', results: [success()] },
    });
    expect((await ws.readSnapshot()).manifest.icons).toHaveLength(2);
    const { result } = await apply({
      remoteIcons: [],
      exportResult: { sourceFileKey: 'file-A', results: [] },
    });
    expect(result.deleted.map((entry) => entry.path)).toEqual(['star.svg']);
    expect(await exists(join(output, 'moon.svg'))).toBe(true);
    expect((await ws.readSnapshot()).manifest.icons[0]?.sourceFileKey).toBe('file-B');
  });

  it('retains a renamed path during scoped sync and cleans it on the next full sync', async () => {
    await apply();
    await apply({
      scope: { sourceFileKey: 'file-A', nodeId: '1:1' },
      remoteIcons: [icon('1:1', 'new.svg')],
    });
    expect((await ws.readSnapshot()).manifest.icons.map((entry) => entry.path).sort()).toEqual([
      'new.svg',
      'star.svg',
    ]);
    await apply({ remoteIcons: [icon('1:1', 'new.svg')] });
    expect(await exists(join(output, 'star.svg'))).toBe(false);
    expect((await ws.readSnapshot()).manifest.icons.map((entry) => entry.path)).toEqual([
      'new.svg',
    ]);
  });

  it('does not rewrite unchanged SVG or manifest', async () => {
    await apply();
    const svgPath = join(output, 'star.svg');
    const manifestPath = join(root, '.iconsync/manifest.json');
    const oldDate = new Date('2001-01-01');
    await utimes(svgPath, oldDate, oldDate);
    await utimes(manifestPath, oldDate, oldDate);
    const { result } = await apply();
    expect(result.written).toEqual([]);
    expect((await stat(svgPath)).mtimeMs).toBe(oldDate.getTime());
    expect((await stat(manifestPath)).mtimeMs).toBe(oldDate.getTime());
  });

  it('detects changes between snapshot and apply before writing', async () => {
    await apply();
    const input = planInput({
      workspace: await ws.readSnapshot(),
      exportResult: { sourceFileKey: 'file-A', results: [success('1:1', '<svg>new</svg>')] },
    });
    const plan = createSyncPlan(input);
    await writeFile(join(output, 'star.svg'), '<svg>manual edit</svg>');
    await expect(ws.apply(plan)).rejects.toThrow('changed after planning');
    expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>manual edit</svg>');
  });

  it('preserves the old SVG after a partial write, continues other writes and suppresses deletes', async () => {
    await apply({
      remoteIcons: [icon(), icon('1:9', 'obsolete.svg')],
      exportResult: { sourceFileKey: 'file-A', results: [success(), success('1:9')] },
    });
    fault.mode = 'svg';
    fault.svgContent = '<svg>new</svg>';
    const { result } = await apply({
      remoteIcons: [icon(), icon('1:2', 'user.svg')],
      exportResult: {
        sourceFileKey: 'file-A',
        results: [success('1:1', '<svg>new</svg>'), success('1:2')],
      },
    });
    expect(result.errors).toHaveLength(1);
    expect(result.deleted).toEqual([]);
    expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>star</svg>');
    expect(await exists(join(output, 'user.svg'))).toBe(true);
    expect(await exists(join(output, 'obsolete.svg'))).toBe(true);
    expect((await readdir(output)).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('preserves the last valid manifest after a partial manifest write', async () => {
    await apply();
    const path = join(root, '.iconsync/manifest.json');
    const before = await readFile(path, 'utf8');
    fault.mode = 'manifest';
    const { result } = await apply({
      exportResult: { sourceFileKey: 'file-A', results: [success('1:1', '<svg>new</svg>')] },
    });
    expect(result.written.map((entry) => entry.path)).toEqual(['star.svg']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.path).toBe('.iconsync/manifest.json');
    expect(result.errors[0]?.message).toContain('EFBIG');
    expect(await readFile(path, 'utf8')).toBe(before);
    expect((await readdir(join(root, '.iconsync'))).some((name) => name.endsWith('.tmp'))).toBe(
      false,
    );
  });

  it('refuses forged deletes in scoped or partial plans', async () => {
    await apply();
    const state = await ws.readSnapshot();
    const plan = createSyncPlan(
      planInput({
        workspace: state,
        remoteIcons: [],
        exportResult: { sourceFileKey: 'file-A', results: [] },
      }),
    );
    await expect(
      ws.apply({ ...plan, scope: { sourceFileKey: 'file-A', nodeId: '1:1' } }),
    ).rejects.toThrow('forbidden');
    await expect(ws.apply({ ...plan, exportComplete: false })).rejects.toThrow('forbidden');
    expect(await exists(join(output, 'star.svg'))).toBe(true);
  });
});

it.skipIf(process.platform === 'win32')(
  'rejects a symlink in the configured output path below projectRoot',
  async () => {
    const external = join(root, 'external');
    await mkdir(external);
    await mkdir(join(external, 'icons'));
    await symlink(external, join(root, 'linked'));
    const linked = new FsWorkspaceAdapter({ projectRoot: root, outputDir: 'linked/icons' });
    await expect(linked.readSnapshot()).rejects.toThrow('Symbolic');
    expect(await readdir(join(external, 'icons'))).toEqual([]);
  },
);

it.skipIf(process.platform === 'win32')(
  'rejects symlink ancestors of an external output and permits a regular sibling output',
  async () => {
    const physicalRoot = await realpath(root);
    const project = join(physicalRoot, 'project');
    const destination = join(physicalRoot, 'destination');
    const link = join(physicalRoot, 'link');
    await mkdir(project);
    await mkdir(destination);
    await symlink(destination, link);

    const linked = new FsWorkspaceAdapter({ projectRoot: project, outputDir: '../link/icons' });
    await expect(linked.readSnapshot()).rejects.toThrow('Symbolic');
    await expect(linked.apply(createSyncPlan(planInput()))).rejects.toThrow('Symbolic');
    expect(await readdir(destination)).toEqual([]);

    const regular = new FsWorkspaceAdapter({
      projectRoot: project,
      outputDir: '../destination/icons',
    });
    const plan = createSyncPlan(planInput({ workspace: await regular.readSnapshot() }));
    expect((await regular.apply(plan)).errors).toEqual([]);
    expect(await readFile(join(destination, 'icons/star.svg'), 'utf8')).toBe('<svg>star</svg>');
  },
);

it.skipIf(process.platform !== 'linux')(
  'rejects filenames ambiguous on case-insensitive filesystems',
  async () => {
    await mkdir(output);
    await writeFile(join(output, 'star.svg'), '<svg/>');
    await writeFile(join(output, 'Star.svg'), '<svg/>');
    await expect(ws.readSnapshot()).rejects.toThrow('letter case');
  },
);

it('rolls back untracked SVGs when manifest persistence fails and allows retry', async () => {
  await apply();
  await writeFile(join(output, 'custom.svg'), '<svg>custom</svg>');
  const options = {
    remoteIcons: [icon(), icon('1:2', 'new.svg')],
    exportResult: { sourceFileKey: 'file-A', results: [success(), success('1:2')] },
  };
  fault.mode = 'manifest';
  const failed = await apply(options);
  expect(failed.result.errors).toHaveLength(1);
  expect(failed.result.written).toEqual([]);
  expect(await exists(join(output, 'new.svg'))).toBe(false);
  expect(await readFile(join(output, 'custom.svg'), 'utf8')).toBe('<svg>custom</svg>');
  fault.mode = '';
  const { plan, result } = await apply(options);
  expect(plan.conflicts).toEqual([]);
  expect(result.written.map((entry) => entry.path)).toEqual(['new.svg']);
});

it('protects a managed path owned by a node outside a restricted sync', async () => {
  await apply();
  const input = planInput({
    workspace: await ws.readSnapshot(),
    remoteIcons: [icon('1:2')],
    exportResult: { sourceFileKey: 'file-A', results: [success('1:2', '<svg>other</svg>')] },
  });
  const scope = { sourceFileKey: 'file-A', nodeId: '1:2' };
  const plan = createSyncPlan({ ...input, scope });
  expect(plan.updates).toEqual([]);
  expect(plan.conflicts[0]?.nodeIds).toEqual(['1:1', '1:2']);
  await expect(ws.apply({ ...createSyncPlan(input), scope })).rejects.toThrow(
    'different managed path or node',
  );
  expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>star</svg>');
});

it.skipIf(process.platform !== 'linux')(
  'reports a case-only rename and preserves manifest ownership',
  async () => {
    await apply();
    const input = planInput({
      workspace: await ws.readSnapshot(),
      remoteIcons: [],
      exportResult: { sourceFileKey: 'file-A', results: [] },
    });
    const oldPlan = createSyncPlan(input);
    await rename(join(output, 'star.svg'), join(output, 'Star.svg'));
    const plan = createSyncPlan({ ...input, workspace: await ws.readSnapshot() });
    expect(plan.deletes).toEqual([]);
    expect(plan.conflicts[0]?.reason).toContain('letter case');
    await expect(ws.apply(oldPlan)).rejects.toThrow('Delete target changed');
    expect(await readdir(output)).toEqual(['Star.svg']);
    expect((await ws.readSnapshot()).manifest.icons).toEqual([managed()]);
  },
);

it('releases an old path after its owner has a verified replacement', async () => {
  await apply();
  const options = {
    remoteIcons: [icon('1:1', 'moon.svg'), icon('1:2', 'star.svg')],
    exportResult: {
      sourceFileKey: 'file-A',
      results: [success('1:1', '<svg>moon</svg>'), success('1:2', '<svg>new star</svg>')],
    },
  };
  const first = await apply(options);
  expect(first.plan.conflicts[0]?.path).toBe('star.svg');
  expect(first.result.written.map((entry) => entry.path)).toEqual(['moon.svg']);
  expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>star</svg>');
  const second = await apply(options);
  expect(second.plan.conflicts).toEqual([]);
  expect(second.result.written.map((entry) => entry.path)).toEqual(['star.svg']);
  expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>new star</svg>');
  expect((await ws.readSnapshot()).manifest.icons).toEqual([
    managed('1:1', 'moon.svg', '<svg>moon</svg>'),
    managed('1:2', 'star.svg', '<svg>new star</svg>'),
  ]);
});

describe('renaming owned paths', () => {
  const current = {
    remoteIcons: [icon('1:1', 'star.svg'), icon('1:2', 'moon.svg')],
    exportResult: {
      sourceFileKey: 'file-A',
      results: [success('1:1', '<svg>one</svg>'), success('1:2', '<svg>two</svg>')],
    },
  };
  const swapped = { ...current, remoteIcons: [icon('1:1', 'moon.svg'), icon('1:2', 'star.svg')] };

  it('applies a two-node swap and leaves the next sync unchanged', async () => {
    await apply(current);
    const { plan, result } = await apply(swapped);
    expect(plan.conflicts).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>two</svg>');
    expect(await readFile(join(output, 'moon.svg'), 'utf8')).toBe('<svg>one</svg>');
    const next = await apply(swapped);
    expect(next.result.written).toEqual([]);
    expect(next.plan.skips).toHaveLength(2);
  });

  it.each(['svg', 'manifest'])(
    'preserves both originals on a failed cycle %s write',
    async (mode) => {
      await apply(current);
      const before = (await ws.readSnapshot()).manifest;
      fault.mode = mode;
      fault.svgContent = '<svg>two</svg>';
      const { result } = await apply(swapped);
      expect(result.errors).toHaveLength(1);
      expect(result.written).toEqual([]);
      expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>one</svg>');
      expect(await readFile(join(output, 'moon.svg'), 'utf8')).toBe('<svg>two</svg>');
      expect((await ws.readSnapshot()).manifest).toEqual(before);
    },
  );

  it('restores a missing file during a swap of owned paths', async () => {
    await apply(current);
    await rm(join(output, 'moon.svg'));
    const { plan, result } = await apply(swapped);
    expect(plan.conflicts).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>two</svg>');
    expect(await readFile(join(output, 'moon.svg'), 'utf8')).toBe('<svg>one</svg>');
    expect((await apply(swapped)).result.written).toEqual([]);
  });

  it.each(['svg', 'manifest'])(
    'restores a missing path to absence after a cycle %s error',
    async (mode) => {
      await apply(current);
      await rm(join(output, 'moon.svg'));
      const before = (await ws.readSnapshot()).manifest;
      fault.mode = mode;
      fault.svgContent = '<svg>two</svg>';
      const { result } = await apply(swapped);
      expect(result.errors).toHaveLength(1);
      expect(result.written).toEqual([]);
      expect(await readdir(output)).toEqual(['star.svg']);
      expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>one</svg>');
      expect((await ws.readSnapshot()).manifest).toEqual(before);
    },
  );

  it('preserves both originals when one export in the cycle fails', async () => {
    await apply(current);
    const { result } = await apply({
      ...swapped,
      exportResult: {
        sourceFileKey: 'file-A',
        results: [
          success('1:1'),
          { status: 'error', nodeId: '1:2', kind: 'network', message: 'export failed' },
        ],
      },
    });
    expect(result.written).toEqual([]);
    expect(await readFile(join(output, 'star.svg'), 'utf8')).toBe('<svg>one</svg>');
    expect(await readFile(join(output, 'moon.svg'), 'utf8')).toBe('<svg>two</svg>');
  });
});
