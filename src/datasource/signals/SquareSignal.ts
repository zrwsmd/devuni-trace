import { SignalParams } from '../IDataSource';

export function generateSquare(
  t: number,
  params: SignalParams
): number {
  const A = params.amplitude ?? 1;
  const f = params.frequency ?? 1;
  const duty = params.duty ?? 0.5;
  const offset = params.offset ?? 0;
  const phase = (t * f) % 1;
  return offset + (phase < duty ? A : -A);
}
