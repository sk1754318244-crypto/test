import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pruneLogs, pruneMarketHistory } from './report-cleanup.ts';

async function exists(url: URL) {
  try { await access(url); return true; } catch { return false; }
}

test('清理策略保留当日全部运行、35天内每日最新有效快照与最新尝试，移除失效运行与冗余HTML', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yq-prune-'));
  const root = pathToFileURL(dir + '/');
  try {
    const mkRun = async (day: string, run: string, valid: boolean, withHtml = true) => {
      const runUrl = new URL(`${day}/${run}/`, root);
      await mkdir(runUrl, { recursive: true });
      await writeFile(new URL('report.json', runUrl), JSON.stringify({
        report_date: day,
        failure: valid ? null : 'timeout',
        coverage: { official_boards_complete: valid },
      }));
      if (withHtml) await writeFile(new URL('report.html', runUrl), 'x'.repeat(2048));
    };

    // 超期 40 天目录：整日移除
    await mkRun('2026-10-01', 'r1', true);
    // 历史日（10 天前）：旧失败 + 有效旧运行 + 有效最新运行
    await mkRun('2026-11-17', '01-fail', false);
    await mkRun('2026-11-17', '02-ok-old', true);
    await mkRun('2026-11-17', '03-ok-best', true);
    // 次新日（3 天前，今日无运行）：有效运行 + 顶层最新失败（供 latestAttempt 提示）
    await mkRun('2026-11-24', '01-ok', true);
    await mkRun('2026-11-24', '02-latest-fail', false);
    // analyses 摘要：保留 summary.md/json，只删超过 7 天的 dashboard.html
    await mkdir(new URL('analyses/2026-11-10/', root), { recursive: true });
    await writeFile(new URL('analyses/2026-11-10/summary.md', root), 'ok');
    await writeFile(new URL('analyses/2026-11-10/dashboard.html', root), 'x'.repeat(4096));
    await mkdir(new URL('analyses/2026-11-24/', root), { recursive: true });
    await writeFile(new URL('analyses/2026-11-24/dashboard.html', root), 'x'.repeat(4096));

    const res = await pruneMarketHistory(root, { today: '2026-11-27', retainDays: 35, retainAnalysisHtmlDays: 7 });
    assert.equal(res.removedDayDirs, 1);
    assert.equal(res.removedRunDirs, 2);
    assert.equal(res.removedHtmlFiles, 4);
    assert.equal(await exists(new URL('2026-10-01/', root)), false);
    assert.equal(await exists(new URL('2026-11-17/01-fail/', root)), false);
    assert.equal(await exists(new URL('2026-11-17/02-ok-old/', root)), false);
    assert.equal(await exists(new URL('2026-11-17/03-ok-best/report.json', root)), true);
    assert.equal(await exists(new URL('2026-11-17/03-ok-best/report.html', root)), false);
    assert.equal(await exists(new URL('2026-11-24/01-ok/report.json', root)), true);
    assert.equal(await exists(new URL('2026-11-24/02-latest-fail/report.json', root)), true);
    assert.equal(await exists(new URL('analyses/2026-11-10/summary.md', root)), true);
    assert.equal(await exists(new URL('analyses/2026-11-10/dashboard.html', root)), false);
    assert.equal(await exists(new URL('analyses/2026-11-24/dashboard.html', root)), true);

    // 当日运行完整保留（含 report.html，供当日续采复用）
    await mkRun('2026-11-27', '01-today', false);
    await pruneMarketHistory(root, { today: '2026-11-27', retainDays: 35, retainAnalysisHtmlDays: 7 });
    assert.equal(await exists(new URL('2026-11-27/01-today/report.html', root)), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('日志清理只删除超过保留期的按日归档日志，保留 daily.log 与近期日志', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yq-log-prune-'));
  const logs = pathToFileURL(dir + '/');
  try {
    await writeFile(new URL('daily.log', logs), 'keep');
    await writeFile(new URL('auto-2026-11-01T00-00-00Z.log', logs), 'old');
    await writeFile(new URL('auto-2026-11-25T00-00-00Z.log', logs), 'recent');
    const res = await pruneLogs(logs, { today: '2026-11-27', retainDays: 14 });
    assert.equal(res.removed, 1);
    assert.equal(await exists(new URL('daily.log', logs)), true);
    assert.equal(await exists(new URL('auto-2026-11-01T00-00-00Z.log', logs)), false);
    assert.equal(await exists(new URL('auto-2026-11-25T00-00-00Z.log', logs)), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('超大 daily.log 与 daily-error.log 按字节上限截断并保留最新完整行', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'yq-log-trim-'));
  const logs = pathToFileURL(dir + '/');
  try {
    const lines = Array.from({ length: 30 }, (_, i) => `日志记录-${String(i).padStart(2, '0')} 内容校验 OK\n`).join('');
    await writeFile(new URL('daily.log', logs), lines);
    await writeFile(new URL('daily-error.log', logs), lines);

    const dry = await pruneLogs(logs, { today: '2026-11-27', retainDays: 14, maxDailyLogBytes: 500, keepDailyLogBytes: 220, dryRun: true });
    assert.equal(dry.trimmed, 2);
    assert.ok(dry.freedBytes > 0);
    assert.equal(await readFile(new URL('daily.log', logs), 'utf8'), lines);

    const res = await pruneLogs(logs, { today: '2026-11-27', retainDays: 14, maxDailyLogBytes: 500, keepDailyLogBytes: 220 });
    assert.equal(res.removed, 0);
    assert.equal(res.trimmed, 2);
    assert.equal(res.freedBytes, dry.freedBytes);

    for (const file of ['daily.log', 'daily-error.log']) {
      const kept = await readFile(new URL(file, logs), 'utf8');
      assert.ok(Buffer.byteLength(kept, 'utf8') <= 220);
      assert.ok(kept.endsWith('日志记录-29 内容校验 OK\n'));
      assert.ok(!kept.includes('日志记录-00'));
      assert.match(kept, /^日志记录-\d{2} /);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
