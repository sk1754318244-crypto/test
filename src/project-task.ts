import { spawn, type SpawnOptions } from 'node:child_process';
import { appendFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

export function spawnProjectTask(file: string, args: string[], options: SpawnOptions) {
  return spawn(process.execPath, ['--env-file-if-exists=.env.local', file, ...args], {
    cwd: root,
    ...options,
  });
}

type TaskOptions = {
  env?: NodeJS.ProcessEnv;
  detached?: boolean;
  log?: string | URL;
  onOutput?: (text: string) => void;
};

export function runProjectTask(file: string, args: string[] = [], options: TaskOptions = {}) {
  const { log, onOutput, ...spawnOptions } = options;
  const child = spawnProjectTask(file, args, {
    ...spawnOptions,
    stdio: log || onOutput ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  const done = new Promise<number>((resolve, reject) => {
    let writes = Promise.resolve();
    let logError: Error | undefined;

    function consume(text: string) {
      onOutput?.(text);
      if (log) {
        writes = writes.then(() => appendFile(log, text)).catch(error => { logError ??= error; });
      }
    }

    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', consume);
    }
    child.once('error', reject);
    child.once('close', async code => {
      await writes;
      if (logError) reject(logError);
      else resolve(code ?? 1);
    });
  });
  return { child, done };
}
