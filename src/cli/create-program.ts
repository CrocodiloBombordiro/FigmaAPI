import { styleText } from 'node:util';
import { Command } from 'commander';
import {
  maskToken,
  readConfigFile,
  resolveConfig,
  resolveToken,
  type CliOptions,
  ConfigFileError,
  EnvError,
  SourceError,
  TokenError,
} from '../config/index.js';
import { FigmaApiTreeGateway, FigmaSvgExportAdapter } from '../adapters/figma/index.js';
import { FigmaGatewayError } from '../ports/figma-gateway.js';
import { WorkspaceError } from '../ports/workspace-gateway.js';
import { FsWorkspaceAdapter } from '../adapters/workspace/index.js';
import { writeSyncReport } from '../adapters/reporting/index.js';
import { runDryRun, runFetch, runSync, type SyncReportDto } from '../application/index.js';

function escapeTsvCell(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('\t', '\\t')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n');
}

async function handleFetch(options: CliOptions & { config?: string }) {
  try {
    const fileConfig = options.config !== undefined ? await readConfigFile(options.config) : {};
    const config = resolveConfig(options, fileConfig);
    const { token } = resolveToken({
      ...(fileConfig.tokens !== undefined ? { tokens: fileConfig.tokens } : {}),
      ...(fileConfig.defaultToken !== undefined ? { defaultToken: fileConfig.defaultToken } : {}),
      ...(options.token !== undefined ? { cliToken: options.token } : {}),
    });
    const result = await runFetch(config, token, { treeGateway: new FigmaApiTreeGateway() });
    console.log('nodeId\tname\tpage\tpath');
    for (const icon of result.icons)
      console.log(
        [icon.nodeId, icon.name, icon.pageName, icon.relativePath].map(escapeTsvCell).join('\t'),
      );
    for (const conflict of result.collisions)
      console.error(
        `Конфликт ${conflict.relativePath ?? conflict.fileName}: ${conflict.conflictingNodes.join(', ')}`,
      );
    console.log(
      `Найдено иконок: ${String(result.icons.length)}; конфликтов: ${String(result.collisions.length)}`,
    );
    process.exitCode = result.collisions.length > 0 ? 1 : 0;
  } catch (error: unknown) {
    const invalidConfig =
      error instanceof EnvError ||
      error instanceof TokenError ||
      error instanceof ConfigFileError ||
      error instanceof SourceError;
    const known = invalidConfig || error instanceof FigmaGatewayError;
    console.error(
      `Ошибка: ${known && error instanceof Error ? error.message : 'Не удалось выполнить fetch'}`,
    );
    process.exitCode = invalidConfig ? 2 : 1;
  }
}

type SyncOptions = CliOptions & { config?: string; dryRun?: boolean; color?: boolean };

async function handleSync(options: SyncOptions) {
  try {
    const fileConfig = options.config !== undefined ? await readConfigFile(options.config) : {};
    const config = resolveConfig(options, fileConfig);
    const { token } = resolveToken({
      ...(fileConfig.tokens !== undefined ? { tokens: fileConfig.tokens } : {}),
      ...(fileConfig.defaultToken !== undefined ? { defaultToken: fileConfig.defaultToken } : {}),
      ...(options.token !== undefined ? { cliToken: options.token } : {}),
    });
    const deps = {
      treeGateway: new FigmaApiTreeGateway(),
      exportGateway: new FigmaSvgExportAdapter(),
      workspace: new FsWorkspaceAdapter({ outputDir: config.outputDir }),
    };
    const dryRun = options.dryRun === true;
    const result = await (dryRun ? runDryRun : runSync)(config, token, deps);
    printSyncReport(result, dryRun, options.color !== false);
    process.exitCode = result.exitCode;
    if (!dryRun) console.log(`JSON-отчёт: ${await writeSyncReport(process.cwd(), result)}`);
  } catch (error: unknown) {
    const invalidConfig =
      error instanceof EnvError ||
      error instanceof TokenError ||
      error instanceof ConfigFileError ||
      error instanceof SourceError;
    const known =
      invalidConfig || error instanceof FigmaGatewayError || error instanceof WorkspaceError;
    console.error(
      `Ошибка: ${known && error instanceof Error ? error.message : 'Не удалось выполнить синхронизацию'}`,
    );
    process.exitCode = invalidConfig ? 2 : 1;
  }
}

async function handleTokens(options: { config?: string }) {
  try {
    const path = options.config ?? 'iconsync.config.json';
    const fileConfig = await readConfigFile(path);
    const entries = Object.entries(fileConfig.tokens ?? {}).map(
      ([name, token]) => [name.trim(), token.trim()] as const,
    );
    if (entries.length === 0) {
      console.log(`В конфиге ${path} не задано ни одного токена.`);
      return;
    }
    const width = Math.max(...entries.map(([name]) => name.length));
    const defaultName = fileConfig.defaultToken?.trim();
    console.log('Аккаунты Figma:');
    for (const [name, token] of entries) {
      const marker = name === defaultName ? '*' : ' ';
      console.log(`${marker} ${name.padEnd(width)}  ${maskToken(token)}`);
    }
    console.log(`По умолчанию: ${defaultName ?? 'не выбран'}`);
  } catch (error: unknown) {
    const known = error instanceof ConfigFileError;
    console.error(
      `Ошибка: ${known && error instanceof Error ? error.message : 'Не удалось прочитать токены'}`,
    );
    process.exitCode = known ? 2 : 1;
  }
}

function printSyncReport(report: SyncReportDto, dryRun: boolean, color: boolean): void {
  const groups = [
    { label: 'Новые', paths: report.creates, style: 'green' },
    { label: dryRun ? 'Обновить' : 'Обновлено', paths: report.updates, style: 'yellow' },
    { label: dryRun ? 'Удалить' : 'Удалено', paths: report.deletes, style: 'red' },
    { label: 'Без изменений', paths: report.skips, style: 'gray' },
  ] as const;
  console.log(dryRun ? 'План синхронизации (dry-run)' : 'Результат синхронизации');
  for (const { label, paths, style } of groups) {
    const line = `${label}: ${String(paths.length)}`;
    console.log(color ? styleText(style, line) : line);
    for (const path of paths) console.log(`  ${path}`);
  }
  console.log(`Конфликты: ${String(report.conflicts.length)}`);
  for (const conflict of report.conflicts) {
    console.error(`  ${conflict.path} (${conflict.nodeIds.join(', ')}): ${conflict.reason}`);
  }
  console.log(`Ошибки: ${String(report.errors.length)}`);
  for (const issue of report.errors)
    console.error(`  ${issue.path ?? issue.nodeId ?? 'Workspace'}: ${issue.message}`);
}

export function createProgram(): Command {
  const program = new Command();
  program
    .name('iconsync')
    .description('Synchronize SVG icons from Figma')
    .version('0.1.0')
    .showHelpAfterError();
  const addSourceOptions = (command: Command) =>
    command
      .option('--file-key <key>', 'Идентификатор файла Figma')
      .option('--url <url>', 'Ссылка на файл или узел Figma')
      .option('--library-key <key>', 'Идентификатор опубликованного компонента или набора')
      .option('--token <name>', 'Имя токена из секции tokens в файле конфигурации')
      .option('--config <path>', 'Путь к файлу конфигурации')
      .option('--output-dir <path>', 'Папка для сохранения иконок')
      .option('--filter-name <name>', 'Подстрока имени иконки или будущего пути')
      .option('--filter-page <page>', 'Точное имя страницы');
  addSourceOptions(
    program.command('fetch').description('Показать найденные иконки без экспорта и записи'),
  ).action(handleFetch);
  addSourceOptions(program.command('sync').description('Синхронизировать SVG из Figma'))
    .option('--dry-run', 'Показать план без изменения файлов')
    .option('--no-color', 'Отключить цвет в отчёте')
    .action(handleSync);
  program
    .command('tokens')
    .description('Показать аккаунты Figma из конфига (токены скрыты)')
    .option('--config <path>', 'Путь к файлу конфигурации')
    .action(handleTokens);
  return program;
}
