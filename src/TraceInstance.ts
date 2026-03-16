import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { TraceConfig, PushDataPayload, DataBatch, DataSourceConfig, SignalChannelConfig, ChannelInstanceConfig, ChannelTree, NEON_COLORS } from './datasource/IDataSource';
import { SignalGenerator } from './datasource/SignalGenerator';
import { ExternalSource, ChannelDataEvent } from './datasource/ExternalSource';
import { CurveManager } from './data/CurveManager';
import { CsvWriter } from './data/CsvWriter';
import { exportSession, importSession, getProcessStartTimeMs } from './data/DataExporter';
import { HistoryLoader, LoadProgress } from './datasource/HistoryLoader';
import { downsampleForViewport, downsampleMultiChannelForViewport } from './data/Downsampler';

const TARGET_POINTS = 2000;
const REFRESH_INTERVAL_MS = 100; // 10fps max

export class TraceInstance {
  readonly traceId: string;
  private _config: TraceConfig;
  private _context: vscode.ExtensionContext;

  private _panel: vscode.WebviewPanel | null = null;
  private _signalGenerator: SignalGenerator | null = null;
  private _dataListener: ((batch: DataBatch) => void) | null = null;
  private _externalSource: ExternalSource | null = null;
  private _externalDataListener: ((evt: ChannelDataEvent) => void) | null = null;
  private _addedExternalChannels: Set<string> = new Set();
  private _channelInstances: ChannelInstanceConfig[] = [];
  private _historyLoader: HistoryLoader = new HistoryLoader();
  private _curveManager: CurveManager;
  private _csvWriter: CsvWriter;
  private _refreshTimer: ReturnType<typeof setInterval> | null = null;
  private _viewport: { tMin: number; tMax: number; width: number } | null = null;
  private _autoScroll = true;
  private _viewSpanMs = 5000;
  private _disposables: vscode.Disposable[] = [];

  private _isRunning = false;
  private _selectedPeriodUs: number = 0;
  private _selectedTaskName: string = '';
  private _disposeCallbacks: (() => void)[] = [];
  private _dataTickCallbacks: ((info: { startIndex: number; count: number }) => void)[] = [];
  private _signalChannelNames: Set<string> = new Set();
  private _signalSyncMode = false;
  private _sendGeneration = 0;
  private _sendScheduled = false;
  private _currentSessionId: string | null = null;
  private _hasCollectedData = false;

  constructor(traceId: string, context: vscode.ExtensionContext, config?: TraceConfig) {
    this.traceId = traceId;
    this._context = context;
    this._config = config ? { ...config } : { name: 'DevUni Trace' };
    this._curveManager = new CurveManager();

    const traceDataDir = path.join(context.extensionPath, 'trace-data');
    fs.mkdirSync(traceDataDir, { recursive: true });
    this._csvWriter = new CsvWriter(traceDataDir);

    // Load channelInstances from config if provided (restore previous state)
    if (this._config.channelInstances && this._config.channelInstances.length > 0) {
      this._channelInstances = this._config.channelInstances.map(ci => ({ ...ci }));
      // Also populate _addedExternalChannels for backward compat
      for (const ci of this._channelInstances) {
        this._addedExternalChannels.add(ci.path);
      }
    }

    this._createPanel();
  }

  get isRunning(): boolean { return this._isRunning; }
  get config(): TraceConfig { return this._config; }

  onDisposed(callback: () => void): void {
    this._disposeCallbacks.push(callback);
  }

  updateConfig(partialConfig: Partial<TraceConfig>): boolean {
    if (this._isRunning) { throw new Error('Cannot update config while running'); }
    if (partialConfig.name !== undefined) { this._config.name = partialConfig.name; }
    if (partialConfig.taskList !== undefined) { this._config.taskList = partialConfig.taskList; }
    if (partialConfig.channelList !== undefined) { this._config.channelList = partialConfig.channelList; }
    if (partialConfig.channelInstances !== undefined) { this._config.channelInstances = partialConfig.channelInstances; }
    if (partialConfig.signalChannels !== undefined) { this._config.signalChannels = partialConfig.signalChannels; }
    if (partialConfig.onStart !== undefined) { this._config.onStart = partialConfig.onStart; }
    if (partialConfig.onStop !== undefined) { this._config.onStop = partialConfig.onStop; }
    if (partialConfig.onChannelList !== undefined) { this._config.onChannelList = partialConfig.onChannelList; }
    if (partialConfig.onSetting !== undefined) { this._config.onSetting = partialConfig.onSetting; }
    if (partialConfig.onClose !== undefined) { this._config.onClose = partialConfig.onClose; }
    this._syncConfigToWebview();
    return true;
  }

  pushData(data: PushDataPayload): void {
    if (!this._isRunning) { return; }
    if (!this._externalSource) { return; }
    this._externalSource.pushData(data);

    // In sync mode, drive the signal generator to match external data
    if (this._signalSyncMode && this._signalGenerator) {
      let extMaxTs = 0;
      for (const channelName of Object.keys(data)) {
        const pairs = data[channelName];
        if (pairs && pairs.length > 0) {
          const lastPair = pairs[pairs.length - 1];
          // pairs are [index, value]; index is the timestamp in ms
          const ts = lastPair[0];
          if (ts > extMaxTs) { extMaxTs = ts; }
        }
      }
      if (extMaxTs > 0) {
        this._signalGenerator.generateUpTo(extMaxTs);
      }
    }
  }

  /**
   * Register a callback that fires synchronously on each signal generator batch.
   * This allows external data sources to push data in lockstep with the signal generator.
   */
  onDataTick(callback: (info: { startIndex: number; count: number }) => void): void {
    this._dataTickCallbacks.push(callback);
  }

  removeDataTickCallback(callback: (info: { startIndex: number; count: number }) => void): void {
    this._dataTickCallbacks = this._dataTickCallbacks.filter(cb => cb !== callback);
  }

  async start(signalConfig?: DataSourceConfig): Promise<void> {
    if (this._isRunning) { return; }

    // Clear all existing data
    this._curveManager.reset();
    this._autoScroll = true;
    this._viewport = null;
    this._isRunning = true;
    this._hasCollectedData = false;

    // Build set of signal generator channel names from the start config
    // so we can exclude them from _channelInstances (the webview sends ALL
    // channels via channel-list-changed, including manually-added signal
    // generator channels that aren't in config.signalChannels).
    const signalChannelNames = new Set<string>(
      (signalConfig?.channels ?? []).map(ch => ch.name)
    );

    // Filter _channelInstances to only true external channels
    // (exclude any channel whose name/path matches a signal generator channel)
    const trueExtInstances = this._channelInstances.filter(
      ci => !signalChannelNames.has(ci.path) && !signalChannelNames.has(ci.name)
    );
    const extChannelPaths = trueExtInstances.map(ci => ci.path);

    // Notify external plugin with task + channel info (function callback)
    if (this._config.onStart) {
      try {
        this._config.onStart({
          channels: extChannelPaths,
          period: this._selectedPeriodUs,
          taskName: this._selectedTaskName,
        });
      } catch (e: any) {
        this._isRunning = false;
        this._postMessage({
          type: 'start-failed',
          error: e?.message ?? String(e),
        });
        return;
      }
    }

    // Clear CurveManager and re-register all channels
    this._curveManager.clear();
    this._signalChannelNames.clear();
    this._signalSyncMode = false;

    // Always start CSV session (creates session dir, meta.json, etc.)
    if (signalConfig) {
      this._csvWriter.startSession(signalConfig, extChannelPaths, trueExtInstances, this.traceId, this._selectedTaskName);
      // Track session ID in memory for export
      this._currentSessionId = this._csvWriter.sessionId;
    }

    // Start signal generator only when there are actual signal channels.
    // In external-only mode (channels=[]), no signal generator is needed —
    // CsvWriter._flushExternalOnly handles writing rows driven by _extQueues.
    const hasSignalChannels = signalConfig && signalConfig.channels.length > 0;
    if (hasSignalChannels) {
      // Determine sync mode: mixed mode if both signal + external channels exist
      this._signalSyncMode = trueExtInstances.length > 0;

      this._signalGenerator = new SignalGenerator('sig-gen-1', signalConfig);
      // Add signal generator channels to CurveManager
      for (const ch of signalConfig.channels) {
        this._curveManager.addChannel(ch.name);
        this._signalChannelNames.add(ch.name);
      }

      this._dataListener = (batch: DataBatch) => {
        const { count, timestamps, values } = batch;
        if (count > 0) { this._hasCollectedData = true; }
        // In non-sync mode, notify data-tick listeners FIRST so external data
        // is pushed in the same event loop tick, before CsvWriter buffers the batch.
        // In sync mode (mixed), skip onDataTick since drive direction is reversed.
        if (!this._signalSyncMode) {
          for (const cb of this._dataTickCallbacks) {
            try { cb({ startIndex: batch.startIndex, count }); } catch (_) {}
          }
        }
        // Append signal data per-channel (both modes need this)
        for (let ch = 0; ch < signalConfig.channels.length; ch++) {
          this._curveManager.appendChannelData(
            signalConfig.channels[ch].name,
            timestamps.subarray(0, count),
            values[ch].subarray(0, count)
          );
        }
        this._csvWriter.appendBatch(batch);
      };
      this._signalGenerator.on('data', this._dataListener);

      // Only start the timer-driven generator in non-sync mode
      if (!this._signalSyncMode) {
        this._signalGenerator.start();
      }
    }

    // Register only true external channels in CurveManager (after signal channels)
    for (const ci of trueExtInstances) {
      this._curveManager.addChannel(ci.path);
    }

    // Create ExternalSource if period is set
    if (this._selectedPeriodUs > 0) {
      this._externalSource = new ExternalSource(this._selectedPeriodUs);
      this._externalDataListener = (evt: ChannelDataEvent) => {
        if (evt.timestamps.length > 0) { this._hasCollectedData = true; }
        this._curveManager.appendChannelData(evt.channelName, evt.timestamps, evt.values);
        // Buffer external data by timestamp in CsvWriter for accurate CSV recording
        this._csvWriter.updateExternalChannel(evt.channelName, evt.timestamps, evt.values);
      };
      this._externalSource.on('channel-data', this._externalDataListener);
    }

    this._startRefreshTimer();
    const channelNames = this._curveManager.curves.map(c => c.name);
    this._postMessage({ type: 'state-change', running: true, channelNames, exportEnabled: false });
  }

  async stop(): Promise<void> {
    if (!this._isRunning) { return; }
    this._isRunning = false;

    // Stop external source (no more data into CurveManager / CsvWriter)
    if (this._externalDataListener && this._externalSource) {
      this._externalSource.off('channel-data', this._externalDataListener);
      this._externalDataListener = null;
    }
    this._externalSource = null;

    // Stop signal generator (no more batches)
    if (this._signalGenerator) {
      if (this._signalGenerator.isRunning) {
        this._signalGenerator.stop();
      }
      if (this._dataListener) {
        this._signalGenerator.off('data', this._dataListener);
        this._dataListener = null;
      }
    }
    this._signalSyncMode = false;

    // Flush remaining CSV data and close stream
    console.log(`[DevUniTrace] stop(): flushing CSV. signalGen=${!!this._signalGenerator}, signalChannels=${this._signalChannelNames.size}`);
    await this._csvWriter.endSession();

    this._stopRefreshTimer();

    // Send final data
    this._sendDownsampledDataAsync();

    // Notify external plugin (function callback)
    if (this._config.onStop) {
      try {
        this._config.onStop();
      } catch (e) {
        console.warn('[DevUniTrace] Failed to notify onStop:', e);
      }
    }

    // Determine if export should be enabled: only when data was actually collected
    const exportEnabled = this._hasCollectedData && this._currentSessionId !== null;
    if (!exportEnabled) {
      // No valid data collected — clear session ID so export is fully disabled
      this._currentSessionId = null;
    }
    this._postMessage({ type: 'state-change', running: false, exportEnabled });
  }

  revealWebview(): void {
    if (this._panel) {
      this._panel.reveal(vscode.ViewColumn.One, false);
    } else {
      // Webview was closed, recreate it
      this._createPanel();
    }
  }

  dispose(): void {
    this._cleanup();
    if (this._panel) {
      this._panel.dispose();
      this._panel = null;
    }
    this._disposeCallbacks.forEach(cb => cb());
  }

  // ── Private methods ──

  private _createPanel(): void {
    const panel = vscode.window.createWebviewPanel(
      'devuniTrace',
      this._config.name,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.file(path.join(this._context.extensionPath, 'dist', 'webview')),
          vscode.Uri.file(path.join(this._context.extensionPath, 'node_modules', 'uplot')),
        ],
      }
    );

    this._panel = panel;
    panel.webview.html = this._getHtmlContent();
    panel.webview.onDidReceiveMessage(
      (msg) => this._handleMessage(msg),
      null,
      this._disposables
    );

    panel.onDidDispose(() => {
      this._cleanup();
      this._panel = null;
      // Notify external plugin that webview was closed
      if (this._config.onClose) {
        try { this._config.onClose(); } catch (_) {}
      }
    });

    // Send initial config after webview is ready
    this._syncConfigToWebview();
  }

  private _cleanup(): void {
    this._stopRefreshTimer();
    if (this._externalDataListener && this._externalSource) {
      this._externalSource.off('channel-data', this._externalDataListener);
      this._externalDataListener = null;
    }
    this._externalSource = null;
    if (this._signalGenerator?.isRunning) {
      this._signalGenerator.stop();
    }
    if (this._dataListener && this._signalGenerator) {
      this._signalGenerator.off('data', this._dataListener);
      this._dataListener = null;
    }
    // Fire-and-forget: _cleanup is synchronous (dispose path), stream flush is best-effort
    if (this._isRunning) {
      this._csvWriter.endSession();
      this._isRunning = false;
    }
    this._disposables.forEach(d => d.dispose());
    this._disposables = [];
  }

  private _handleMessage(msg: any): void {
    switch (msg.type) {
      case 'start':
        this.start(msg.config as DataSourceConfig);
        break;
      case 'stop':
        this.stop();
        break;
      case 'viewport-change':
        this._viewport = { tMin: msg.tMin, tMax: msg.tMax, width: msg.width };
        this._autoScroll = false;
        this._scheduleSend();
        break;
      case 'zoom-change':
        this._viewSpanMs = msg.spanMs;
        if (this._autoScroll) {
          this._scheduleSend();
        }
        break;
      case 'auto-scroll':
        this._autoScroll = msg.enabled;
        if (msg.enabled) {
          this._viewport = null;
          this._scheduleSend();
        } else if (!this._viewport) {
          const curves = this._curveManager.curves;
          if (curves.length > 0 && curves[0].length > 0) {
            const tMax = curves[0].timestamps[curves[0].length - 1];
            const tMin = Math.max(curves[0].timestamps[0], tMax - this._viewSpanMs);
            this._viewport = { tMin, tMax, width: TARGET_POINTS };
          }
        }
        break;
      case 'request-full-update':
        this._scheduleSend();
        break;
      case 'webview-ready':
        this._postMessage({
          type: 'state-change',
          running: this._isRunning,
          exportEnabled: this._hasCollectedData && this._currentSessionId !== null && !this._isRunning,
        });
        this._syncConfigToWebview();
        break;
      case 'select-task':
        this._selectedPeriodUs = msg.periodUs;
        break;
      case 'set-period':
        this._selectedPeriodUs = msg.periodUs;
        this._selectedTaskName = msg.taskName ?? '';
        if (this._externalSource) { this._externalSource.periodUs = msg.periodUs; }
        break;
      case 'channel-list-changed':
        if (msg.channels) {
          const allCi = msg.channels as ChannelInstanceConfig[];
          // Filter out signal generator channels — _channelInstances should only contain external channels.
          // Use signal channel names sent by the webview (covers both preset and manually-added signal channels).
          // Fall back to config.signalChannels for backward compat.
          const sigNames: Set<string> = msg.signalChannelNames
            ? new Set(msg.signalChannelNames as string[])
            : new Set((this._config.signalChannels ?? []).map(sc => sc.name));
          this._channelInstances = allCi.filter(ci => !sigNames.has(ci.name) && !sigNames.has(ci.path));
          // Sync _addedExternalChannels
          this._addedExternalChannels.clear();
          for (const ci of this._channelInstances) {
            this._addedExternalChannels.add(ci.path);
          }
          // Trigger onChannelList callback with ALL channels (signal + external)
          if (this._config.onChannelList) {
            try { this._config.onChannelList(allCi); } catch (_) {}
          }
        }
        break;
      case 'setting-changed':
        if (this._config.onSetting) {
          try {
            this._config.onSetting({
              taskName: msg.taskName ?? '',
              period: msg.period ?? 0,
            });
          } catch (_) {}
        }
        break;
      case 'load-history':
        if (!this._isRunning) {
          this._loadHistory();
        }
        break;
      case 'abort-load':
        this._historyLoader.abort();
        break;
      case 'export-data':
        this._exportData();
        break;
    }
  }

  private async _exportData(): Promise<void> {
    // Use tracked sessionId to locate the correct session directory
    const sessionId = this._currentSessionId;
    if (!sessionId) {
      this._postMessage({ type: 'export-result', success: false, message: 'No session data available' });
      return;
    }
    const traceDataDir = path.join(this._context.extensionPath, 'trace-data');
    const sessionDir = path.join(traceDataDir, sessionId);
    if (!fs.existsSync(sessionDir)) {
      this._postMessage({ type: 'export-result', success: false, message: 'Session directory not found' });
      return;
    }

    // Suggest filename based on session directory name
    const sessionName = sessionId;
    const defaultUri = vscode.Uri.file(path.join(
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? sessionDir,
      `${sessionName}.traceData`
    ));

    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'Trace Data': ['traceData'] },
    });
    if (!saveUri) {
      this._postMessage({ type: 'export-result', success: false, message: 'Export cancelled' });
      return;
    }

    try {
      await exportSession(sessionDir, saveUri.fsPath, (percent) => {
        this._postMessage({ type: 'export-progress', percent });
      });
      this._postMessage({ type: 'export-result', success: true, message: saveUri.fsPath });
    } catch (e: any) {
      this._postMessage({ type: 'export-result', success: false, message: e?.message ?? String(e) });
    }
  }

  private async _loadHistory(): Promise<void> {
    if (this._isRunning || this._historyLoader.isLoading) { return; }

    // Open file picker — select .traceData file (US-4)
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      openLabel: 'Load .traceData',
      filters: { 'Trace Data': ['traceData'] },
    });
    if (!uris || uris.length === 0) { return; }

    const filePath = uris[0].fsPath;

    // Import .traceData archive into trace-data directory
    let dirPath: string;
    try {
      const traceDataDir = path.join(this._context.extensionPath, 'trace-data');
      fs.mkdirSync(traceDataDir, { recursive: true });
      this._postMessage({ type: 'load-progress', progress: { phase: 'reading-meta', filesLoaded: 0, totalFiles: 0, pointsLoaded: 0 } });
      dirPath = await importSession(filePath, traceDataDir);

      // Update imported session's meta.json with current pid, processStartTimeMs, and traceId
      // so it won't be mistakenly deleted by activation cleanup and can be correctly exported.
      const importedMetaPath = path.join(dirPath, 'meta.json');
      try {
        const importedMeta = JSON.parse(await fs.promises.readFile(importedMetaPath, 'utf-8'));
        importedMeta.pid = process.pid;
        importedMeta.processStartTimeMs = getProcessStartTimeMs();
        importedMeta.traceId = this.traceId;
        await fs.promises.writeFile(importedMetaPath, JSON.stringify(importedMeta, null, 2), 'utf-8');
      } catch (metaErr) {
        console.warn('[DevUniTrace] Failed to update imported session meta.json:', metaErr);
      }

      // Clear exportable session — imported data should not be exportable
      this._currentSessionId = null;
    } catch (e: any) {
      this._postMessage({ type: 'load-progress', progress: { phase: 'error', filesLoaded: 0, totalFiles: 0, pointsLoaded: 0, errorMessage: e?.message ?? String(e) } });
      return;
    }

    // Send progress to webview
    const onProgress = (progress: LoadProgress) => {
      this._postMessage({ type: 'load-progress', progress });
    };

    try {
      const meta = await this._historyLoader.loadSession(dirPath, this._curveManager, onProgress);

      // Separate signal channels from external channels based on meta type
      const signalChs: SignalChannelConfig[] = [];
      const extChNames: string[] = [];
      const historyChannelConfigs: ChannelInstanceConfig[] = [];
      for (const ch of meta.channels) {
        if (ch.type === 'signal' && ch.signalType && ch.signalType !== 'external') {
          signalChs.push({
            id: ch.id,
            name: ch.name,
            signalType: ch.signalType as any,
            params: ch.params ?? {},
            color: ch.color,
          });
        } else {
          extChNames.push(ch.name);
        }
        // Build ChannelInstanceConfig from meta for all channels (for webview rendering)
        historyChannelConfigs.push({
          path: ch.path ?? ch.name,
          name: ch.name,
          color: ch.color ?? NEON_COLORS[historyChannelConfigs.length % NEON_COLORS.length],
          lineStyle: ch.lineStyle ?? 'line',
          criticalUpper: ch.criticalUpper ?? null,
          criticalUpperColor: ch.criticalUpperColor ?? '#ff4444',
          criticalLower: ch.criticalLower ?? null,
          criticalLowerColor: ch.criticalLowerColor ?? '#4444ff',
          alarmEnabled: ch.alarmEnabled ?? false,
          dataType: ch.dataType,
        });
      }

      // Restore _channelInstances from history (external channels only —
      // signal channels are managed separately via config.signalChannels)
      const signalNameSet = new Set(signalChs.map(sc => sc.name));
      this._channelInstances = historyChannelConfigs.filter(ci => !signalNameSet.has(ci.name));

      // Update config from meta (taskName + period, channel names, signal channels)
      this.updateConfig({
        taskList: [{ taskName: meta.taskName, period: meta.period }],
        channelList: extChNames.map((name): ChannelTree => ({ id: name, type: 'variable' })),
        signalChannels: signalChs.length > 0 ? signalChs : undefined,
      });

      // Set period + task name and notify webview
      this._selectedPeriodUs = meta.period;
      this._selectedTaskName = meta.taskName;

      // Disable auto-scroll for static browsing
      this._autoScroll = false;

      // Notify webview to init charts FIRST (must happen before data-update)
      // Include channel configs so webview can restore colors/lineStyles/criticalLines
      const channelNames = this._curveManager.curves.map(c => c.name);
      this._postMessage({
        type: 'state-change',
        running: false,
        channelNames,
        historyLoaded: true,
        channelConfigs: historyChannelConfigs,
        exportEnabled: false,
      });

      // Then send data to webview for display
      this._sendDownsampledDataAsync();

    } catch (e: any) {
      // Error already reported via onProgress with phase='error'
      console.warn('[DevUniTrace] Failed to load history:', e.message);
    }
  }

  private _syncConfigToWebview(): void {
    this._postMessage({
      type: 'config-updated',
      config: {
        name: this._config.name,
        taskList: this._config.taskList ?? null,
        channelTree: this._config.channelList ?? null,
        channelInstances: this._channelInstances.length > 0 ? this._channelInstances : null,
        signalChannels: this._config.signalChannels ?? null,
      },
    });
  }

  private _startRefreshTimer(): void {
    this._stopRefreshTimer();
    this._refreshTimer = setInterval(() => {
      if (this._curveManager.dirty) {
        this._curveManager.clearDirty();
        this._scheduleSend();
      }
    }, REFRESH_INTERVAL_MS);
  }

  private _stopRefreshTimer(): void {
    if (this._refreshTimer) {
      clearInterval(this._refreshTimer);
      this._refreshTimer = null;
    }
  }

  /** Schedule one async downsampled send. Merges multiple triggers into one. */
  private _scheduleSend(): void {
    if (this._sendScheduled) { return; }
    this._sendScheduled = true;
    setImmediate(() => {
      this._sendScheduled = false;
      this._sendDownsampledDataAsync();
    });
  }

  private async _sendDownsampledDataAsync(): Promise<void> {
    const gen = ++this._sendGeneration;
    const curves = this._curveManager.curves;
    if (curves.length === 0) { return; }

    // Compute global time bounds across ALL curves (handles mixed sources)
    let globalTMin = Infinity;
    let globalTMax = -Infinity;
    let maxLength = 0;
    for (const curve of curves) {
      if (curve.length === 0) { continue; }
      const cMin = curve.timestamps[0];
      const cMax = curve.timestamps[curve.length - 1];
      if (cMin < globalTMin) { globalTMin = cMin; }
      if (cMax > globalTMax) { globalTMax = cMax; }
      if (curve.length > maxLength) { maxLength = curve.length; }
    }
    if (maxLength === 0) { return; }

    let tMin: number;
    let tMax: number;
    let width = TARGET_POINTS;

    if (this._autoScroll) {
      tMax = globalTMax;
      tMin = Math.max(globalTMin, tMax - this._viewSpanMs);
    } else if (!this._viewport) {
      tMin = globalTMin;
      tMax = globalTMax;
    } else {
      tMin = Math.max(0, this._viewport.tMin);
      tMax = this._viewport.tMax;
      width = this._viewport.width || TARGET_POINTS;
    }

    const targetPoints = Math.min(width, TARGET_POINTS);

    // Group signal generator curves for uniform-stride multi-channel downsampling
    // so they share the same output timestamps (prevents waveform distortion).
    // Independent/external channels use per-channel LTTB for best visual fidelity.
    const series: Array<{ name: string; timestamps: number[] | Float64Array; values: number[] | Float64Array }> = new Array(curves.length);
    const overviewSeries: Array<{ timestamps: number[] | Float64Array; values: number[] | Float64Array }> = new Array(curves.length);
    const overviewPoints = Math.min(500, maxLength);

    const processed = new Set<number>();

    // Collect signal generator channel indices
    const sigGroup: number[] = [];
    for (let i = 0; i < curves.length; i++) {
      if (this._signalChannelNames.has(curves[i].name)) {
        sigGroup.push(i);
      }
    }

    // Multi-channel uniform-stride downsample for signal generator group
    if (sigGroup.length > 1) {
      const refIdx = sigGroup[0];
      const allValues = sigGroup.map(idx => curves[idx].values);
      const refLen = curves[refIdx].length;
      if (refLen > 0) {
        const mc = downsampleMultiChannelForViewport(
          curves[refIdx].timestamps, allValues, refLen, tMin, tMax, targetPoints
        );
        const mcOv = downsampleMultiChannelForViewport(
          curves[refIdx].timestamps, allValues, refLen, globalTMin, globalTMax, overviewPoints
        );
        for (let g = 0; g < sigGroup.length; g++) {
          const idx = sigGroup[g];
          processed.add(idx);
          series[idx] = { name: curves[idx].name, timestamps: mc.timestamps, values: mc.values[g] };
          overviewSeries[idx] = { timestamps: mcOv.timestamps, values: mcOv.values[g] };
        }
      }
      // Yield event loop
      await new Promise<void>(r => setImmediate(r));
      if (gen !== this._sendGeneration) { return; }
    }

    // Remaining channels (single signal channel or external) — per-channel LTTB
    let yieldCounter = 0;
    for (let i = 0; i < curves.length; i++) {
      if (processed.has(i)) { continue; }
      processed.add(i);
      const result = downsampleForViewport(
        curves[i].timestamps, curves[i].values, curves[i].length, tMin, tMax, targetPoints
      );
      series[i] = { name: curves[i].name, timestamps: result.timestamps, values: result.values };
      const ov = downsampleForViewport(
        curves[i].timestamps, curves[i].values, curves[i].length, globalTMin, globalTMax, overviewPoints
      );
      overviewSeries[i] = { timestamps: ov.timestamps, values: ov.values };

      yieldCounter++;
      if (yieldCounter % 2 === 0) {
        await new Promise<void>(r => setImmediate(r));
        if (gen !== this._sendGeneration) { return; }
      }
    }

    this._postMessage({
      type: 'data-update',
      series,
      overviewSeries,
      totalPoints: maxLength,
      tMin,
      tMax,
      globalTMax,
      autoScroll: this._autoScroll,
    });
  }

  private _postMessage(msg: any): void {
    if (this._panel) {
      this._panel.webview.postMessage(msg);
    }
  }

  private _getHtmlContent(): string {
    if (!this._panel) { return ''; }
    const webview = this._panel.webview;

    const scriptUri = webview.asWebviewUri(
      vscode.Uri.file(path.join(this._context.extensionPath, 'dist', 'webview', 'main.js'))
    );

    const uplotCssUri = webview.asWebviewUri(
      vscode.Uri.file(path.join(this._context.extensionPath, 'node_modules', 'uplot', 'dist', 'uPlot.min.css'))
    );

    const uplotJsUri = webview.asWebviewUri(
      vscode.Uri.file(path.join(this._context.extensionPath, 'node_modules', 'uplot', 'dist', 'uPlot.iife.min.js'))
    );

    const nonce = getNonce();

    return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
  <link rel="stylesheet" href="${uplotCssUri}">
  <title>${this._config.name}</title>
  <style>
    :root {
      --bg-primary: #1a1a2e;
      --bg-secondary: #16213e;
      --bg-panel: #0f3460;
      --grid-color: #1a3a5c;
      --grid-color-major: #2a5a8c;
      --text-primary: #e0e0e0;
      --text-secondary: #a0a0a0;
      --accent: #00d4ff;
      --accent-dim: #007a99;
      --border: #2a4a6c;
      --danger: #ff4444;
      --success: #00cc66;
    }

    * { margin: 0; padding: 0; box-sizing: border-box; }

    body {
      font-family: 'Consolas', 'Courier New', monospace;
      background: var(--bg-primary);
      color: var(--text-primary);
      overflow: hidden;
      height: 100vh;
      display: flex;
      flex-direction: column;
    }

    /* ===== Top toolbar ===== */
    .top-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 12px;
      background: var(--bg-secondary);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
      font-size: 12px;
    }
    .top-bar .status-indicator {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .status-dot {
      width: 8px; height: 8px;
      border-radius: 50%;
      background: var(--text-secondary);
    }
    .status-dot.running { background: var(--success); animation: pulse 1.5s infinite; }
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.4; }
    }
    .top-bar .info-item {
      color: var(--text-secondary);
    }
    .top-bar .info-item span {
      color: var(--accent);
    }
    .top-bar .spacer { flex: 1; }

    .btn {
      padding: 4px 12px;
      border: 1px solid var(--border);
      border-radius: 3px;
      background: var(--bg-secondary);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 12px;
      cursor: pointer;
      transition: all 0.15s;
    }
    .btn:hover { border-color: var(--accent); color: var(--accent); }
    .btn.btn-danger { border-color: var(--danger); color: var(--danger); }
    .btn.btn-danger:hover { background: var(--danger); color: white; }
    .btn.btn-primary { background: var(--accent-dim); border-color: var(--accent); color: white; }
    .btn.btn-primary:hover { background: var(--accent); }
    .btn:disabled { opacity: 0.4; cursor: not-allowed; }
    .btn-sm { padding: 2px 8px; font-size: 11px; }

    /* ===== Main content: left-right layout ===== */
    .main-content {
      flex: 1;
      display: flex;
      flex-direction: row;
      overflow: hidden;
    }

    /* ===== Right-side Signal Generator Panel ===== */
    .panel-toggle {
      display: flex;
      align-items: center;
      justify-content: center;
      writing-mode: vertical-rl;
      text-orientation: mixed;
      padding: 12px 4px;
      background: var(--bg-secondary);
      border-left: 1px solid var(--border);
      cursor: pointer;
      user-select: none;
      flex-shrink: 0;
      font-size: 12px;
      color: var(--text-secondary);
      transition: color 0.15s;
      gap: 6px;
      width: 24px;
    }
    .panel-toggle:hover { color: var(--text-primary); }
    .panel-toggle .arrow {
      display: inline-block;
      transition: transform 0.2s;
      font-size: 10px;
      writing-mode: horizontal-tb;
    }
    .panel-toggle .arrow.open { transform: rotate(180deg); }
    .panel-toggle .panel-title {
      font-weight: bold;
      color: var(--accent);
      text-transform: uppercase;
      letter-spacing: 1px;
      font-size: 11px;
    }

    .ds-panel {
      background: var(--bg-secondary);
      border-left: 1px solid var(--border);
      overflow: hidden;
      transition: width 0.3s ease;
      flex-shrink: 0;
      width: 320px;
    }
    .ds-panel.collapsed { width: 0 !important; border-left: none; }
    .ds-panel-inner {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
      height: 100%;
      width: 320px;
    }

    .ds-col {
      min-width: 0;
    }
    .ds-col h4 {
      font-size: 11px;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 8px;
      letter-spacing: 1px;
    }

    .ds-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .ds-row label {
      width: 90px;
      font-size: 11px;
      color: var(--text-secondary);
      text-align: right;
      flex-shrink: 0;
    }
    .ds-row select, .ds-row input {
      background: var(--bg-primary);
      border: 1px solid var(--border);
      color: var(--text-primary);
      padding: 3px 6px;
      font-family: inherit;
      font-size: 11px;
      border-radius: 3px;
      outline: none;
    }
    .ds-row select:focus, .ds-row input:focus {
      border-color: var(--accent);
    }
    .ds-row select.has-unavailable-task {
      border-color: #ff9900;
      color: #ff9900;
    }
    option.unavailable-task {
      color: #ff9900;
      font-style: italic;
    }
    .ds-row input[type="number"] { width: 80px; }

    .channel-item {
      background: var(--bg-primary);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 8px;
      margin-bottom: 6px;
    }
    .channel-item .channel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
    }
    .channel-item .channel-header span {
      font-size: 12px;
      font-weight: bold;
    }
    .channel-item .channel-header .color-dot {
      width: 10px; height: 10px;
      border-radius: 50%;
      display: inline-block;
      margin-right: 4px;
    }

    /* ===== Oscilloscope area ===== */
    .scope-area {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      min-width: 0;
    }

    .scope-main {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow-y: auto;
      overflow-x: hidden;
      position: relative;
    }

    .subplot {
      flex-shrink: 0;
      position: relative;
      border-bottom: 1px solid var(--border);
      background: var(--bg-primary);
      min-height: 80px;
    }
    .subplot .subplot-chart {
      width: 100%;
      height: 100%;
    }
    .subplot .subplot-label {
      position: absolute;
      top: 4px;
      left: 8px;
      z-index: 10;
      font-size: 11px;
      font-weight: bold;
      padding: 1px 6px;
      border-radius: 3px;
      background: rgba(15, 20, 40, 0.7);
      pointer-events: none;
    }

    .scope-overview {
      height: 50px;
      background: var(--bg-secondary);
      border-top: 1px solid var(--border);
      flex-shrink: 0;
    }
    #overview-container {
      width: 100%;
      height: 100%;
    }

    /* ===== Tooltip ===== */
    .scope-tooltip {
      position: absolute;
      z-index: 100;
      pointer-events: none;
      background: rgba(15, 20, 40, 0.92);
      border: 1px solid var(--accent-dim);
      border-radius: 4px;
      padding: 6px 10px;
      font-size: 11px;
      line-height: 1.6;
      white-space: nowrap;
      display: none;
      box-shadow: 0 2px 8px rgba(0,0,0,0.5);
    }
    .scope-tooltip .tt-time {
      color: var(--accent);
      font-weight: bold;
      margin-bottom: 2px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 3px;
    }
    .scope-tooltip .tt-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .scope-tooltip .tt-dot {
      width: 8px; height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .scope-tooltip .tt-name {
      color: var(--text-secondary);
      min-width: 40px;
    }
    .scope-tooltip .tt-val {
      color: var(--text-primary);
      font-weight: bold;
    }

    /* ===== Curve Groups ===== */
    .group-section {
      margin-bottom: 8px;
    }
    .group-section h4 {
      font-size: 11px;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 6px;
      letter-spacing: 1px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .group-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 4px;
    }
    .group-bar .btn { flex-shrink: 0; }

    .group-container {
      border: 1.5px solid var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      margin-bottom: 6px;
      min-height: 32px;
      transition: border-color 0.15s, background 0.15s;
      position: relative;
    }
    .group-container.drag-over {
      border-color: var(--accent);
      background: rgba(0, 212, 255, 0.06);
    }
    .group-container .group-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 4px;
      gap: 6px;
    }
    .group-container .group-header .group-name {
      font-size: 12px;
      font-weight: bold;
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .group-container .group-header .group-color-dot {
      width: 10px; height: 10px;
      border-radius: 3px;
      display: inline-block;
      flex-shrink: 0;
    }
    .group-container .group-header .group-actions {
      display: flex;
      gap: 4px;
      align-items: center;
    }
    .group-container .group-channels {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      min-height: 24px;
      padding: 2px 0;
    }
    .group-container .group-channels:empty::after {
      content: 'Drag channels here';
      color: var(--text-secondary);
      font-size: 10px;
      font-style: italic;
      opacity: 0.6;
    }

    .channel-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 11px;
      font-weight: bold;
      cursor: grab;
      user-select: none;
      border: 1px solid transparent;
      transition: border-color 0.15s, opacity 0.15s;
    }
    .channel-chip:hover {
      border-color: var(--text-secondary);
    }
    .channel-chip.dragging {
      opacity: 0.4;
    }
    .channel-chip .chip-dot {
      width: 8px; height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .channel-chip .chip-remove {
      cursor: pointer;
      font-size: 13px;
      line-height: 1;
      opacity: 0.5;
      margin-left: 2px;
    }
    .channel-chip .chip-remove:hover {
      opacity: 1;
      color: var(--danger);
    }

    .ungrouped-area {
      border: 1.5px dashed var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      margin-bottom: 6px;
      min-height: 32px;
    }
    .ungrouped-area.drag-over {
      border-color: var(--accent);
      background: rgba(0, 212, 255, 0.06);
    }
    .ungrouped-area .ungrouped-label {
      font-size: 10px;
      color: var(--text-secondary);
      margin-bottom: 4px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .ungrouped-area .group-channels {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      min-height: 24px;
    }

    .group-name-input {
      background: var(--bg-primary);
      border: 1px solid var(--accent);
      color: var(--text-primary);
      font-family: inherit;
      font-size: 11px;
      font-weight: bold;
      padding: 1px 4px;
      border-radius: 3px;
      outline: none;
      width: 80px;
    }

    /* Context menu */
    .chip-context-menu {
      position: fixed;
      z-index: 9999;
      background: var(--bg-secondary);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 0;
      min-width: 150px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.5);
      font-size: 12px;
    }
    .chip-context-menu .ctx-item {
      padding: 5px 14px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      color: var(--text-primary);
    }
    .chip-context-menu .ctx-item:hover {
      background: rgba(0, 212, 255, 0.12);
    }
    .chip-context-menu .ctx-sep {
      height: 1px;
      background: var(--border);
      margin: 3px 0;
    }
    .chip-context-menu .ctx-item .ctx-dot {
      width: 8px; height: 8px;
      border-radius: 3px;
      flex-shrink: 0;
    }

    /* Visibility toggle on chip */
    .channel-chip .chip-eye {
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      opacity: 0.7;
      margin-left: 1px;
    }
    .channel-chip .chip-eye:hover {
      opacity: 1;
    }
    .channel-chip.hidden-curve {
      opacity: 0.35;
      text-decoration: line-through;
    }

    /* ===== External channel checkboxes ===== */
    .ext-ch-item {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 3px 0;
      font-size: 11px;
    }
    .ext-ch-item input[type="checkbox"] {
      accent-color: var(--accent);
    }
    .ext-ch-item label {
      color: var(--text-primary);
      width: auto;
      text-align: left;
      cursor: pointer;
    }

    /* ===== Popup overlay & dialog ===== */
    .popup-overlay {
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0,0,0,0.55);
      z-index: 9999;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .popup-dialog {
      background: var(--bg-secondary);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 8px 32px rgba(0,0,0,0.5);
      color: var(--text-primary);
    }

    /* ===== Validation error banner ===== */
    .config-error-banner {
      background: rgba(255, 68, 68, 0.15);
      border: 1px solid var(--danger);
      border-radius: 4px;
      padding: 6px 10px;
      font-size: 11px;
      color: var(--danger);
      margin-bottom: 8px;
      display: none;
    }
  </style>
</head>
<body>
  <!-- Top toolbar: status + controls + info -->
  <div class="top-bar">
    <div class="status-indicator">
      <div class="status-dot" id="status-dot"></div>
      <span id="status-text">Stopped</span>
    </div>
    <button class="btn btn-primary btn-sm" id="start-btn">&#9654; Start</button>
    <button class="btn btn-danger btn-sm" id="stop-btn" disabled>&#9632; Stop</button>
    <button class="btn btn-sm" id="load-history-btn" title="Load historical session data">&#128193; Load History</button>
    <button class="btn btn-sm" id="export-data-btn" title="Export collected data" disabled>&#128190; Export Data</button>
    <div id="export-progress-wrap" style="display:none;align-items:center;gap:6px;">
      <div style="width:120px;height:8px;background:#1a3a5c;border-radius:4px;overflow:hidden;">
        <div id="export-progress-bar" style="width:0%;height:100%;background:var(--accent);transition:width 0.2s;"></div>
      </div>
      <span id="export-progress-text" style="font-size:10px;color:var(--text-secondary);">0%</span>
    </div>
    <div class="spacer"></div>
    <div class="info-item">Points: <span id="info-points">0</span></div>
    <div class="info-item">Time: <span id="info-time">0.000s</span></div>
    <div class="info-item">Rate: <span id="info-rate">-</span></div>
    <label style="cursor:pointer;display:flex;align-items:center;gap:4px;font-size:11px;">
      <input type="checkbox" id="auto-scroll-check" checked> Auto-scroll
    </label>
    <button class="btn btn-sm" id="reset-zoom-btn" title="Reset X &amp; Y zoom to default">&#8634; Reset Zoom</button>
  </div>

  <!-- Main content: left = oscilloscope, right = signal generator -->
  <div class="main-content">
    <!-- Oscilloscope area (left) -->
    <div class="scope-area">
      <div class="scope-main" id="subplots-container">
        <!-- subplots created dynamically by JS -->
      </div>
      <div class="scope-tooltip" id="scope-tooltip"></div>
      <div class="scope-overview">
        <div id="overview-container"></div>
      </div>
    </div>

    <!-- Toggle button (vertical tab) -->
    <div class="panel-toggle" id="panel-toggle">
      <span class="arrow open" id="panel-arrow">&#9664;</span>
      <span class="panel-title">Signal Generator</span>
      <span style="color:var(--text-secondary);font-size:10px;" id="panel-summary"></span>
    </div>

    <!-- Signal generator panel (right) -->
    <div class="ds-panel" id="ds-panel">
      <div class="ds-panel-inner">
        <div class="config-error-banner" id="config-error-banner"></div>
        <div class="ds-col">
          <h4>Settings</h4>
          <div class="ds-row">
            <label>Task</label>
            <select id="task-select">
            </select>
          </div>
        </div>
        <div class="ds-col" id="ext-channels-section" style="display:none;">
          <h4>External Channels</h4>
          <div id="ext-channel-list" style="overflow-y:auto;max-height:160px;"></div>
        </div>
        <div class="ds-col" style="flex:1;">
          <h4>Signal Generator <button class="btn btn-sm" id="add-channel-btn" style="margin-left:8px;">+ Add</button></h4>
          <div id="channel-list" style="overflow-y:auto;flex:1;"></div>
        </div>
        <div class="group-section">
          <h4>Curve Groups <button class="btn btn-sm" id="create-group-btn" style="margin-left:8px;">+ Group</button></h4>
          <div id="group-list"></div>
        </div>
      </div>
    </div>
  </div>

  <script nonce="${nonce}" src="${uplotJsUri}"></script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  let text = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}
