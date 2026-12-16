/**
 * One desktop, one task. Claude Code and Codex each start their own copy of this server,
 * so the queue alone cannot keep two Skydive tasks apart. A lock file in the bridge's home
 * directory does: whoever holds it owns the desktop. A lock whose owner process has died
 * is stale and is taken over.
 */
import { mkdirSync, openSync, closeSync, writeSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";

export interface LockInfo {
  pid: number;
  job: string;
  client: string;
  since: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class DesktopLock {
  constructor(private readonly file: string) {}

  read(): LockInfo | null {
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as LockInfo;
    } catch {
      return null;
    }
  }

  /** Try once. Returns true when this process now holds the lock. */
  tryAcquire(job: string, client: string): boolean {
    mkdirSync(dirname(this.file), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.file, "wx", 0o600);
        const info: LockInfo = { pid: process.pid, job, client, since: new Date().toISOString() };
        writeSync(fd, JSON.stringify(info));
        closeSync(fd);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        const holder = this.read();
        // An unreadable lock may be mid-write by another process: treat as held.
        if (holder && !alive(holder.pid)) {
          try {
            unlinkSync(this.file);
          } catch {
            /* someone else cleaned it up */
          }
          continue;
        }
        return false;
      }
    }
    return false;
  }

  release(job: string): void {
    const holder = this.read();
    if (holder && holder.pid === process.pid && holder.job === job) {
      try {
        unlinkSync(this.file);
      } catch {
        /* already gone */
      }
    }
  }

  /** Remove the lock whoever holds it. For `skydive-tandem unlock` after a crash. */
  forceRelease(): LockInfo | null {
    const holder = this.read();
    try {
      unlinkSync(this.file);
    } catch {
      /* nothing to remove */
    }
    return holder;
  }
}
