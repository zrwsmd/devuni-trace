import * as fs from 'fs';
import * as path from 'path';
import * as tar from 'tar';
import { execSync } from 'child_process';

/**
 * Check if a process with the given PID is alive.
 * On Windows, process.kill(pid, 0) may throw EPERM for some processes;
 * in that case we conservatively assume the process is alive.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    if (e.code === 'ESRCH') {
      return false;
    }
    // EPERM or other → conservatively assume alive
    return true;
  }
}

/**
 * Compute the approximate start time (epoch ms) of the current Node.js host process.
 * Uses `Date.now() - process.uptime() * 1000`.
 */
export function getProcessStartTimeMs(): number {
  return Math.round(Date.now() - process.uptime() * 1000);
}

/**
 * Query the creation time (epoch ms) of an arbitrary process by PID.
 * Windows-only: uses `wmic process where ProcessId=<pid> get CreationDate`.
 * Returns `undefined` if the query fails or the platform is not Windows.
 */
function queryProcessCreationTimeMs(pid: number): number | undefined {
  if (process.platform !== 'win32') { return undefined; }
  try {
    const out = execSync(
      `wmic process where ProcessId=${pid} get CreationDate /format:value`,
      { encoding: 'utf-8', timeout: 5000, windowsHide: true }
    );
    // Output format: CreationDate=20260309081234.567890+480
    const match = out.match(/CreationDate=(\d{14})\.?(\d+)?([+-]\d+)?/);
    if (!match) { return undefined; }
    const dtStr = match[1]; // YYYYMMDDHHmmss
    const year = parseInt(dtStr.substring(0, 4), 10);
    const month = parseInt(dtStr.substring(4, 6), 10) - 1;
    const day = parseInt(dtStr.substring(6, 8), 10);
    const hour = parseInt(dtStr.substring(8, 10), 10);
    const min = parseInt(dtStr.substring(10, 12), 10);
    const sec = parseInt(dtStr.substring(12, 14), 10);
    const ms = match[2] ? parseInt(match[2].substring(0, 3), 10) : 0;
    // wmic returns local time with UTC offset; use Date.UTC then adjust
    const offsetMin = match[3] ? parseInt(match[3], 10) : 0;
    const utcMs = Date.UTC(year, month, day, hour, min, sec, ms) - offsetMin * 60 * 1000;
    return utcMs;
  } catch {
    return undefined;
  }
}

/**
 * Check whether the session's owning process is genuinely still alive.
 *
 * 1. Basic PID liveness check via `process.kill(pid, 0)`.
 * 2. If alive, verify process start time to handle PID reuse after reboot:
 *    - On Windows: query the running process's creation time via wmic and compare
 *      with the stored `processStartTimeMs`. If they differ by >5s → PID was reused
 *      by a different process → treat as dead.
 *    - On non-Windows or if wmic fails → conservatively assume alive.
 */
export function isSessionProcessAlive(pid: number, storedStartTimeMs: number): boolean {
  if (!isProcessAlive(pid)) { return false; }
  // PID is alive — verify it's the same process (not a reused PID)
  if (storedStartTimeMs <= 0) { return true; } // no start time recorded → conservative
  const actualStartMs = queryProcessCreationTimeMs(pid);
  if (actualStartMs === undefined) { return true; } // can't verify → conservative
  const diff = Math.abs(actualStartMs - storedStartTimeMs);
  if (diff > 5000) {
    // Start times differ significantly → PID reused by a different process
    return false;
  }
  return true;
}

/**
 * Clean up stale session directories in the trace-data root.
 *
 * Called at extension activation. For each `session_*` directory:
 * - Read `meta.json` to get `pid` and `processStartTimeMs`.
 * - If the owning process is no longer alive → delete the session.
 * - If the owning process is still alive → skip (active in another VS Code window).
 * - If `meta.json` is missing or unreadable → conservatively skip.
 */
export async function cleanupStaleSessions(traceDataDir: string): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(traceDataDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('session_')) { continue; }

    const sessionPath = path.join(traceDataDir, entry.name);
    const metaPath = path.join(sessionPath, 'meta.json');

    try {
      const metaContent = await fs.promises.readFile(metaPath, 'utf-8');
      const meta = JSON.parse(metaContent);
      const pid: number | undefined = meta.pid;
      const startTimeMs: number | undefined = meta.processStartTimeMs;

      if (pid === undefined) {
        // Old format without pid → conservative: skip
        continue;
      }

      if (isSessionProcessAlive(pid, startTimeMs ?? 0)) {
        // Process is alive → session in use by another VS Code window → skip
        continue;
      }

      // Process is dead → safe to delete
      await fs.promises.rm(sessionPath, { recursive: true, force: true });
      console.log(`[DevUniTrace] Cleaned up stale session: ${entry.name}`);
    } catch (e) {
      // meta.json missing, unreadable, or delete failed → conservative: skip
      console.warn('[DevUniTrace] Cleanup skipped for', entry.name, e);
    }
  }
}

/**
 * Pack a session directory into a .traceData file (tar.gz).
 *
 * Uses the standard tar+gzip format via the `tar` npm package.
 * The archive contains session files (meta.json, data_*.csv, etc.) at the
 * root level — no wrapping directory. This means the archive can also be
 * extracted with any standard tool (tar, 7-Zip, etc.).
 *
 * @param sessionDir  Absolute path to the session directory
 * @param outputPath  Absolute path for the output .traceData file
 * @param onProgress  Progress callback, 0–1 (called once on completion)
 */
export async function exportSession(
  sessionDir: string,
  outputPath: string,
  onProgress?: (percent: number) => void
): Promise<void> {
  // Collect relative file paths inside the session directory
  const files = await collectRelativePaths(sessionDir, sessionDir);
  if (files.length === 0) {
    throw new Error('Session directory is empty or does not exist');
  }

  // Create tar.gz archive; cwd ensures paths are relative to sessionDir
  await tar.create(
    {
      gzip: true,
      file: outputPath,
      cwd: sessionDir,
      portable: true,
    },
    files,
  );

  if (onProgress) {
    onProgress(1);
  }
}

/**
 * Import a .traceData file: extract tar.gz into a new session directory
 * under the trace-data root.
 *
 * @param traceDataPath  Absolute path to the .traceData file
 * @param traceDataDir   Absolute path to the trace-data root directory
 * @returns Absolute path to the unpacked session directory
 */
export async function importSession(
  traceDataPath: string,
  traceDataDir: string
): Promise<string> {
  // Create a new session directory
  const sessionName = `session_${Date.now()}`;
  const sessionDir = path.join(traceDataDir, sessionName);
  await fs.promises.mkdir(sessionDir, { recursive: true });

  // Extract tar.gz archive into the session directory
  await tar.extract({
    file: traceDataPath,
    cwd: sessionDir,
  });

  // Validate: meta.json must exist after extraction
  const metaPath = path.join(sessionDir, 'meta.json');
  try {
    await fs.promises.access(metaPath);
  } catch {
    // Clean up invalid extraction
    await fs.promises.rm(sessionDir, { recursive: true, force: true });
    throw new Error('Invalid .traceData file: meta.json not found after extraction');
  }

  return sessionDir;
}

/** Recursively collect relative file paths in a directory */
async function collectRelativePaths(
  baseDir: string,
  currentDir: string
): Promise<string[]> {
  const result: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    const abs = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const sub = await collectRelativePaths(baseDir, abs);
      result.push(...sub);
    } else if (entry.isFile()) {
      // Use forward slashes for tar compatibility
      result.push(path.relative(baseDir, abs).replace(/\\/g, '/'));
    }
  }
  return result;
}
