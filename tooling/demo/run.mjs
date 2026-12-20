import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'iconsync-demo-'));
const bin = fileURLToPath(new URL('../../bin/iconsync.js', import.meta.url));
const fixture = fileURLToPath(new URL('./figma-http.mjs', import.meta.url));
const recording = process.argv[2];
const frames = [];
let elapsed = 0;

function print(chunk) {
  process.stdout.write(chunk);
  frames.push([elapsed, 'o', chunk.replaceAll('\n', '\r\n')]);
}

function run(args, mode = 'initial', expectedExit = 0) {
  elapsed += 1.5;
  print(`\n$ iconsync ${args.join(' ')}   # fixture: ${mode}\n`);
  const result = spawnSync(process.execPath, ['--import', fixture, bin, ...args], {
    cwd: root,
    env: { ...process.env, FIGMA_ACCESS_TOKEN: 'demo-placeholder', ICONSYNC_FIXTURE_MODE: mode },
    encoding: 'utf8',
    timeout: 10000,
  });
  if (result.error) throw result.error;
  elapsed += 0.5;
  print(result.stdout + result.stderr);
  print(`exit=${result.status}\n`);
  assert.equal(result.status, expectedExit);
}

try {
  const flags = ['--file-key', 'file-A', '--output-dir', 'icons'];
  print('IconSync · запись терминального демо · тестовые ответы Figma\n');
  run(['fetch', ...flags]);
  run(['sync', ...flags, '--dry-run']);
  run(['sync', ...flags]);
  const manifestPath = join(root, '.iconsync/manifest.json');
  const before = statSync(manifestPath, { bigint: true });
  run(['sync', ...flags]);
  assert.equal(statSync(manifestPath, { bigint: true }).mtimeNs, before.mtimeNs);
  print('Manifest при повторе не перезаписан.\n');
  const userPath = join(root, 'icons/user.svg');
  const oldUser = readFileSync(userPath, 'utf8');
  run(['sync', ...flags], 'partial', 1);
  assert.equal(readFileSync(userPath, 'utf8'), oldUser);
  assert.ok(statSync(join(root, 'icons/old.svg')).isFile());
  print('Старая версия user.svg и устаревший old.svg сохранены.\n');
  run(['sync', ...flags], 'updated');
  assert.throws(() => statSync(join(root, 'icons/old.svg')), { code: 'ENOENT' });
  if (recording) {
    const header = {
      version: 2,
      width: 100,
      height: 25,
      timestamp: Math.floor(Date.now() / 1000),
      title: 'IconSync demo',
    };
    writeFileSync(
      recording,
      [header, ...frames].map((line) => JSON.stringify(line)).join('\n') + '\n',
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
