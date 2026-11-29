import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runProjectTask } from './project-task.ts';

test('共用子任务保留退出码，并在日志写完后返回', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tt-project-task-'));
  try {
    const script = join(directory, 'task.mjs');
    const log = join(directory, 'task.log');
    await writeFile(script, "console.log(process.argv[2]); console.error('错误输出'); process.exitCode = 2;");
    const chunks: string[] = [];
    const { done } = runProjectTask(script, ['采集输出'], { log, onOutput: value => chunks.push(value) });
    assert.equal(await done, 2);
    const saved = await readFile(log, 'utf8');
    assert.equal(saved, chunks.join(''));
    assert.deepEqual(saved.trim().split('\n').sort(), ['采集输出', '错误输出'].sort());
    await assert.rejects(runProjectTask(script, [], { log: directory }).done);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
