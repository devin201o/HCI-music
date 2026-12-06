import { constants } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

/** JSON Lines. Keep history across restarts and serialize writes within this Vite process. */
export class ReviseAudit {
  private tail = Promise.resolve();
  constructor(readonly path: string) {}

  append(event: string, data: object = {}) {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...data }) + '\n';
    const write = this.tail.then(async () => {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
      await appendFile(this.path, line, {
        flag: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
        mode: 0o600,
      });
    });
    this.tail = write.catch(() => {}); // A failed write should not poison later appends.
    return write;
  }

  record(event: string, data?: object) {
    void this.append(event, data).catch((err) => console.error('[revise audit]', err));
  }
}

export function errorDetails(err: unknown) {
  if (!(err instanceof Error)) return { message: String(err) };
  const { code, signal, stdout, stderr } = err as Error & { code?: number | string; signal?: string; stdout?: string; stderr?: string };
  return { name: err.name, message: err.message, stack: err.stack, code, signal, stdout, stderr };
}
