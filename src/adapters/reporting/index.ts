import { randomUUID } from 'node:crypto';
import type { SyncReportDto } from '../../application/index.js';
import { WorkspaceError } from '../../ports/workspace-gateway.js';
import { writeAtomic } from '../filesystem/index.js';

export async function writeSyncReport(projectRoot: string, report: SyncReportDto): Promise<string> {
  const timestamp = new Date().toISOString();
  const path = `.iconsync/logs/${timestamp.replaceAll(':', '-')}-${randomUUID()}.json`;
  try {
    await writeAtomic(
      projectRoot,
      path,
      JSON.stringify({ version: 1, timestamp, ...report }, null, 2) + '\n',
    );
  } catch {
    throw new WorkspaceError('Не удалось записать JSON-отчёт в .iconsync/logs.');
  }
  return path;
}
