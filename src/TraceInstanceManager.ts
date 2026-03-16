import * as vscode from 'vscode';
import { TraceConfig, PushDataPayload } from './datasource/IDataSource';
import { TraceInstance } from './TraceInstance';

export class TraceInstanceManager {
  private _instances = new Map<string, TraceInstance>();
  private _nextId = 0;

  createInstance(context: vscode.ExtensionContext, config?: TraceConfig): string {
    const traceId = `trace-${Date.now()}-${this._nextId++}`;
    const instance = new TraceInstance(traceId, context, config);

    instance.onDisposed(() => {
      this._onInstanceDisposed(traceId, instance.config);
    });

    this._instances.set(traceId, instance);
    return traceId;
  }

  getInstance(traceId: string): TraceInstance | undefined {
    return this._instances.get(traceId);
  }

  updateConfig(traceId: string, config: Partial<TraceConfig>): boolean {
    const instance = this._instances.get(traceId);
    if (!instance) { throw new Error(`Trace instance ${traceId} not found`); }
    if (instance.isRunning) { throw new Error('Cannot update config while running'); }
    return instance.updateConfig(config);
  }

  pushData(traceId: string, data: PushDataPayload): void {
    const instance = this._instances.get(traceId);
    if (!instance) { throw new Error(`Trace instance ${traceId} not found`); }
    instance.pushData(data);
  }

  async stopTrace(traceId: string): Promise<void> {
    const instance = this._instances.get(traceId);
    if (!instance) { return; }
    await instance.stop();
  }

  revealWebview(traceId: string): void {
    const instance = this._instances.get(traceId);
    if (!instance) { return; }
    instance.revealWebview();
  }

  destroyInstance(traceId: string): void {
    const instance = this._instances.get(traceId);
    if (!instance) { return; }
    instance.dispose();
    // Note: _onInstanceDisposed is called via the onDisposed callback set in createInstance,
    // which already deletes from _instances and calls onStop.
  }

  private _onInstanceDisposed(traceId: string, config: TraceConfig): void {
    if (config.onStop) {
      try {
        config.onStop();
      } catch (e) {
        console.warn(`[DevUniTrace] Failed to notify onStop for disposed trace ${traceId}:`, e);
      }
    }
    this._instances.delete(traceId);
  }

  disposeAll(): void {
    for (const [, instance] of this._instances) {
      instance.dispose();
    }
    this._instances.clear();
  }
}
