import { SignalParams } from '../IDataSource';

export function generateAM(
  t: number,
  params: SignalParams
): number {
  const A = params.amplitude ?? 1;
  const fc = params.carrierFreq ?? 100;
  const fm = params.modFreq ?? 10;
  const m = params.modDepth ?? 0.5;
  const offset = params.offset ?? 0;
  return offset + A * (1 + m * Math.sin(2 * Math.PI * fm * t)) * Math.sin(2 * Math.PI * fc * t);
}
