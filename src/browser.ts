import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

export type ActiveProfile = { user_id: string; ws: { puppeteer: string } };

export function localEndpoint(input: string, protocols = ["http:", "https:"]): string {
  const url = new URL(input);
  if (!protocols.includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.username || url.password) {
    throw new Error("AdsPower 接口和调试地址必须是本机回环地址。");
  }
  return url.href;
}

export async function activeProfiles(apiBase = process.env.ADSPOWER_API_BASE || "http://127.0.0.1:50325", apiKey = process.env.ADSPOWER_API_KEY || "", request: typeof fetch = fetch): Promise<ActiveProfile[]> {
  const base = localEndpoint(apiBase);
  const response = await request(new URL("/api/v1/browser/local-active", base), {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(8_000), redirect: "error",
  }).catch(() => { throw new Error("无法连接 AdsPower Local API，请确认 AdsPower 已运行，以及 .env.local 中的本机接口地址。"); });
  if (!response.ok) throw new Error(`AdsPower 接口 HTTP ${response.status}，请检查接口认证配置。`);
  const data = await response.json();
  if (data.code !== 0) {
    if (/api.?key|unauthori[sz]ed/i.test(String(data.msg))) {
      throw new Error("AdsPower 要求 API Key。请在本机 .env.local 填写 ADSPOWER_API_KEY，不要发到聊天里。");
    }
    throw new Error("AdsPower 未返回成功状态，请在客户端检查 Local API 权限和状态。");
  }
  if (!Array.isArray(data.data?.list)) throw new Error("AdsPower 返回的已启动环境列表格式异常。");
  return data.data.list.filter((p: ActiveProfile) => typeof p?.user_id === "string" && typeof p?.ws?.puppeteer === "string");
}

export function chooseProfile(profiles: ActiveProfile[], id = process.env.ADSPOWER_PROFILE_ID): ActiveProfile {
  const candidates = id ? profiles.filter(p => p.user_id === id) : profiles;
  if (candidates.length !== 1) {
    throw new Error(candidates.length === 0 ? "未找到目标已启动环境，请先在 AdsPower 打开它。" : "有多个已启动环境，请在 .env.local 填写 ADSPOWER_PROFILE_ID；npm run browsers 可查看 ID。");
  }
  return candidates[0]!;
}

export async function connectSunBrowser() {
  const profile = chooseProfile(await activeProfiles());
  const browser = await chromium.connectOverCDP(localEndpoint(profile.ws.puppeteer, ["ws:", "wss:", "http:", "https:"]), {
    noDefaults: true, timeout: 15_000,
  });
  return { browser, profile };
}

export async function openCollectorBrowser(sunbrowser: boolean, currentOnly: boolean) {
  if (!sunbrowser) {
    const context = await chromium.launchPersistentContext(fileURLToPath(new URL("../.browser-profile/", import.meta.url)), {
      channel: "chrome", headless: false, locale: "en-SG", timezoneId: "Asia/Singapore",
    });
    return { page: context.pages()[0] ?? await context.newPage(), close: () => context.close(), description: "使用独立 Chrome 配置。" };
  }
  const { browser, profile } = await connectSunBrowser();
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("SunBrowser 没有可用的现有浏览器会话。");
    const products = context.pages().filter(page => {
      try {
        const url = new URL(page.url());
        return ["www.tiktok.com", "tiktok.com", "shop.tiktok.com"].includes(url.hostname) && /\/view\/product\/\d+|\/pdp\//.test(url.pathname);
      } catch { return false; }
    });
    if (currentOnly && products.length !== 1) throw new Error("当前页模式需要此环境恰好打开一个商品详情标签，请保留目标商品后重试。");
    const page = currentOnly ? products[0]! : await context.newPage();
    return {
      page,
      close: async () => {
        try { if (!currentOnly && !page.isClosed()) await page.close(); }
        finally { await browser.close(); }
      },
      description: `已连接 SunBrowser 环境 ${profile.user_id}，${currentOnly ? "读取已打开的商品，不刷新页面" : "使用新的采集标签"}。`,
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const profiles = await activeProfiles();
    console.log(profiles.length ? profiles.map(p => `已启动环境 ID：${p.user_id}`).join("\n") : "没有已启动环境。");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "查询失败。");
    process.exitCode = 1;
  }
}
