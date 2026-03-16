import { SignalParams } from '../IDataSource';

export function generateSawtooth(
  t: number,
  params: SignalParams
): number {
  const A = params.amplitude ?? 1;
  const f = params.frequency ?? 1;
  const offset = params.offset ?? 0;
  const phase = (t * f) % 1;
  return offset + A * (2 * phase - 1);
}
