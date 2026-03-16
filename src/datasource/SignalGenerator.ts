import { EventEmitter } from 'events';
import { IDataSource, DataSourceConfig, DataBatch, ChannelConfig, SignalType } from './IDataSource';
import { generateSine } from './signals/SineSignal';
import { generateLine } from './signals/LineSignal';
import { generateSquare } from './signals/SquareSignal';
import { generateSawtooth } from './signals/SawtoothSignal';
import { generateAM } from './signals/AMSignal';
import { generateFM } from './signals/FMSignal';

const signalGenerators: Record<SignalType, (t: number, params: any) => number> = {
  sine: generateSine,
  line: generateLine,
  square: generateSquare,
  sawtooth: generateSawtooth,
  am: generateAM,
  fm: generateFM,
};

export class SignalGenerator extends EventEmitter implements IDataSource {
  readonly id: string;
  private _config: DataSourceConfig;
  private _isRunning = false;
  private _timer: ReturnType<typeof setInterval> | null = null;
  private _sampleIndex = 0;

  // Generate data in batches for efficiency
  private readonly BATCH_INTERVAL_MS = 100; // generate a batch every 100ms

  constructor(id: string, config: DataSourceConfig) {
    super();
    this.id = id;
    this._config = { ...config, channels: [...config.channels] };
  }

  get config(): DataSourceConfig {
    return this._config;
  }

  get isRunning(): boolean {
    return this._isRunning;
  }

  updateConfig(config: DataSourceConfig): void {
    if (this._isRunning) {
      throw new Error('Cannot update config while running');
    }
    this._config = { ...config, channels: [...config.channels] };
  }

  start(): void {
    if (this._isRunning) { return; }
    this._isRunning = true;
    this._sampleIndex = 0;

    const samplesPerBatch = Math.max(
      1,
      Math.round(this._config.sampleRateHz * this.BATCH_INTERVAL_MS / 1000)
    );

    this._timer = setInterval(() => {
      this._generateBatch(samplesPerBatch);
    }, this.BATCH_INTERVAL_MS);

    this.emit('state-change', true);
  }

  stop(): void {
    if (!this._isRunning) { return; }
    this._isRunning = false;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this.emit('state-change', false);
  }

  /**
   * Generate data up to the specified timestamp (passive mode).
   * Called by TraceInstance.pushData() in mixed mode to keep signal
   * generator in sync with external channels.
   */
  generateUpTo(targetTimeMs: number): void {
    const { sampleRateHz } = this._config;
    const targetIndex = Math.floor(targetTimeMs * sampleRateHz / 1000) + 1;
    const count = targetIndex - this._sampleIndex;
    if (count <= 0) { return; }
    this._generateBatch(count);
  }

  /** Current time in ms that has been generated up to (for debugging) */
  get currentTimeMs(): number {
    return this._sampleIndex * (1000 / this._config.sampleRateHz);
  }

  private _generateBatch(count: number): void {
    const { sampleRateHz, channels } = this._config;
    const dt = 1.0 / sampleRateHz; // seconds per sample

    const timestamps = new Float64Array(count);
    const values: Float64Array[] = channels.map(() => new Float64Array(count));

    for (let i = 0; i < count; i++) {
      const sampleIdx = this._sampleIndex + i;
      const tSec = sampleIdx * dt; // time in seconds for signal formula
      const tMs = sampleIdx * (1000 / sampleRateHz); // timestamp in ms, starting from 0

      timestamps[i] = tMs;

      for (let ch = 0; ch < channels.length; ch++) {
        const channel = channels[ch];
        const gen = signalGenerators[channel.signalType];
        values[ch][i] = gen(tSec, channel.params);
      }
    }

    const batch: DataBatch = {
      startIndex: this._sampleIndex,
      count,
      timestamps,
      values,
    };

    this._sampleIndex += count;
    this.emit('data', batch);
  }
}
