import { SignalParams } from '../IDataSource';

export function generateFM(
  t: number,
  params: SignalParams
): number {
  const A = params.amplitude ?? 1;
  const fc = params.carrierFreq ?? 100;
  const fm = params.modFreq ?? 10;
  const beta = params.modIndex ?? 5;
  const offset = params.offset ?? 0;
  return offset + A * Math.sin(2 * Math.PI * fc * t + beta * Math.sin(2 * Math.PI * fm * t));
}
