import { describe, expect, it } from 'vitest';
import { createSyncPlan } from '../../../src/core/sync/index.js';
import { icon, success, managed, snapshot, planInput, hash } from '../../fixtures/sync.js';

const local = snapshot([
  managed('1:2', 'changed.svg', '<svg>old</svg>'),
  managed('1:3', 'same.svg'),
  managed('1:4', 'deleted.svg'),
]);

describe('createSyncPlan', () => {
  it('classifies new, changed, unchanged and removed files', () => {
    const plan = createSyncPlan(
      planInput({
        workspace: local,
        remoteIcons: [icon('1:1', 'new.svg'), icon('1:2', 'changed.svg'), icon('1:3', 'same.svg')],
        exportResult: {
          sourceFileKey: 'file-A',
          results: [success('1:1'), success('1:2'), success('1:3')],
        },
      }),
    );
    expect(plan.creates.map((entry) => entry.path)).toEqual(['new.svg']);
    expect(plan.updates.map((entry) => entry.path)).toEqual(['changed.svg']);
    expect(plan.skips.map((entry) => entry.path)).toEqual(['same.svg']);
    expect(plan.deletes.map((entry) => entry.path)).toEqual(['deleted.svg']);
    expect(plan.errors).toEqual([]);
  });

  it.each([{ nodeId: '1:1' }, { filters: { name: 'star' } }, { filters: { page: 'Icons' } }])(
    'never deletes outside a scoped run: %j',
    (scope) => {
      const plan = createSyncPlan(
        planInput({ workspace: local, scope: { sourceFileKey: 'file-A', ...scope } }),
      );
      expect(plan.deletes).toEqual([]);
      expect(plan.creates).toHaveLength(1);
    },
  );

  it.each(['error', 'missing', 'duplicate'] as const)(
    'keeps old versions and suppresses all deletes for %s export results',
    (mode) => {
      const old = snapshot([managed(), managed('1:2', 'user.svg')]);
      const results =
        mode === 'error'
          ? [
              {
                status: 'error' as const,
                nodeId: '1:1',
                kind: 'network' as const,
                message: 'download failed',
              },
            ]
          : mode === 'missing'
            ? []
            : [success(), success()];
      const plan = createSyncPlan(
        planInput({ workspace: old, exportResult: { sourceFileKey: 'file-A', results } }),
      );
      expect(plan.creates).toEqual([]);
      expect(plan.updates).toEqual([]);
      expect(plan.deletes).toEqual([]);
      expect(plan.errors).toHaveLength(1);
      expect(plan.exportComplete).toBe(false);
    },
  );

  it('continues successful icons during partial export', () => {
    const plan = createSyncPlan(
      planInput({
        remoteIcons: [icon(), icon('1:2', 'user.svg')],
        exportResult: {
          sourceFileKey: 'file-A',
          results: [
            success(),
            { status: 'error', nodeId: '1:2', kind: 'network', message: 'failed' },
          ],
        },
        workspace: local,
      }),
    );
    expect(plan.creates.map((entry) => entry.path)).toEqual(['star.svg']);
    expect(plan.errors.map((entry) => entry.nodeId)).toEqual(['1:2']);
    expect(plan.deletes).toEqual([]);
  });

  it('excludes naming collisions while preserving unrelated writes', () => {
    const plan = createSyncPlan(
      planInput({
        remoteIcons: [icon(), icon('1:2', 'user.svg')],
        collisions: [{ fileName: 'star.svg', conflictingNodes: ['1:1', '9:9'] }],
        exportResult: { sourceFileKey: 'file-A', results: [success(), success('1:2')] },
        workspace: local,
      }),
    );
    expect([...plan.creates, ...plan.updates].map((entry) => entry.path)).toEqual(['user.svg']);
    expect(plan.deletes).toEqual([]);
    expect(plan.conflicts[0]?.nodeIds).toEqual(['1:1', '9:9']);
  });

  it('detects duplicate paths even without naming metadata', () => {
    const plan = createSyncPlan(
      planInput({
        remoteIcons: [icon(), icon('1:2')],
        exportResult: { sourceFileKey: 'file-A', results: [success(), success('1:2')] },
      }),
    );
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toHaveLength(1);
  });

  it.each([{ directories: ['Navigation'] }, { directories: [] }])(
    'reports incompatible parent directory casing with disk directories %j',
    ({ directories }) => {
      const remoteIcons = directories.length
        ? [icon('1:1', 'navigation/actions/star.svg')]
        : [icon('1:1', 'Navigation/actions/star.svg'), icon('1:2', 'navigation/user.svg')];
      const plan = createSyncPlan(
        planInput({
          workspace: { ...local, directories },
          remoteIcons,
          exportResult: {
            sourceFileKey: 'file-A',
            results: remoteIcons.map(({ nodeId }) => success(nodeId)),
          },
        }),
      );
      expect(plan.creates).toEqual([]);
      expect(plan.deletes).toEqual([]);
      expect(plan.conflicts).toHaveLength(remoteIcons.length);
      expect(plan.conflicts.every(({ reason }) => reason.includes('letter case'))).toBe(true);
    },
  );

  it.each(['unmanaged', 'foreign'] as const)('preserves a %s target', (kind) => {
    const state = snapshot(
      kind === 'foreign' ? [managed('1:1', 'star.svg', '<svg>foreign</svg>', 'file-B')] : [],
    );
    const plan = createSyncPlan(
      planInput({
        workspace: { ...state, files: [{ path: 'star.svg', hash: hash('<svg>local</svg>') }] },
      }),
    );
    expect(plan.creates).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.conflicts).toHaveLength(1);
  });

  it('never deletes entries owned by another source with identical node IDs', () => {
    const plan = createSyncPlan(
      planInput({ workspace: snapshot([managed('1:1', 'foreign.svg', undefined, 'file-B')]) }),
    );
    expect(plan.deletes).toEqual([]);
    expect(plan.creates).toHaveLength(1);
  });

  it('uses actual disk hashes and restores a missing managed file', () => {
    const old = snapshot([managed()]);
    const changed = createSyncPlan(
      planInput({ workspace: { ...old, files: [{ path: 'star.svg', hash: hash('edited') }] } }),
    );
    expect(changed.updates).toHaveLength(1);
    const missing = createSyncPlan(planInput({ workspace: { ...old, files: [] } }));
    expect(missing.updates).toHaveLength(1);
  });

  it('removes an old path after a full rename and keeps it for a scoped rename', () => {
    const input = planInput({
      workspace: snapshot([managed()]),
      remoteIcons: [icon('1:1', 'new.svg')],
    });
    const full = createSyncPlan(input);
    expect(full.updates[0]?.path).toBe('new.svg');
    expect(full.deletes.map((entry) => entry.path)).toEqual(['star.svg']);
    expect(
      createSyncPlan({ ...input, scope: { sourceFileKey: 'file-A', nodeId: '1:1' } }).deletes,
    ).toEqual([]);
  });

  it('does not delete an active path when a node is recreated with a new ID', () => {
    const plan = createSyncPlan(
      planInput({
        workspace: snapshot([managed()]),
        remoteIcons: [icon('2:1')],
        exportResult: { sourceFileKey: 'file-A', results: [success('2:1', '<svg>new</svg>')] },
      }),
    );
    expect(plan.updates).toHaveLength(1);
    expect(plan.deletes).toEqual([]);
  });

  it.each(['../outside.svg', '/outside.svg', 'C:/outside.svg', 'nested/../outside.svg', 'CON.svg'])(
    'rejects unsafe paths: %s',
    (path) => {
      const plan = createSyncPlan(
        planInput({ workspace: local, remoteIcons: [icon('1:1', path)] }),
      );
      expect(plan.errors.length).toBeGreaterThan(0);
      expect(plan.creates).toEqual([]);
      expect(plan.deletes).toEqual([]);
    },
  );

  it('rejects an export belonging to another source', () => {
    expect(() =>
      createSyncPlan(
        planInput({ exportResult: { sourceFileKey: 'file-B', results: [success()] } }),
      ),
    ).toThrow('source');
  });

  it('is deterministic and does not mutate inputs', () => {
    const input = planInput({
      remoteIcons: [icon('1:2', 'user.svg'), icon()],
      exportResult: { sourceFileKey: 'file-A', results: [success('1:2'), success()] },
      workspace: local,
    });
    const before = structuredClone(input);
    const direct = createSyncPlan(input);
    expect(
      createSyncPlan({
        ...input,
        remoteIcons: [...input.remoteIcons].reverse(),
        workspace: {
          ...local,
          manifest: { ...local.manifest, icons: [...local.manifest.icons].reverse() },
        },
      }),
    ).toEqual(direct);
    expect(input).toEqual(before);
  });
});

it('does not mistake an incomplete candidate list for a successful empty export', () => {
  const plan = createSyncPlan(
    planInput({
      remoteIcons: [],
      workspace: snapshot([managed()]),
      exportResult: {
        sourceFileKey: 'file-A',
        results: [{ status: 'error', nodeId: '1:1', kind: 'network', message: 'failed' }],
      },
    }),
  );
  expect(plan.errors).toHaveLength(1);
  expect(plan.exportComplete).toBe(false);
  expect(plan.deletes).toEqual([]);
});

it('preserves the original path when its owner remains remote but export fails', () => {
  const plan = createSyncPlan(
    planInput({
      workspace: snapshot([managed('1:1', 'star.svg')]),
      remoteIcons: [icon('1:1', 'renamed-star.svg'), icon('1:2', 'star.svg')],
      exportResult: {
        sourceFileKey: 'file-A',
        results: [
          { status: 'error', nodeId: '1:1', kind: 'network', message: 'download failed' },
          success('1:2'),
        ],
      },
    }),
  );
  expect(plan.updates).toEqual([]);
  expect(plan.deletes).toEqual([]);
  expect(plan.conflicts[0]?.path).toBe('star.svg');
  expect(plan.errors[0]?.nodeId).toBe('1:1');
});
