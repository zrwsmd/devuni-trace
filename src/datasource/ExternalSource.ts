import { EventEmitter } from 'events';
import { PushDataPayload } from './IDataSource';

/**
 * ExternalSource: receives data pushed by external plugins via the pushData command.
 *
 * Events:
 *   'channel-data' → { channelName: string, timestamps: Float64Array, values: Float64Array }
 *
 * Usage:
 *   const src = new ExternalSource(periodUs);
 *   src.on('channel-data', ({ channelName, timestamps, values }) => { ... });
 *   src.pushData({ 'CH1': [[0, 1.0], [1, 2.0]] });
 */
export interface ChannelDataEvent {
  channelName: string;
  timestamps: Float64Array;
  values: Float64Array;
}

export class ExternalSource extends EventEmitter {
  private _periodUs: number;

  constructor(periodUs: number) {
    super();
    this._periodUs = periodUs;
  }

  get periodUs(): number { return this._periodUs; }

  set periodUs(value: number) { this._periodUs = value; }

  /**
   * Parse incoming push data and emit 'channel-data' events per channel.
   * Data format: { channelName: [[index, value], ...], ... }
   * Timestamp (ms) = index × periodUs / 1000
   */
  pushData(data: PushDataPayload): void {
    if (this._periodUs <= 0) { return; }

    for (const [channelName, points] of Object.entries(data)) {
      if (!points || points.length === 0) { continue; }
      const count = points.length;
      const timestamps = new Float64Array(count);
      const values = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        const [index, value] = points[i];
        timestamps[i] = index * this._periodUs / 1000;
        values[i] = value;
      }
      this.emit('channel-data', { channelName, timestamps, values } as ChannelDataEvent);
    }
  }
}
