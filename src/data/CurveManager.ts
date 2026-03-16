import { DataBatch, DataSourceConfig } from '../datasource/IDataSource';

const INITIAL_CAPACITY = 1_000_000;
const GROWTH_FACTOR = 2;

export interface CurveStore {
  name: string;
  timestamps: Float64Array;
  values: Float64Array;
  length: number;
  capacity: number;
}

export class CurveManager {
  private _curves: CurveStore[] = [];
  private _dirty = false;

  get curves(): ReadonlyArray<CurveStore> {
    return this._curves;
  }

  get dirty(): boolean {
    return this._dirty;
  }

  clearDirty(): void {
    this._dirty = false;
  }

  get totalPoints(): number {
    return this._curves.length > 0 ? this._curves[0].length : 0;
  }

  initialize(config: DataSourceConfig): void {
    this._curves = config.channels.map((ch) => ({
      name: ch.name,
      timestamps: new Float64Array(INITIAL_CAPACITY),
      values: new Float64Array(INITIAL_CAPACITY),
      length: 0,
      capacity: INITIAL_CAPACITY,
    }));
    this._dirty = false;
  }

  appendBatch(batch: DataBatch): void {
    const { count, timestamps, values } = batch;

    for (let ch = 0; ch < this._curves.length; ch++) {
      const curve = this._curves[ch];
      const needed = curve.length + count;

      if (needed > curve.capacity) {
        this._grow(curve, needed);
      }

      curve.timestamps.set(timestamps, curve.length);
      curve.values.set(values[ch], curve.length);
      curve.length += count;
    }

    this._dirty = true;
  }

  addChannel(name: string): number {
    const idx = this._curves.length;
    this._curves.push({
      name,
      timestamps: new Float64Array(INITIAL_CAPACITY),
      values: new Float64Array(INITIAL_CAPACITY),
      length: 0,
      capacity: INITIAL_CAPACITY,
    });
    return idx;
  }

  removeChannel(name: string): void {
    this._curves = this._curves.filter(c => c.name !== name);
  }

  appendChannelData(channelName: string, timestamps: Float64Array, values: Float64Array): void {
    const curve = this._curves.find(c => c.name === channelName);
    if (!curve) { return; }
    const count = timestamps.length;
    const needed = curve.length + count;
    if (needed > curve.capacity) { this._grow(curve, needed); }
    curve.timestamps.set(timestamps, curve.length);
    curve.values.set(values, curve.length);
    curve.length += count;
    this._dirty = true;
  }

  reset(): void {
    for (const curve of this._curves) {
      curve.length = 0;
    }
    this._dirty = true;
  }

  clear(): void {
    this._curves = [];
    this._dirty = true;
  }

  private _grow(curve: CurveStore, minCapacity: number): void {
    let newCapacity = curve.capacity;
    while (newCapacity < minCapacity) {
      newCapacity *= GROWTH_FACTOR;
    }

    const newTimestamps = new Float64Array(newCapacity);
    newTimestamps.set(curve.timestamps.subarray(0, curve.length));
    curve.timestamps = newTimestamps;

    const newValues = new Float64Array(newCapacity);
    newValues.set(curve.values.subarray(0, curve.length));
    curve.values = newValues;

    curve.capacity = newCapacity;
  }
}
