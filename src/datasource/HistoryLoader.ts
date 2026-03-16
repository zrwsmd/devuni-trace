import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { CurveManager } from '../data/CurveManager';

// ── Interfaces ──

export interface SessionMetaChannel {
  type?: 'signal' | 'external';  // missing in legacy meta.json → treated as 'external'
  id: string;
  name: string;
  signalType?: string;
  params?: Record<string, number>;
  // Extended fields (third iteration, v3 meta.json) — all optional for backward compat
  path?: string;
  color?: string;
  lineStyle?: 'scatter' | 'line' | 'step';
  criticalUpper?: number | null;
  criticalUpperColor?: string;
  criticalLower?: number | null;
  criticalLowerColor?: string;
  alarmEnabled?: boolean;
  dataType?: string;
}

export interface SessionMeta {
  sessionId: string;
  startTime: string;
  taskName: string;
  period: number;          // μs
  channels: SessionMetaChannel[];
}

export interface LoadProgress {
  phase: 'reading-meta' | 'loading-csv' | 'done' | 'error';
  currentFile?: string;
  filesLoaded: number;
  totalFiles: number;
  pointsLoaded: number;
  errorMessage?: string;
}

// ── HistoryLoader ──

const BATCH_SIZE = 10_000;

export class HistoryLoader {
  private _isLoading = false;
  private _abortRequested = false;

  get isLoading(): boolean { return this._isLoading; }

  /**
   * Load a session directory: read meta.json, then stream-load CSV files.
   * Returns the parsed SessionMeta on success.
   */
  async loadSession(
    dirPath: string,
    curveManager: CurveManager,
    onProgress: (progress: LoadProgress) => void
  ): Promise<SessionMeta> {
    this._isLoading = true;
    this._abortRequested = false;

    try {
      // 1. Read meta.json
      onProgress({ phase: 'reading-meta', filesLoaded: 0, totalFiles: 0, pointsLoaded: 0 });

      const metaPath = path.join(dirPath, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        throw new Error(`meta.json not found in ${dirPath}`);
      }
      const metaRaw = await fs.promises.readFile(metaPath, 'utf-8');
      const meta: SessionMeta = JSON.parse(metaRaw);

      if (!meta.channels || meta.channels.length === 0) {
        throw new Error('meta.json contains no channels');
      }

      // 2. Initialize CurveManager with channel names from meta
      curveManager.clear();
      for (const ch of meta.channels) {
        curveManager.addChannel(ch.name);
      }

      // 3. Find CSV files
      const files = (await fs.promises.readdir(dirPath))
        .filter(f => f.startsWith('data_') && f.endsWith('.csv'))
        .sort();

      if (files.length === 0) {
        throw new Error(`No CSV data files found in ${dirPath}`);
      }

      const csvFiles = files.map(f => path.join(dirPath, f));
      let pointsLoaded = 0;

      // 4. Stream-load each CSV
      for (let i = 0; i < csvFiles.length; i++) {
        if (this._abortRequested) { break; }
        onProgress({
          phase: 'loading-csv',
          currentFile: path.basename(csvFiles[i]),
          filesLoaded: i,
          totalFiles: csvFiles.length,
          pointsLoaded,
        });
        pointsLoaded += await this._loadCsvFile(csvFiles[i], meta.channels.map(c => c.name), curveManager);
      }

      onProgress({
        phase: 'done',
        filesLoaded: csvFiles.length,
        totalFiles: csvFiles.length,
        pointsLoaded,
      });

      return meta;

    } catch (e: any) {
      onProgress({
        phase: 'error',
        filesLoaded: 0,
        totalFiles: 0,
        pointsLoaded: 0,
        errorMessage: e.message || String(e),
      });
      throw e;
    } finally {
      this._isLoading = false;
    }
  }

  abort(): void {
    this._abortRequested = true;
  }

  /**
   * Stream-read a single CSV file. Format:
   *   header: timestamp,CH1,CH2,...
   *   rows:   123.456,1.000000,2.000000,...
   *
   * Flushes a batch to CurveManager every BATCH_SIZE rows.
   * Returns the number of data rows loaded.
   */
  private async _loadCsvFile(
    filePath: string,
    channelNames: string[],
    curveManager: CurveManager
  ): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const stream = fs.createReadStream(filePath, { encoding: 'utf-8' });
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

      let isHeader = true;
      let lineCount = 0;

      // Batch buffers — one per channel
      const batchTs: number[][] = channelNames.map(() => []);
      const batchVals: number[][] = channelNames.map(() => []);
      let batchCount = 0;

      const flushBatch = () => {
        if (batchCount === 0) { return; }
        for (let ch = 0; ch < channelNames.length; ch++) {
          const ts = new Float64Array(batchTs[ch]);
          const vs = new Float64Array(batchVals[ch]);
          curveManager.appendChannelData(channelNames[ch], ts, vs);
          batchTs[ch].length = 0;
          batchVals[ch].length = 0;
        }
        batchCount = 0;
      };

      rl.on('line', (line: string) => {
        if (this._abortRequested) {
          rl.close();
          stream.destroy();
          return;
        }

        if (isHeader) {
          isHeader = false;
          return; // skip header row
        }

        const parts = line.split(',');
        if (parts.length < 2) { return; }

        const timestamp = parseFloat(parts[0]);
        if (isNaN(timestamp)) { return; }

        for (let ch = 0; ch < channelNames.length && ch + 1 < parts.length; ch++) {
          const val = parseFloat(parts[ch + 1]);
          batchTs[ch].push(timestamp);
          batchVals[ch].push(isNaN(val) ? 0 : val);
        }

        batchCount++;
        lineCount++;

        if (batchCount >= BATCH_SIZE) {
          flushBatch();
        }
      });

      rl.on('close', () => {
        flushBatch();
        resolve(lineCount);
      });

      rl.on('error', (err) => {
        reject(err);
      });

      stream.on('error', (err) => {
        reject(err);
      });
    });
  }
}
