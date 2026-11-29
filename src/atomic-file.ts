import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';

export async function atomicWrite(path: URL, content: string) {
  const temporary = new URL(path.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, content, 'utf8');
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export function atomicJson(path: URL, value: unknown) {
  return atomicWrite(path, JSON.stringify(value, null, 2));
}
