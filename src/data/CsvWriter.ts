import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { DataBatch, DataSourceConfig, ChannelInstanceConfig } from '../datasource/IDataSource';
import { getProcessStartTimeMs } from './DataExporter';

const MAX_ROWS_PER_FILE = 1_000_000;

export class CsvWriter {
  private _baseDir: string;
  private _sessionId: string;
  private _config: DataSourceConfig | null = null;
  private _extraChannelNames: string[] = [];
  private _allChannelNames: string[] = [];
  /** Per-channel value queue: enqueued by updateExternalChannel, consumed at flush time */
  private _extQueues: Map<string, number[]> = new Map();
  /** Per-channel timestamp queue: enqueued by updateExternalChannel alongside values */
  private _extTsQueues: Map<string, number[]> = new Map();
  /** True when there are signal generator channels (rows driven by appendBatch) */
  private _hasSignalChannels = false;
  /** Pending signal rows: timestamp + per-signal-channel values, consumed at flush time */
  private _pendingSignalRows: { ts: number; vals: number[] }[] = [];
  private _stream: fs.WriteStream | null = null;
  private _fileIndex = 1;
  private _rowsInCurrentFile = 0;
  private _lineBuffer: string[] = [];
  private _flushTimer: ReturnType<typeof setInterval> | null = null;
  private _lastSessionDir: string | null = null;
  private _traceId: string = '';

  constructor(baseDir: string) {
    this._baseDir = baseDir;
    this._sessionId = '';
  }

  /** Current or last session directory path (null if never started) */
  get currentSessionDir(): string | null {
    if (this._config && this._sessionId) { return this._getSessionDir(); }
    return this._lastSessionDir;
  }

  /**
   * Start a recording session.
   * @param config Signal generator config (channels + sampleRateHz).
   * @param extraChannelNames Additional channel names (external) to include in CSV.
   * @param channelConfigs Full channel instance configs (third iteration) for meta.json.
   */
  startSession(config: DataSourceConfig, extraChannelNames: string[] = [], channelConfigs?: ChannelInstanceConfig[], traceId?: string, taskName?: string): void {
    this._config = config;
    this._extraChannelNames = extraChannelNames;
    this._extQueues.clear();
    this._extTsQueues.clear();
    for (const name of extraChannelNames) {
      this._extQueues.set(name, []);
      this._extTsQueues.set(name, []);
    }
    this._hasSignalChannels = config.channels.length > 0;
    this._allChannelNames = [
      ...config.channels.map(ch => ch.name),
      ...extraChannelNames,
    ];
    this._sessionId = `session_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    this._fileIndex = 1;
    this._rowsInCurrentFile = 0;
    this._pendingSignalRows = [];
    this._lineBuffer = [];

    const sessionDir = this._getSessionDir();
    fs.mkdirSync(sessionDir, { recursive: true });

    // Build a lookup map from channel configs for extended meta fields
    const configMap = new Map<string, ChannelInstanceConfig>();
    if (channelConfigs) {
      for (const ci of channelConfigs) {
        configMap.set(ci.path, ci);
        configMap.set(ci.name, ci);
      }
    }

    // Write meta.json (v3: extended channel configuration)
    const periodUs = config.periodUs ?? (config.sampleRateHz > 0 ? 1_000_000 / config.sampleRateHz : 0);
    this._traceId = traceId ?? this._sessionId;
    const meta = {
      sessionId: this._sessionId,
      traceId: this._traceId,
      pid: process.pid,
      processStartTimeMs: getProcessStartTimeMs(),
      startTime: new Date().toISOString(),
      taskName: taskName || `${config.sampleRateHz}Hz`,
      period: periodUs,
      channels: this._allChannelNames.map((name, idx) => {
        const sigCh = config.channels[idx];
        const ci = configMap.get(name);
        if (sigCh) {
          return {
            type: 'signal' as const,
            id: sigCh.id,
            name: sigCh.name,
            signalType: sigCh.signalType,
            params: sigCh.params,
            color: ci?.color ?? sigCh.color ?? undefined,
            lineStyle: ci?.lineStyle ?? undefined,
            criticalUpper: ci?.criticalUpper ?? undefined,
            criticalUpperColor: ci?.criticalUpperColor ?? undefined,
            criticalLower: ci?.criticalLower ?? undefined,
            criticalLowerColor: ci?.criticalLowerColor ?? undefined,
            alarmEnabled: ci?.alarmEnabled ?? undefined,
            dataType: ci?.dataType ?? undefined,
          };
        }
        return {
          type: 'external' as const,
          id: `ext-${name}`,
          name,
          path: ci?.path ?? name,
          color: ci?.color ?? undefined,
          lineStyle: ci?.lineStyle ?? undefined,
          criticalUpper: ci?.criticalUpper ?? undefined,
          criticalUpperColor: ci?.criticalUpperColor ?? undefined,
          criticalLower: ci?.criticalLower ?? undefined,
          criticalLowerColor: ci?.criticalLowerColor ?? undefined,
          alarmEnabled: ci?.alarmEnabled ?? undefined,
          dataType: ci?.dataType ?? undefined,
        };
      }),
    };
    fs.writeFileSync(
      path.join(sessionDir, 'meta.json'),
      JSON.stringify(meta, null, 2),
      'utf-8'
    );

    this._openNewFile();

    // Flush buffer every 100ms
    this._flushTimer = setInterval(() => this._flush(), 100);
  }

  /**
   * Enqueue external channel values. Values are consumed in order by appendBatch.
   * Both sources must push data at the same sample rate for correct alignment.
   */
  updateExternalChannel(channelName: string, timestamps: Float64Array, values: Float64Array): void {
    const queue = this._extQueues.get(channelName);
    if (!queue) { return; }
    const tsQueue = this._extTsQueues.get(channelName);
    for (let i = 0; i < values.length; i++) {
      queue.push(values[i]);
      if (tsQueue) { tsQueue.push(timestamps[i]); }
    }
  }

  /**
   * Buffer signal generator batch. Rows are NOT written immediately —
   * they are merged with external queue data at flush time (every 100ms).
   */
  appendBatch(batch: DataBatch): void {
    if (!this._config) { return; }
    if (!this._hasSignalChannels) { return; }
    const { count, timestamps, values } = batch;
    for (let i = 0; i < count; i++) {
      const vals: number[] = [];
      for (let ch = 0; ch < values.length; ch++) {
        vals.push(values[ch][i]);
      }
      this._pendingSignalRows.push({ ts: timestamps[i], vals });
    }
  }

  async endSession(): Promise<void> {
    // Diagnostic: log queue state before final flush
    if (!this._hasSignalChannels && this._extraChannelNames.length > 0) {
      const queueInfo = this._extraChannelNames.map(n => `${n}:${this._extQueues.get(n)?.length ?? 0}`).join(', ');
      console.log(`[DevUniTrace][CsvWriter] endSession external-only: queues=[${queueInfo}]`);
    } else if (this._hasSignalChannels) {
      const pendingSig = this._pendingSignalRows.length;
      const extInfo = this._extraChannelNames.map(n => `${n}:${this._extQueues.get(n)?.length ?? 0}`).join(', ');
      console.log(`[DevUniTrace][CsvWriter] endSession signal-driven: pendingSignalRows=${pendingSig}, extQueues=[${extInfo}]`);
    }
    this._flush(true);
    await this._closeCurrentFileAsync();
    if (this._flushTimer) {
      clearInterval(this._flushTimer);
      this._flushTimer = null;
    }
    // Preserve session dir for post-stop export
    if (this._sessionId) {
      this._lastSessionDir = this._getSessionDir();
    }
    this._config = null;
  }

  /** Returns the current session ID (null if never started) */
  get sessionId(): string | null {
    return this._sessionId || null;
  }

  private _getSessionDir(): string {
    return path.join(this._baseDir, this._sessionId);
  }

  private _openNewFile(): void {
    if (!this._config) { return; }

    const filePath = path.join(
      this._getSessionDir(),
      `data_${String(this._fileIndex).padStart(3, '0')}.csv`
    );

    this._stream = fs.createWriteStream(filePath, { flags: 'a', encoding: 'utf-8' });

    // Write header (signal + external channels)
    const header = 'timestamp,' + this._allChannelNames.join(',');
    this._stream.write(header + '\n');
    this._rowsInCurrentFile = 0;
  }

  private _closeCurrentFile(): void {
    if (this._stream) {
      this._stream.end();
      this._stream = null;
    }
  }

  private _closeCurrentFileAsync(): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!this._stream) { resolve(); return; }
      const s = this._stream;
      this._stream = null;
      s.end(() => resolve());
    });
  }

  /**
   * Merge pending signal rows with external channel queues and write to disk.
   * Both sources push data into their respective buffers independently;
   * the 100ms flush interval ensures both have deposited data before merging.
   *
   * Two modes:
   * A) Signal channels exist (_hasSignalChannels): rows are driven by
   *    _pendingSignalRows; external queue values are dequeued positionally.
   * B) External-only (no signal channels): rows are driven by _extQueues;
   *    timestamps come from the external timestamp queue.
   */
  private _flush(forceFlush = false): void {
    if (!this._stream) { return; }

    if (this._hasSignalChannels) {
      this._flushSignalDriven(forceFlush);
    } else {
      this._flushExternalOnly(forceFlush);
    }

    if (this._lineBuffer.length > 0) {
      this._stream.write(this._lineBuffer.join('\n') + '\n');
      this._lineBuffer = [];
    }
  }

  /**
   * Mode A: Signal channels exist — rows driven by _pendingSignalRows,
   * external values dequeued positionally.
   */
  private _flushSignalDriven(forceFlush: boolean): void {
    if (this._pendingSignalRows.length === 0) { return; }

    // Determine how many signal rows can be fully paired with external data.
    let writeableCount = this._pendingSignalRows.length;
    if (!forceFlush && this._extraChannelNames.length > 0) {
      let minExtQueueLen = Infinity;
      for (const name of this._extraChannelNames) {
        const queue = this._extQueues.get(name);
        const qLen = queue ? queue.length : 0;
        if (qLen < minExtQueueLen) { minExtQueueLen = qLen; }
      }
      if (minExtQueueLen < Infinity) {
        writeableCount = Math.min(writeableCount, minExtQueueLen);
      }
    }

    for (let ri = 0; ri < writeableCount; ri++) {
      const row = this._pendingSignalRows[ri];
      this._maybeRotateFile();

      let line = String(row.ts);
      for (const v of row.vals) {
        line += ',' + v.toFixed(6);
      }
      // Dequeue one value per external channel (FIFO, positional alignment)
      for (const name of this._extraChannelNames) {
        const queue = this._extQueues.get(name);
        const val = queue && queue.length > 0 ? queue.shift()! : 0;
        line += ',' + val.toFixed(6);
      }
      this._lineBuffer.push(line);
      this._rowsInCurrentFile++;
    }
    // Keep unmatched signal rows for the next flush cycle
    this._pendingSignalRows = this._pendingSignalRows.slice(writeableCount);
  }

  /**
   * Mode B: External-only (no signal channels) — rows driven by _extQueues.
   * Writes as many rows as the shortest external queue allows.
   * When forceFlush=true (at stop time), writes ALL remaining rows up to the
   * longest queue, filling missing channel values with 0 — mirrors the
   * forceFlush behaviour of _flushSignalDriven.
   */
  private _flushExternalOnly(forceFlush = false): void {
    if (this._extraChannelNames.length === 0) { return; }

    // Determine how many rows to write
    let minLen = Infinity;
    let maxLen = 0;
    for (const name of this._extraChannelNames) {
      const queue = this._extQueues.get(name);
      const qLen = queue ? queue.length : 0;
      if (qLen < minLen) { minLen = qLen; }
      if (qLen > maxLen) { maxLen = qLen; }
    }
    if (minLen === Infinity) { minLen = 0; }

    // Normal flush: write only fully-paired rows (all channels have data).
    // Force flush (stop): write up to the longest queue so no data is lost.
    const writeableCount = forceFlush ? maxLen : minLen;
    if (writeableCount === 0) { return; }

    if (forceFlush && maxLen !== minLen) {
      console.log(
        `[DevUniTrace][CsvWriter] forceFlush external-only: minQueue=${minLen}, maxQueue=${maxLen}, ` +
        `channels=${this._extraChannelNames.join(',')}, ` +
        `queueLengths=[${this._extraChannelNames.map(n => this._extQueues.get(n)?.length ?? 0).join(',')}]`
      );
    }

    // Use the first external channel's timestamp queue for row timestamps
    const firstTsQueue = this._extTsQueues.get(this._extraChannelNames[0]);

    for (let ri = 0; ri < writeableCount; ri++) {
      this._maybeRotateFile();

      const ts = firstTsQueue && firstTsQueue.length > 0 ? firstTsQueue.shift()! : 0;
      let line = String(ts);
      // Consume timestamps from other channels (discard — all channels share the same timeline)
      for (let ci = 1; ci < this._extraChannelNames.length; ci++) {
        const otherTsQ = this._extTsQueues.get(this._extraChannelNames[ci]);
        if (otherTsQ && otherTsQ.length > 0) { otherTsQ.shift(); }
      }
      for (const name of this._extraChannelNames) {
        const queue = this._extQueues.get(name);
        const val = queue && queue.length > 0 ? queue.shift()! : 0;
        line += ',' + val.toFixed(6);
      }
      this._lineBuffer.push(line);
      this._rowsInCurrentFile++;
    }
  }

  /** Rotate to a new CSV file if the current one is full */
  private _maybeRotateFile(): void {
    if (this._rowsInCurrentFile >= MAX_ROWS_PER_FILE) {
      if (this._lineBuffer.length > 0 && this._stream) {
        this._stream.write(this._lineBuffer.join('\n') + '\n');
        this._lineBuffer = [];
      }
      this._closeCurrentFile();
      this._fileIndex++;
      this._openNewFile();
    }
  }
}
