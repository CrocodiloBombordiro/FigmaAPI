import { mkdtemp, readdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/cli/create-program.js';

const tree = {
  name: 'Fixture',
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
let dir: string;
const originalExitCode = process.exitCode;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'iconsync-cli-'));
  vi.stubEnv('FIGMA_ACCESS_TOKEN', 'dummy-token');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  process.exitCode = 0;
});
afterEach(async () => {
  process.exitCode = originalExitCode;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});
const run = (args: readonly string[]) => createProgram().parseAsync(['node', 'iconsync', ...args]);

describe('CLI', () => {
  it('exposes fetch and sync', () => {
    const program = createProgram();
    expect(program.name()).toBe('iconsync');
    expect(program.commands.map((command) => command.name())).toEqual(['fetch', 'sync', 'tokens']);
  });
  it('fetch lists icons and leaves existing SVG and output directory unchanged', async () => {
    await writeFile(join(dir, 'star.svg'), '<svg>local</svg>');
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify(tree)));
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--file-key', 'file-A', '--output-dir', dir]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.figma.com/v1/files/file-A');
    expect(console.log).toHaveBeenCalledWith('1:1\tIcon/Star\tIcons\tstar.svg');
    expect(await readdir(dir)).toEqual(['star.svg']);
    expect(await readFile(join(dir, 'star.svg'), 'utf8')).toBe('<svg>local</svg>');
    expect(process.exitCode).toBe(0);
  });
  it('prints one TSV row when a name or page contains a line break, tab or backslash', async () => {
    const renamed = structuredClone(tree);
    const page = renamed.document.children[0];
    const icon = page?.children[0];
    if (!page || !icon) throw new Error('Missing page or icon in the fetch fixture');
    page.name = 'Page\r\nName';
    icon.name = 'Icon/First\nSecond\tThird\\Fourth';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(renamed)));
    await run(['fetch', '--file-key', 'file-A']);
    expect(console.log).toHaveBeenNthCalledWith(
      2,
      '1:1\tIcon/First\\nSecond\\tThird\\\\Fourth\tPage\\r\\nName\tfirst-second-thirdfourth.svg',
    );
    expect(process.exitCode).toBe(0);
  });
  it('supports fetch without outputDir and applies CLI filters', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Response(JSON.stringify(tree))),
    );
    await run([
      'fetch',
      '--file-key',
      'file-A',
      '--filter-name',
      'arrow',
      '--filter-page',
      'Icons',
    ]);
    expect(console.log).toHaveBeenCalledWith('Найдено иконок: 0; конфликтов: 0');
    expect(process.exitCode).toBe(0);
  });
  it('rejects missing sync credentials before requests or writes', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('FIGMA_ACCESS_TOKEN', '');
    await run(['sync', '--file-key', 'file-A', '--output-dir', dir]);
    expect(process.exitCode).toBe(2);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('FIGMA_ACCESS_TOKEN'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });
  it.each([
    ['--file-key', ''],
    ['--library-key', '  '],
    ['--url', ''],
    ['--url', 'https://www.figma.com/design/file-A/Example?node-id='],
    ['--url', 'https://www.figma.com/design/file-A/Example?node-id=1-2&node-id='],
    ['--url', 'https://other.example/design/file-A/Example'],
  ])('rejects %s %j before accessing Figma or writing to the workspace', async (option, value) => {
    const configPath = join(dir, 'iconsync.json');
    await writeFile(configPath, JSON.stringify({ source: { fileKey: 'file-A' } }));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await run(['sync', '--config', configPath, option, value, '--output-dir', dir]);
    expect(process.exitCode).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual(['iconsync.json']);
  });

  it.each([
    ['fetch', ''],
    ['sync', ''],
    ['sync', '   '],
  ])(
    'rejects an explicit blank config path for %s (%j) before requests or writes',
    async (command, path) => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      await run([command, '--file-key', 'file-A', '--config', path, '--output-dir', dir]);
      expect(process.exitCode).toBe(2);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Путь к конфигу'));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await readdir(dir)).toEqual([]);
    },
  );
  it('returns runtime failure for an HTTP error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Response('error', { status: 503 })),
    );
    await run(['fetch', '--file-key', 'file-A']);
    expect(process.exitCode).toBe(1);
  });
  it('берёт токен выбранного аккаунта из конфига', async () => {
    const configPath = join(dir, 'iconsync.json');
    await writeFile(
      configPath,
      JSON.stringify({
        tokens: { рабочий: 'work-token', личный: 'personal-token' },
        defaultToken: 'рабочий',
      }),
    );
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify(tree)));
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--config', configPath, '--file-key', 'file-A']);
    expect(process.exitCode).toBe(0);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.figma.com/v1/files/file-A',
      expect.objectContaining({ headers: { 'X-Figma-Token': 'work-token' } }),
    );
  });
  it('переключает аккаунт флагом --token', async () => {
    const configPath = join(dir, 'iconsync.json');
    await writeFile(
      configPath,
      JSON.stringify({
        tokens: { рабочий: 'work-token', личный: 'personal-token' },
        defaultToken: 'рабочий',
      }),
    );
    const fetchMock = vi.fn().mockImplementation(() => new Response(JSON.stringify(tree)));
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--config', configPath, '--file-key', 'file-A', '--token', 'личный']);
    expect(process.exitCode).toBe(0);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.figma.com/v1/files/file-A',
      expect.objectContaining({ headers: { 'X-Figma-Token': 'personal-token' } }),
    );
  });
  it('отклоняет неизвестный аккаунт до запросов к Figma', async () => {
    const configPath = join(dir, 'iconsync.json');
    await writeFile(
      configPath,
      JSON.stringify({ tokens: { рабочий: 'work-token', личный: 'personal-token' } }),
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--config', configPath, '--file-key', 'file-A', '--token', 'гость']);
    expect(process.exitCode).toBe(2);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('гость'));
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Доступны: рабочий, личный'),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('требует выбрать аккаунт, если токенов несколько', async () => {
    const configPath = join(dir, 'iconsync.json');
    await writeFile(
      configPath,
      JSON.stringify({ tokens: { рабочий: 'work-token', личный: 'personal-token' } }),
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--config', configPath, '--file-key', 'file-A']);
    expect(process.exitCode).toBe(2);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('несколько токенов'));
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('показывает аккаунты и маскирует токены командой tokens', async () => {
    const configPath = join(dir, 'iconsync.json');
    await writeFile(
      configPath,
      JSON.stringify({
        tokens: { рабочий: 'work-secret-token', личный: 'personal-secret-token' },
        defaultToken: 'рабочий',
      }),
    );
    await run(['tokens', '--config', configPath]);
    expect(process.exitCode).toBe(0);
    const output = vi
      .mocked(console.log)
      .mock.calls.map((call) => String(call[0]))
      .join('\n');
    expect(output).toContain('* рабочий');
    expect(output).toContain('личный');
    expect(output).toContain('По умолчанию: рабочий');
    expect(output).not.toContain('work-secret-token');
    expect(output).not.toContain('personal-secret-token');
  });
  it('returns a config failure before HTTP when credentials are missing', async () => {
    vi.stubEnv('FIGMA_ACCESS_TOKEN', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--file-key', 'file-A']);
    expect(process.exitCode).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('returns a config failure for an empty runtime filter', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await run(['fetch', '--file-key', 'file-A', '--filter-name', '']);
    expect(process.exitCode).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reports all collision participants and returns a conflict status', async () => {
    const collided = structuredClone(tree);
    collided.document.children[0]?.children.push({
      id: '1:2',
      name: 'Star',
      type: 'COMPONENT',
      children: [],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => new Response(JSON.stringify(collided))),
    );
    await run(['fetch', '--file-key', 'file-A']);
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith('Конфликт star.svg: 1:1, 1:2');
  });
});
