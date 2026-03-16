import { SignalParams } from '../IDataSource';

export function generateLine(
  _t: number,
  params: SignalParams
): number {
  return params.value ?? 0;
}
