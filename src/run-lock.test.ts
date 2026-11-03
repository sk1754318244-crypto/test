import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { acquireRunLock } from "./run-lock.ts";

test("拒绝重复任务，并可回收已退出进程的锁，避免关机后每日任务永久失效", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tiktokshop-lock-"));
  const path = pathToFileURL(join(dir, "run.lock"));
  try {
    const active = await acquireRunLock(path);
    await active.writeFile(JSON.stringify({ pid: process.pid }));
    await assert.rejects(acquireRunLock(path), /仍在运行/);
    await active.close(); await unlink(path);
    await writeFile(path, JSON.stringify({ pid: 999999999 }));
    const recovered = await acquireRunLock(path);
    await recovered.writeFile(JSON.stringify({ pid: process.pid }));
    await recovered.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
