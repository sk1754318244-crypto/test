import { open, readFile, stat, unlink } from "node:fs/promises";

export async function isLockActive(lockPath: URL): Promise<boolean> {
  try {
    const pid = JSON.parse(await readFile(lockPath, "utf8")).pid;
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  } catch {
    return false;
  }
}

export async function acquireRunLock(path: URL) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await open(path, "wx", 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const original = await stat(path);
    let pid: number;
    try { pid = JSON.parse(await readFile(path, "utf8")).pid; }
    catch { throw new Error("采集任务锁损坏，请检查对应的任务锁文件后再处理。"); }
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("任务锁中的 PID 无效，保留文件以便检查。");
    try { process.kill(pid, 0); throw new Error("已有 daily 任务仍在运行，请勿重复启动。"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
    // 仅回收已退出进程的旧锁；核对 inode，避免删掉并发启动的新任务锁。
    try {
      if ((await stat(path)).ino === original.ino) await unlink(path);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  throw new Error("采集任务锁正在变化，请稍后重试。");
}
