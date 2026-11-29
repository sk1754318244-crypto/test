import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const label = "com.shinkole.tiktokshop-sg-daily";
export function parseTimeOption(argv: string[]): { hour: number; minute: number } | null {
  for (let i = 3; i < argv.length; i++) {
    const arg = argv[i]!;
    let value: string | undefined;
    if (arg.startsWith("--time=")) value = arg.slice("--time=".length);
    else if (arg === "--time") value = argv[++i];
    if (value !== undefined) {
      const match = value.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
      if (!match) throw new Error("请使用 --time=HH:MM（北京时间 24 小时制，例如 --time=09:30）。");
      return { hour: Number(match[1]), minute: Number(match[2]) };
    }
  }
  return null;
}

export function parseScheduleInstallOptions(argv: string[]) {
  const rankingsOnly = argv.includes("--rankings-only");
  const skipCategories = argv.includes("--skip-categories");
  if (rankingsOnly && skipCategories) {
    throw new Error("--rankings-only 与 --skip-categories 不能同时指定。");
  }
  return {
    customTime: parseTimeOption(argv),
    extraFlags: rankingsOnly ? ["--rankings-only"] : skipCategories ? ["--skip-categories"] : [],
    modeLabel: rankingsOnly
      ? "仅采集五国近 7/30 天总榜（--rankings-only，最小请求量）"
      : skipCategories
        ? "五国近 7/30 天总榜 + AI 日报 + 图片/译名（--skip-categories，跳过类目以降低风控）"
        : "完整五国榜单 + 全类目核对 + AI 日报",
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
const config = JSON.parse(await readFile(join(root, "ranking.config.json"), "utf8"));
if (process.platform !== "darwin" || !process.getuid) throw new Error("此定时安装器仅支持 macOS 当前登录用户。");
const target = `gui/${process.getuid()}/${label}`;
const path = join(homedir(), "Library/LaunchAgents", `${label}.plist`);
const action = process.argv[2];
if (action === "status") {
  try { const result = execFileSync("launchctl", ["print", target], { encoding: "utf8" }); console.log(result); }
  catch { console.log("每日任务未加载。"); process.exitCode = 1; }
} else if (action === "remove") {
  try { execFileSync("launchctl", ["bootout", target], { stdio: "ignore" }); } catch { /* 未加载 */ }
  try { await unlink(path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  console.log("已移除此项目的每日任务，历史数据保留。");
} else if (action === "install") {
  const { customTime, extraFlags, modeLabel } = parseScheduleInstallOptions(process.argv);
  if (customTime) {
    config.dailyHour = customTime.hour;
    config.dailyMinute = customTime.minute;
    await writeFile(join(root, "ranking.config.json"), JSON.stringify(config, null, 2) + "\n", "utf8");
  }
  if (!Number.isInteger(config.dailyHour) || config.dailyHour < 0 || config.dailyHour > 23 || !Number.isInteger(config.dailyMinute) || config.dailyMinute < 0 || config.dailyMinute > 59) throw new Error("每日时间无效。");
  const offset = execFileSync("date", ["+%z"], { encoding: "utf8" }).trim();
  if (offset !== "+0800") throw new Error("macOS 当前时区不是 UTC+8；请先确认系统时区后再安装北京时间任务。");
  const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const logs = join(root, "output/rankings/logs");
  await mkdir(logs, { recursive: true });
  await mkdir(dirname(path), { recursive: true });
  const args = [process.execPath, `--env-file-if-exists=${join(root, ".env.local")}`, join(root, "src/automation.ts"), ...extraFlags];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(a => `<string>${xml(a)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>EnvironmentVariables</key><dict><key>TZ</key><string>Asia/Shanghai</string><key>PATH</key><string>${xml(dirname(process.execPath))}:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${config.dailyHour}</integer><key>Minute</key><integer>${config.dailyMinute}</integer></dict>
<key>StandardOutPath</key><string>${xml(join(logs, "daily.log"))}</string>
<key>StandardErrorPath</key><string>${xml(join(logs, "daily-error.log"))}</string>
<key>ProcessType</key><string>Background</string>
</dict></plist>`;
  await writeFile(join(root, "output/rankings/daily.plist"), plist, "utf8");
  execFileSync("plutil", ["-lint", join(root, "output/rankings/daily.plist")], { stdio: "inherit" });
  await writeFile(path, plist, { mode: 0o600 });
  try { execFileSync("launchctl", ["bootout", target], { stdio: "ignore" }); } catch { /* 首次安装 */ }
  execFileSync("launchctl", ["bootstrap", `gui/${process.getuid()}`, path], { stdio: "inherit" });
  execFileSync("launchctl", ["print", target], { stdio: "ignore" });
  const timeLabel = `${String(config.dailyHour).padStart(2,"0")}:${String(config.dailyMinute).padStart(2,"0")}`;
  console.log(`已启用每天北京时间 ${timeLabel} 自动更新汇率、核对官方头程与每日税费、五国榜单、本机 AI 总结，并按 automation.config.json 发布线上网页。\n运行模式：${modeLabel}\n${path}\n运行前提与提醒：\n1. 保持 Mac 通电开机且处于桌面登录状态（建议设置系统唤醒/防休眠晚于 ${timeLabel} 触发窗口）。\n2. 保持 AdsPower 已登录且开启 Local API，卖家中心保持在线；Ollama 与 Cloudflare Wrangler 授权可用。\n3. 如需调整时间或模式，可运行：npm run schedule:install -- --time=HH:MM [--skip-categories|--rankings-only]\n日志目录：${logs}`);
} else throw new Error("使用 install、status 或 remove。");
}
