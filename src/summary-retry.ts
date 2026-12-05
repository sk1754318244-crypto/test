import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { RankingReport } from './dashboard-data.ts';
import { MARKETS, marketFromArgs, marketOutput, rankingsRoot } from './markets.ts';
import { runProjectTask } from './project-task.ts';
import { isLockActive } from './run-lock.ts';
import { isCollectorBusy } from './translation-refresh.ts';

export function marketsNeedingSummary(
  snapshots: Array<{ market: string; report: RankingReport | null }>,
  options: { market?: string; force?: boolean } = {}
): string[] {
  const candidates = options.market
    ? snapshots.filter(item => item.market === options.market)
    : snapshots;
  return candidates
    .filter(({ report }) => !!report && !report.failure && report.coverage?.official_boards_complete === true && (options.force || report.daily_summary?.status !== 'ok'))
    .map(item => item.market);
}

async function readSnapshot(code: string): Promise<RankingReport | null> {
  try {
    return JSON.parse(await readFile(new URL('latest.json', marketOutput(code)), 'utf8')) as RankingReport;
  } catch {
    return null;
  }
}

async function waitForOllamaQueues(root = rankingsRoot) {
  let announced = false;
  for (let i = 0; i < 360; i++) {
    const busy = await isCollectorBusy(root) || await isLockActive(new URL('.translation-refresh.lock', root));
    if (!busy) return;
    if (!announced) {
      console.log('检测到当前有采集或后台译名队列占用本机模型，等待完成后自动开始 AI 日报补跑…');
      announced = true;
    }
    await delay(5000);
  }
  throw new Error('等待采集/后台译名队列释放超时，请稍后再试。');
}

async function main() {
  const args = process.argv.slice(2);
  const selected = args.some(arg => arg === '--market' || arg.startsWith('--market=')) ? marketFromArgs(args) : undefined;
  const force = args.includes('--force-ai');
  const publish = args.includes('--publish');
  await waitForOllamaQueues();
  const snapshots = await Promise.all(MARKETS.map(async m => ({ market: m.code, report: await readSnapshot(m.code) })));
  const targets = marketsNeedingSummary(snapshots, { market: selected, force });
  if (!targets.length) {
    console.log(selected ? `${selected} 当前有效快照已完成 AI 日报或缺少完整榜单，无需补跑。` : '五国当前有效快照的 AI 日报均已完成，无需离线补跑。');
    return;
  }
  console.log(`准备离线补跑本机 AI 日报：${targets.join('、')}（不连接 SunBrowser）。`);
  let succeeded = 0;
  let failed = 0;
  for (const code of targets) {
    console.log(`[${code}] 正在依据最新已保存快照重算本机 AI 日报…`);
    const codeExit = await runProjectTask('src/dashboard.ts', [`--market=${code}`, '--force-ai'], {
      onOutput: chunk => process.stdout.write(chunk.replace(/^(?=.)/gm, `[${code}] `)),
    }).done;
    if (codeExit === 0) succeeded++;
    else failed++;
  }
  let publishCode = 0;
  if (publish && succeeded > 0) {
    console.log('AI 日报补跑完成，正在按 --publish 参数发布至 Cloudflare 并同步本地网页…');
    publishCode = await runProjectTask('src/automation.ts', ['--publish-only']).done;
    if (publishCode === 0) await runProjectTask('src/refresh-report.ts').done;
  }
  console.log(`离线 AI 日报补跑完成：成功 ${succeeded}/${targets.length}${failed ? `，未完成 ${failed}` : ''}。`);
  if (failed || publishCode !== 0) process.exitCode = 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch(error => {
    console.error(error instanceof Error ? error.message : '离线 AI 日报补跑失败。');
    process.exitCode = 1;
  });
}
