import { SignalParams } from '../IDataSource';

export function generateSine(
  t: number,
  params: SignalParams
): number {
  const A = params.amplitude ?? 1;
  const f = params.frequency ?? 1;
  const phi = params.phase ?? 0;
  const offset = params.offset ?? 0;
  return offset + A * Math.sin(2 * Math.PI * f * t + phi);
}
