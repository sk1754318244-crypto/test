import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from './atomic-file.ts';
import { MARKETS, marketOutput, rankingsRoot } from './markets.ts';
import { dateKey } from './ranking-model.ts';

export type PruneOptions = {
  today?: string;
  retainDays?: number;
  retainAnalysisHtmlDays?: number;
  maxDailyLogBytes?: number;
  keepDailyLogBytes?: number;
  dryRun?: boolean;
};

export type PruneLogsOptions = Pick<PruneOptions, 'retainDays' | 'today' | 'dryRun' | 'maxDailyLogBytes' | 'keepDailyLogBytes'>;

export type PruneResult = {
  removedRunDirs: number;
  removedDayDirs: number;
  removedHtmlFiles: number;
  freedBytes: number;
};

async function entryBytes(target: URL): Promise<number> {
  try {
    const info = await stat(target);
    if (!info.isDirectory()) return info.size;
    let total = 0;
    for (const child of await readdir(target, { withFileTypes: true })) {
      total += await entryBytes(new URL(child.name + (child.isDirectory() ? '/' : ''), target));
    }
    return total;
  } catch {
    return 0;
  }
}

async function removeEntry(target: URL, dryRun: boolean): Promise<number> {
  const bytes = await entryBytes(target);
  if (!dryRun) await rm(target, { recursive: true, force: true });
  return bytes;
}

function shiftDay(day: string, deltaDays: number) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

// 仅清理冗余的旧运行 HTML、失败尝试及超期存档；始终保留当日全部运行、每天最新有效快照（供 loadHistory/同比使用）及最近一次尝试记录。
export async function pruneMarketHistory(output: URL, options: PruneOptions = {}): Promise<PruneResult> {
  const today = options.today || dateKey();
  const retainDays = Math.max(31, options.retainDays ?? 35);
  const retainAnalysisHtmlDays = Math.max(1, options.retainAnalysisHtmlDays ?? 7);
  const dryRun = options.dryRun === true;
  const cutoffDay = shiftDay(today, -retainDays);
  const analysisHtmlCutoff = shiftDay(today, -retainAnalysisHtmlDays);
  const result: PruneResult = { removedRunDirs: 0, removedDayDirs: 0, removedHtmlFiles: 0, freedBytes: 0 };

  let entries;
  try {
    entries = await readdir(output, { withFileTypes: true });
  } catch {
    return result;
  }

  const dayNames = entries
    .filter(d => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map(d => d.name)
    .sort()
    .reverse();

  let newestAttemptRun: { day: string; run: string } | null = null;
  for (const day of dayNames) {
    const dayUrl = new URL(day + '/', output);
    const runs = (await readdir(dayUrl, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
    for (const run of runs) {
      try {
        await stat(new URL(`${run}/report.json`, dayUrl));
        newestAttemptRun = { day, run };
        break;
      } catch { /* 非完整运行目录 */ }
    }
    if (newestAttemptRun) break;
  }

  for (const day of dayNames) {
    const dayUrl = new URL(day + '/', output);
    if (day >= today) continue;
    if (day < cutoffDay) {
      result.freedBytes += await removeEntry(dayUrl, dryRun);
      result.removedDayDirs++;
      continue;
    }

    const runs = (await readdir(dayUrl, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
    let bestValidRun: string | null = null;
    for (const run of runs) {
      try {
        const report = JSON.parse(await readFile(new URL(`${run}/report.json`, dayUrl), 'utf8')) as {
          failure?: unknown;
          coverage?: { official_boards_complete?: boolean };
          report_date?: string;
        };
        if (!report.failure && report.coverage?.official_boards_complete && report.report_date === day) {
          bestValidRun = run;
          break;
        }
      } catch { /* 损坏或不完整的存档 */ }
    }

    const keepRuns = new Set<string>();
    if (bestValidRun) keepRuns.add(bestValidRun);
    if (newestAttemptRun?.day === day) keepRuns.add(newestAttemptRun.run);

    for (const run of runs) {
      const runUrl = new URL(run + '/', dayUrl);
      if (!keepRuns.has(run)) {
        result.freedBytes += await removeEntry(runUrl, dryRun);
        result.removedRunDirs++;
        continue;
      }
      const reportHtmlUrl = new URL('report.html', runUrl);
      try {
        await stat(reportHtmlUrl);
        result.freedBytes += await removeEntry(reportHtmlUrl, dryRun);
        result.removedHtmlFiles++;
      } catch { /* 无 report.html */ }
    }
  }

  const analysesUrl = new URL('analyses/', output);
  try {
    const analysisDays = (await readdir(analysesUrl, { withFileTypes: true }))
      .filter(d => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
      .map(d => d.name)
      .sort();
    for (const day of analysisDays) {
      if (day < analysisHtmlCutoff) {
        const htmlUrl = new URL(`${day}/dashboard.html`, analysesUrl);
        try {
          await stat(htmlUrl);
          result.freedBytes += await removeEntry(htmlUrl, dryRun);
          result.removedHtmlFiles++;
        } catch { /* 已清理 */ }
      }
    }
  } catch { /* 无 analyses 目录 */ }

  return result;
}

async function trimLogTail(target: URL, maxBytes: number, keepBytes: number, dryRun: boolean): Promise<{ trimmed: boolean; freedBytes: number }> {
  let info;
  try {
    info = await stat(target);
  } catch {
    return { trimmed: false, freedBytes: 0 };
  }
  if (!info.isFile() || info.size <= maxBytes) return { trimmed: false, freedBytes: 0 };
  const raw = await readFile(target);
  if (raw.length <= maxBytes) return { trimmed: false, freedBytes: 0 };
  const targetKeep = Math.max(1, Math.min(maxBytes, keepBytes));
  let start = Math.max(0, raw.length - targetKeep);
  const newline = raw.indexOf(0x0a, start);
  if (newline >= 0 && newline + 1 < raw.length) start = newline + 1;
  else while (start < raw.length && (raw[start]! & 0xc0) === 0x80) start++;
  const kept = raw.subarray(start);
  const freedBytes = raw.length - kept.length;
  if (!dryRun && freedBytes > 0) await atomicWrite(target, kept.toString('utf8'));
  return { trimmed: freedBytes > 0, freedBytes };
}

export async function pruneLogs(logsDir: URL, options: PruneLogsOptions = {}) {
  const today = options.today || dateKey();
  const cutoffDay = shiftDay(today, -Math.max(3, options.retainDays ?? 14));
  const maxDailyLogBytes = Math.max(1, options.maxDailyLogBytes ?? 2 * 1024 * 1024);
  const keepDailyLogBytes = Math.max(1, options.keepDailyLogBytes ?? 512 * 1024);
  const dryRun = options.dryRun === true;
  let removed = 0, trimmed = 0, freedBytes = 0;
  let entries;
  try {
    entries = await readdir(logsDir, { withFileTypes: true });
  } catch {
    return { removed, trimmed, freedBytes };
  }
  for (const entry of entries) {
    const match = entry.name.match(/^(?:auto|parallel|translations|completion-notice|local-followthrough|manual-auto)-?(\d{4})-?(\d{2})-?(\d{2})/);
    if (!match) continue;
    const entryDay = `${match[1]}-${match[2]}-${match[3]}`;
    if (entryDay < cutoffDay) {
      freedBytes += await removeEntry(new URL(entry.name + (entry.isDirectory() ? '/' : ''), logsDir), dryRun);
      removed++;
    }
  }
  for (const name of ['daily.log', 'daily-error.log']) {
    const trimmedRes = await trimLogTail(new URL(name, logsDir), maxDailyLogBytes, keepDailyLogBytes, dryRun);
    if (trimmedRes.trimmed) {
      trimmed++;
      freedBytes += trimmedRes.freedBytes;
    }
  }
  return { removed, trimmed, freedBytes };
}

export async function pruneAllRankings(options: PruneOptions = {}) {
  const totals: PruneResult & { removedLogs: number; trimmedLogs: number } = { removedRunDirs: 0, removedDayDirs: 0, removedHtmlFiles: 0, removedLogs: 0, trimmedLogs: 0, freedBytes: 0 };
  for (const m of MARKETS) {
    const res = await pruneMarketHistory(marketOutput(m.code), options);
    totals.removedRunDirs += res.removedRunDirs;
    totals.removedDayDirs += res.removedDayDirs;
    totals.removedHtmlFiles += res.removedHtmlFiles;
    totals.freedBytes += res.freedBytes;
  }
  const logRes = await pruneLogs(new URL('logs/', rankingsRoot), options);
  totals.removedLogs = logRes.removed;
  totals.trimmedLogs = logRes.trimmed;
  totals.freedBytes += logRes.freedBytes;
  return totals;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes('--dry-run');
  const res = await pruneAllRankings({ dryRun });
  console.log(`${dryRun ? '[模拟] ' : ''}历史归档清理完成：删除失效/重复运行 ${res.removedRunDirs} 个、超期日期目录 ${res.removedDayDirs} 个、冗余历史 HTML ${res.removedHtmlFiles} 份、旧日志 ${res.removedLogs} 项${res.trimmedLogs ? `（并截断超大常驻日志 ${res.trimmedLogs} 项）` : ''}，释放 ${(res.freedBytes / 1024 / 1024).toFixed(2)} MB。`);
}
