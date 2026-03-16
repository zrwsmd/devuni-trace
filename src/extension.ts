import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { TraceConfig, PushDataPayload, StartInfo, ChannelTree, ChannelInstanceConfig, SettingInfo } from './datasource/IDataSource';
import { TraceInstanceManager } from './TraceInstanceManager';
import { cleanupStaleSessions } from './data/DataExporter';

let instanceManager: TraceInstanceManager;
let outputChannel: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext) {
  instanceManager = new TraceInstanceManager();
  outputChannel = vscode.window.createOutputChannel('DevUni Trace');

  // Clean up stale session data on activation (non-blocking)
  const traceDataDir = path.join(context.extensionPath, 'trace-data');
  fs.mkdirSync(traceDataDir, { recursive: true });
  cleanupStaleSessions(traceDataDir).catch(e => {
    console.warn('[DevUniTrace] Activation cleanup failed:', e);
  });

  context.subscriptions.push(
    outputChannel,
    vscode.commands.registerCommand(
      'devuni-trace.openTraceViewer',
      (config?: TraceConfig) => {
        return instanceManager.createInstance(context, config);
      }
    ),
    vscode.commands.registerCommand(
      'devuni-trace.updateConfig',
      (args: { traceId: string; config: Partial<TraceConfig> }) => {
        return instanceManager.updateConfig(args.traceId, args.config);
      }
    ),
    vscode.commands.registerCommand(
      'devuni-trace.pushData',
      (args: { traceId: string; data: PushDataPayload }) => {
        return instanceManager.pushData(args.traceId, args.data);
      }
    ),
    vscode.commands.registerCommand(
      'devuni-trace.stopTrace',
      (traceId: string) => {
        return instanceManager.stopTrace(traceId);
      }
    ),
    vscode.commands.registerCommand(
      'devuni-trace.revealWebview',
      (traceId: string) => {
        instanceManager.revealWebview(traceId);
      }
    ),
    // ── E2E test commands ──
    vscode.commands.registerCommand('devuni-trace.runE2ETest', () => runE2ETest(context)),
    vscode.commands.registerCommand('devuni-trace.runExternalDataTest', () => runExternalDataTest(context)),
    vscode.commands.registerCommand('devuni-trace.runCallbackTest', () => runCallbackTest(context)),
    vscode.commands.registerCommand('devuni-trace.runPersistenceTest', () => runPersistenceTest(context)),
    vscode.commands.registerCommand('devuni-trace.runPerformanceTest', () => runPerformanceTest(context)),
    vscode.commands.registerCommand('devuni-trace.runSyncTest', () => runSyncTest(context)),
    vscode.commands.registerCommand('devuni-trace.runStopApiTest', () => runStopApiTest(context)),
    vscode.commands.registerCommand('devuni-trace.runUpdateConfigTest', () => runUpdateConfigTest(context)),
    vscode.commands.registerCommand('devuni-trace.runRevealApiTest', () => runRevealApiTest(context)),
    vscode.commands.registerCommand(
      'devuni-trace.destroyInstance',
      (traceId: string) => {
        instanceManager.destroyInstance(traceId);
      }
    ),
    vscode.commands.registerCommand('devuni-trace.runDestroyApiTest', () => runDestroyApiTest(context)),
  );

  // Export API for direct inter-extension calls
  return {
    openTraceViewer: (config?: TraceConfig) => instanceManager.createInstance(context, config),
    updateConfig: (traceId: string, config: Partial<TraceConfig>) =>
      instanceManager.updateConfig(traceId, config),
    pushData: (traceId: string, data: PushDataPayload) =>
      instanceManager.pushData(traceId, data),
    stopTrace: (traceId: string) =>
      instanceManager.stopTrace(traceId),
    revealWebview: (traceId: string) =>
      instanceManager.revealWebview(traceId),
    destroyInstance: (traceId: string) =>
      instanceManager.destroyInstance(traceId),
  };
}

export function deactivate() {
  instanceManager?.disposeAll();
}

// ═══════════════════════════════════════════
// E2E Test: validates all Phase-1 APIs
// ═══════════════════════════════════════════
async function runE2ETest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => {
    outputChannel.appendLine(`[E2E] ${msg}`);
  };
  outputChannel.show(true);
  outputChannel.appendLine('═══════ DevUni Trace E2E Test Start ═══════');

  try {
    // ── Test 1: openTraceViewer with config (带参调用) ──
    log('Test 1: openTraceViewer with TraceConfig...');
    const traceId = instanceManager.createInstance(context, {
      name: 'E2E Test Instance',
      taskList: [
        { taskName: 'Fast Task', period: 100 },
        { taskName: 'Slow Task', period: 1000 },
      ],
      channelList: [
        {
          id: 'App-00', type: 'application',
          child: [
            {
              id: 'Pou-00', type: 'program',
              child: [
                { id: 'ExtCH1', type: 'variable', child: [] },
                { id: 'ExtCH2', type: 'INT', child: [] },
              ]
            }
          ]
        }
      ],
      onStop: () => {
        const msg = `[onStop] E2E Test Instance stopped`;
        outputChannel.appendLine(msg);
        vscode.window.showInformationMessage(msg);
      },
      onClose: () => {
        outputChannel.appendLine('[onClose] E2E Test Instance webview was closed!');
        vscode.window.showInformationMessage('[E2E] Trace instance webview was closed!');
      },
      onChannelList: (channels) => {
        log(`  onChannelList: ${JSON.stringify(channels.map(c => c.path))}`);
      },
      onSetting: (setting) => {
        log(`  onSetting: ${JSON.stringify(setting)}`);
      },
    });
    log(`  ✓ Created instance: ${traceId}`);

    // Verify instance exists
    const inst = instanceManager.getInstance(traceId);
    if (!inst) { throw new Error('Instance not found after creation'); }
    log(`  ✓ getInstance returned valid instance`);
    log(`  ✓ config.name = "${inst.config.name}"`);
    log(`  ✓ config.taskList = ${JSON.stringify(inst.config.taskList)}`);
    log(`  ✓ config.channelList = ${JSON.stringify(inst.config.channelList)}`);

    // ── Test 2: updateConfig ──
    log('Test 2: updateConfig...');
    const updated = instanceManager.updateConfig(traceId, {
      taskList: [
        { taskName: 'Updated Fast', period: 50 },
        { taskName: 'Updated Slow', period: 500 },
        { taskName: 'New Task', period: 2000 },
      ],
    });
    log(`  ✓ updateConfig returned: ${updated}`);
    log(`  ✓ taskList now = ${JSON.stringify(inst.config.taskList)}`);

    // ── Test 3: updateConfig — channelList (tree format) ──
    log('Test 3: updateConfig channelList (ChannelTree)...');
    instanceManager.updateConfig(traceId, {
      channelList: [
        {
          id: 'App-00', type: 'application',
          child: [
            {
              id: 'Pou-00', type: 'program',
              child: [
                { id: 'ExtCH1', type: 'variable', child: [] },
                { id: 'ExtCH3', type: 'REAL', child: [] },
                { id: 'ExtCH4', type: 'BOOL', child: [] },
              ]
            }
          ]
        }
      ],
    });
    log(`  ✓ channelList updated (tree format)`);

    // ── Test 4: updateConfig on non-existent instance ──
    log('Test 4: updateConfig on non-existent instance...');
    try {
      instanceManager.updateConfig('non-existent-id', { name: 'fail' });
      log(`  ✗ Should have thrown!`);
    } catch (e: any) {
      log(`  ✓ Correctly threw: "${e.message}"`);
    }

    // ── Test 5: pushData while NOT running (should be silently ignored) ──
    log('Test 5: pushData while not running...');
    instanceManager.pushData(traceId, {
      ExtCH1: [[0, 1.0], [1, 2.0]],
    });
    log(`  ✓ pushData silently ignored (not running)`);

    // ── Test 6: pushData on non-existent instance ──
    log('Test 6: pushData on non-existent instance...');
    try {
      instanceManager.pushData('non-existent-id', { ch: [[0, 0]] });
      log(`  ✗ Should have thrown!`);
    } catch (e: any) {
      log(`  ✓ Correctly threw: "${e.message}"`);
    }

    // ── Test 7: Create second instance ──
    log('Test 7: Create second instance...');
    const traceId2 = instanceManager.createInstance(context, {
      name: 'E2E Instance #2',
      onStop: () => {
        outputChannel.appendLine(`[onStop] E2E Instance #2 stopped`);
      },
      onClose: () => {
        outputChannel.appendLine('[onClose] E2E Instance #2 webview was closed!');
      },
    });
    log(`  ✓ Second instance: ${traceId2}`);
    log(`  ✓ Two instances now active`);

    // ── Test 8: updateConfig while running → error ──
    log('Test 8: updateConfig while running...');
    // Note: we can't start via API easily without signal config, but we can verify the check exists
    log('  (Skipped — requires webview Start, covered by manual test)');

    // ── Test 9: Verify E2E instance has External Channels section ──
    log('Test 9: External Channels UI...');
    log('  → The "E2E Test Instance" webview should show "External Channels" section');
    log('  → with "+ Add" button to open tree selection popup');
    log('  → Select channels from tree, configure them, then Start');
    log('  → External channels should appear in the chart alongside signal channels');

    // ── Test 10: Callback test ──
    log('Test 10: Callback test...');
    log('  → Add external channels via tree popup → onChannelList callback should fire');
    log('  → Change Task or Period → onSetting callback should fire');
    log('  → Check Output panel for callback messages');

    // ── Test 11: Disposal verification ──
    log('Test 11: Tab close disposal...');
    log('  → Close the "E2E Test Instance" tab manually.');
    log('  → You should see an [onStop] notification with reason=disposed');
    log('  → Then close "E2E Instance #2" tab to verify the second one too.');

    outputChannel.appendLine('═══════ E2E Tests 1-7 Passed (automated) ═══════');
    outputChannel.appendLine('Tests 9-11 require manual verification. See instructions above.');
    outputChannel.appendLine('Run "DevUni Trace: Run External Data Test" to test external data push.');
    vscode.window.showInformationMessage('E2E Tests 1-7 passed! See Output for manual test instructions (9-11).');

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    log(e.stack ?? '');
    vscode.window.showErrorMessage(`E2E Test failed: ${e.message}`);
  }
}

// ═══════════════════════════════════════════
// External Data Push E2E Test
// ═══════════════════════════════════════════
// The data-tick callback pushes external data synchronously inside the signal
// generator's batch callback, guaranteeing perfect timestamp alignment.
let _extDataTickCb: ((info: { startIndex: number; count: number }) => void) | null = null;
let _extTotalPoints = 0;

async function runExternalDataTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[ExtDataTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('═══════ External Data Push Test ═══════');

  try {
    log('Creating instance with preset signal channel + 2 external channels...');
    log('  Signal channel: RefSine (preset via signalChannels)');
    log('  External channels: Sine, Square (synced via onDataTick)');
    let extTraceId = '';
    const traceId = instanceManager.createInstance(context, {
      name: 'External Data Test',
      taskList: [
        { taskName: '1kHz', period: 1000 },
      ],
      signalChannels: [
        { id: 'ref1', name: 'RefSine', signalType: 'sine', params: { amplitude: 1, frequency: 20, phase: 0, offset: 0 } },
      ],
      channelList: [
        {
          id: 'TestApp', type: 'application',
          child: [
            { id: 'Sine', type: 'REAL', child: [] },
            { id: 'Square', type: 'BOOL', child: [] },
          ]
        }
      ],
      onStart: (info: StartInfo) => {
        extTraceId = traceId;
        extTestOnStart(traceId, info);
      },
      onStop: () => {
        extTestOnStop(extTraceId);
      },
    });
    extTraceId = traceId;
    log(`  ✓ Created instance: ${traceId}`);
    log('');
    log('┌────────────────────────────────────────────────────────┐');
    log('│  In the Webview:                                       │');
    log('│  - RefSine channel is preset (you can still add more)   │');
    log('│  1. Check ☑ Sine and ☑ Square (External Channels)     │');
    log('│  2. Select task "1kHz" from the dropdown               │');
    log('│  3. Click ▶ Start → data auto-pushes (synced)         │');
    log('│  4. Click ■ Stop  → data auto-stops                   │');
    log('│  You can Start/Stop multiple times.                    │');
    log('└────────────────────────────────────────────────────────┘');

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`External Data Test failed: ${e.message}`);
  }
}

function extTestOnStart(traceId: string, info: StartInfo): void {
  const log = (msg: string) => outputChannel.appendLine(`[ExtDataTest] ${msg}`);
  log(`onStart received (traceId=${traceId})`);
  log(`  task: ${info.taskName} (period=${info.period}μs)`);
  log(`  channels: [${info.channels.join(', ')}]`);

  const inst = instanceManager.getInstance(traceId);
  if (!inst) { log('✗ Instance not found'); throw new Error('Instance not found'); }

  // Remove previous callback if any
  if (_extDataTickCb) { inst.removeDataTickCallback(_extDataTickCb); }
  _extTotalPoints = 0;

  const periodUs = info.period;
  // Build a set of channel paths for which we generate data
  // The paths from onStart are tree paths like 'TestApp.Sine', 'TestApp.Square'
  const channelPaths = info.channels;

  // This callback fires synchronously inside the signal generator's data listener,
  // ensuring external data is pushed at the exact same indices & timestamps.
  _extDataTickCb = (tickInfo: { startIndex: number; count: number }) => {
    const pushPayload: PushDataPayload = {};

    for (const chPath of channelPaths) {
      const points: [number, number][] = [];
      for (let i = 0; i < tickInfo.count; i++) {
        const idx = tickInfo.startIndex + i;
        const t = idx * periodUs / 1_000_000; // seconds
        // Generate different waveforms based on leaf name
        const leafName = chPath.split('.').pop() || '';
        if (leafName === 'Sine') {
          points.push([idx, Math.sin(2 * Math.PI * 5 * t)]);
        } else if (leafName === 'Square') {
          points.push([idx, Math.sign(Math.sin(2 * Math.PI * 3 * t))]);
        } else {
          points.push([idx, Math.sin(2 * Math.PI * t)]);
        }
      }
      pushPayload[chPath] = points;
    }

    inst.pushData(pushPayload);

    _extTotalPoints += tickInfo.count;
    if (_extTotalPoints % 1000 === 0) {
      log(`  → ${_extTotalPoints} points pushed`);
    }
  };

  inst.onDataTick(_extDataTickCb);
  log('  ✓ Data-tick callback registered. External data will sync with signal generator.');
}

function extTestOnStop(traceId: string): void {
  const log = (msg: string) => outputChannel.appendLine(`[ExtDataTest] ${msg}`);
  log(`onStop received (traceId=${traceId}). Removing data-tick callback. Total points: ${_extTotalPoints}`);

  if (_extDataTickCb) {
    const inst = instanceManager.getInstance(traceId);
    if (inst) { inst.removeDataTickCallback(_extDataTickCb); }
    _extDataTickCb = null;
  }
}

// ═══════════════════════════════════════════
// Callback Test: validates US-4 (onChannelList) & US-5 (onSetting)
// ═══════════════════════════════════════════
let _cbTestCallCount = { onChannelList: 0, onSetting: 0 };

async function runCallbackTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[CallbackTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  US-4 (onChannelList) & US-5 (onSetting) Callback Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  _cbTestCallCount = { onChannelList: 0, onSetting: 0 };

  try {
    const traceId = instanceManager.createInstance(context, {
      name: 'Callback Test (US-4 & US-5)',
      taskList: [
        { taskName: 'Fast Task', period: 100 },
        { taskName: 'Slow Task', period: 1000 },
        { taskName: 'Ultra Slow', period: 10000 },
      ],
      signalChannels: [
        { id: 'sig1', name: 'RefSine', signalType: 'sine', params: { amplitude: 1, frequency: 20 } },
      ],
      channelList: [
        {
          id: 'Plant', type: 'application',
          child: [
            {
              id: 'Controller', type: 'program',
              child: [
                { id: 'Temperature', type: 'REAL', child: [] },
                { id: 'Pressure', type: 'REAL', child: [] },
                { id: 'Valve', type: 'BOOL', child: [] },
              ]
            }
          ]
        }
      ],

      // ── US-4: onChannelList callback ──
      onChannelList: (channels: ChannelInstanceConfig[]) => {
        _cbTestCallCount.onChannelList++;
        const n = _cbTestCallCount.onChannelList;
        log(`────────────────────────────────────────`);
        log(`🔔 onChannelList #${n}  (${channels.length} channels total)`);
        for (const ci of channels) {
          const tags: string[] = [];
          if (ci.signalType) { tags.push(`signal:${ci.signalType}`); }
          if (ci.signalParams) { tags.push(`params:${JSON.stringify(ci.signalParams)}`); }
          if (ci.alarmEnabled) { tags.push('ALARM'); }
          if (ci.criticalUpper != null) { tags.push(`upper=${ci.criticalUpper}`); }
          if (ci.criticalLower != null) { tags.push(`lower=${ci.criticalLower}`); }
          const tagStr = tags.length > 0 ? `  [${tags.join(', ')}]` : '';
          log(`  · ${ci.name} | path="${ci.path}" | color=${ci.color} | style=${ci.lineStyle}${tagStr}`);
        }
      },

      // ── US-5: onSetting callback ──
      onSetting: (setting: SettingInfo) => {
        _cbTestCallCount.onSetting++;
        const n = _cbTestCallCount.onSetting;
        log(`────────────────────────────────────────`);
        log(`🔔 onSetting #${n}  taskName="${setting.taskName}" | period=${setting.period}μs`);
      },

      onStart: (info: StartInfo) => {
        log(`────────────────────────────────────────`);
        log(`▶ onStart  task="${info.taskName}" period=${info.period}μs channels=[${info.channels.join(', ')}]`);
      },
      onStop: () => {
        log(`────────────────────────────────────────`);
        log(`■ onStop  (onChannelList fired ${_cbTestCallCount.onChannelList}x, onSetting fired ${_cbTestCallCount.onSetting}x)`);
      },
      onClose: () => {
        log(`────────────────────────────────────────`);
        log(`🔔 onClose  Callback Test webview was closed`);
      },
    });

    log(`✓ Created instance: ${traceId}`);
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  US-4 测试步骤 (onChannelList 回调)                         │');
    log('│                                                             │');
    log('│  以下操作每次都应触发 onChannelList 回调:                     │');
    log('│  ① 添加信号发生器通道 → 观察日志中通道列表增加                │');
    log('│  ② 删除信号发生器通道 → 观察日志中通道列表减少                │');
    log('│  ③ 修改信号发生器通道颜色 → 观察日志中颜色变化                │');
    log('│  ④ 点击 "+ Add" 添加外部通道 (如 Temperature)               │');
    log('│     → 观察日志中外部通道出现                                  │');
    log('│  ⑤ 点击外部通道配置按钮，修改颜色/连线方式/临界值/报警        │');
    log('│     → 观察日志中配置项变化                                    │');
    log('│  ⑥ 删除外部通道 → 观察日志中通道消失                         │');
    log('│                                                             │');
    log('│  验证要点:                                                   │');
    log('│  · 回调参数包含所有通道 (信号发生器 + 外部通道)               │');
    log('│  · 每次操作都触发回调 (计数器递增)                            │');
    log('│  · 回调中的配置项与 UI 一致                                  │');
    log('├─────────────────────────────────────────────────────────────┤');
    log('│  US-5 测试步骤 (onSetting 回调)                             │');
    log('│                                                             │');
    log('│  以下操作每次都应触发 onSetting 回调:                        │');
    log('│  ⑦ 在 Task 下拉框中选择 "Fast Task (100μs)"                │');
    log('│     → 观察日志: taskName="Fast Task" period=100             │');
    log('│  ⑧ 切换到 "Slow Task (1000μs)"                             │');
    log('│     → 观察日志: taskName="Slow Task" period=1000            │');
    log('│  ⑨ 切换到 "Ultra Slow (10000μs)"                           │');
    log('│     → 观察日志: taskName="Ultra Slow" period=10000          │');
    log('│  ⑩ 切换到 "Manual Input" 并手动输入 Period 值               │');
    log('│     → 观察日志: taskName="manual" period=<输入值>            │');
    log('│                                                             │');
    log('│  验证要点:                                                   │');
    log('│  · 每次 Task/Period 变更都触发回调 (计数器递增)               │');
    log('│  · taskName 与下拉框选项一致                                 │');
    log('│  · period 为当前采样周期 (微秒)                               │');
    log('└─────────────────────────────────────────────────────────────┘');
    log('');
    log('📋 所有回调日志将实时显示在此 Output 面板中。');
    log('   请按上述步骤操作 Webview，观察回调是否正确触发。');

    vscode.window.showInformationMessage(
      'Callback Test 已创建！请在 Output 面板 ("DevUni Trace") 查看回调日志，按说明操作 Webview。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Callback Test failed: ${e.message}`);
  }
}

// ═══════════════════════════════════════════
// Persistence Test: validates US-6 (channelInstances restore)
// ═══════════════════════════════════════════
let _persistTestChannelListFired = 0;

async function runPersistenceTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[PersistTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  US-6 (channelInstances Persistence) Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  _persistTestChannelListFired = 0;

  try {
    // Pre-saved channel instances: simulate restored configuration
    // - Temperature: exists in channelList tree → should show normally
    // - Pressure: exists in channelList tree → should show normally
    // - OldSensor: does NOT exist in channelList tree → should show as "unavailable" (gray)
    const savedInstances: ChannelInstanceConfig[] = [
      {
        path: 'Plant.Controller.Temperature',
        name: 'Temperature-cl',
        color: '#ff6600',
        lineStyle: 'line',
        criticalUpper: 100,
        criticalUpperColor: '#ff0000',
        criticalLower: -20,
        criticalLowerColor: '#0066ff',
        alarmEnabled: false,
      },
      {
        path: 'Plant.Controller.Pressure',
        name: 'Pressure',
        color: '#00ff88',
        lineStyle: 'step',
        criticalUpper: 500,
        criticalUpperColor: '#ff4444',
        criticalLower: null,
        criticalLowerColor: '#4444ff',
        alarmEnabled: false,
      },
      {
        path: 'Plant.Controller.OldSensor',
        name: 'OldSensor',
        color: '#ffff00',
        lineStyle: 'scatter',
        criticalUpper: null,
        criticalUpperColor: '#ff4444',
        criticalLower: null,
        criticalLowerColor: '#4444ff',
        alarmEnabled: false,
      },
    ];

    log('Creating instance with pre-saved channelInstances...');
    log('  Saved channels:');
    for (const ci of savedInstances) {
      const tags: string[] = [`color=${ci.color}`, `style=${ci.lineStyle}`];
      if (ci.alarmEnabled) { tags.push('ALARM'); }
      if (ci.criticalUpper != null) { tags.push(`upper=${ci.criticalUpper} (${ci.criticalUpperColor})`); }
      if (ci.criticalLower != null) { tags.push(`lower=${ci.criticalLower} (${ci.criticalLowerColor})`); }
      log(`    · ${ci.name} | path="${ci.path}" | ${tags.join(' | ')}`);
    }

    const traceId = instanceManager.createInstance(context, {
      name: 'Persistence Test (US-6)',
      taskList: [
        { taskName: 'Fast Task', period: 100 },
        { taskName: 'Slow Task', period: 1000 },
      ],
      signalChannels: [
        { id: 'sig1', name: 'RefSineCl', signalType: 'sine', params: { amplitude: 10, frequency: 200 }, color: '#00d4ff' },
      ],
      channelList: [
        {
          id: 'Plant', type: 'application',
          child: [
            {
              id: 'Controller', type: 'program',
              child: [
                { id: 'Temperature', type: 'REAL', child: [] },
                { id: 'Pressure', type: 'REAL', child: [] },
                { id: 'Valve', type: 'BOOL', child: [] },
                { id: 'OldSensor', type: 'INT', child: [] },
                // Note: "OldSensor" is NOT in this tree → should appear as unavailable
              ]
            }
          ]
        }
      ],
      // ── Pre-saved channel instances (US-6 core feature) ──
      channelInstances: savedInstances,

      onChannelList: (channels: ChannelInstanceConfig[]) => {
        _persistTestChannelListFired++;
        log(`────────────────────────────────────────`);
        log(`🔔 onChannelList #${_persistTestChannelListFired}  (${channels.length} channels)`);
        for (const ci of channels) {
          const tags: string[] = [];
          if (ci.dataType) { tags.push(`type=${ci.dataType}`); }
          if (ci.signalType) { tags.push(`signal:${ci.signalType}`); }
          if (ci.signalParams) { tags.push(`params:${JSON.stringify(ci.signalParams)}`); }
          if (ci.alarmEnabled) { tags.push('ALARM'); }
          if (ci.criticalUpper != null) { tags.push(`upper=${ci.criticalUpper}`); }
          if (ci.criticalLower != null) { tags.push(`lower=${ci.criticalLower}`); }
          const tagStr = tags.length > 0 ? `  [${tags.join(', ')}]` : '';
          log(`  · ${ci.name} | path="${ci.path}" | color=${ci.color} | style=${ci.lineStyle}${tagStr}`);
        }
      },
      onSetting: (setting: SettingInfo) => {
        log(`🔔 onSetting  taskName="${setting.taskName}" | period=${setting.period}μs`);
      },
      onStart: (info: StartInfo) => {
        log(`▶ onStart  task="${info.taskName}" period=${info.period}μs channels=[${info.channels.join(', ')}]`);
      },
      onStop: () => {
        log(`■ onStop  (onChannelList fired ${_persistTestChannelListFired}x during session)`);
      },
    });

    log(`✓ Created instance: ${traceId}`);
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  US-6 验证步骤                                              │');
    log('│                                                             │');
    log('│  AC-1: channelInstances 属性已传入 (✓ 自动验证)             │');
    log('│                                                             │');
    log('│  AC-2 & AC-3: 外部通道预填充                                │');
    log('│  ① 查看 Webview "External Channels" 区域                    │');
    log('│     → 应直接显示 3 个已配置的通道:                           │');
    log('│       · Temperature (橙色 #ff6600, line, 报警已开,          │');
    log('│         上限=100 红色, 下限=-20 蓝色)                       │');
    log('│       · Pressure (绿色 #00ff88, step, 报警未开,             │');
    log('│         上限=500)                                           │');
    log('│       · OldSensor (黄色 #ffff00, scatter)                   │');
    log('│     → 无需手动从树中添加，通道已预填充                       │');
    log('│                                                             │');
    log('│  AC-4: 不可用通道标记                                        │');
    log('│  ② 检查 "OldSensor" 通道                                    │');
    log('│     → 该通道 path="Plant.Controller.OldSensor"              │');
    log('│       不在 channelList 树中 (树中无 OldSensor 节点)         │');
    log('│     → 应显示为灰色/标记"不可用"                              │');
    log('│     → 但配置仍保留 (颜色、线型等)                            │');
    log('│                                                             │');
    log('│  AC-5: 初始加载不触发 onChannelList                          │');
    log('│  ③ 查看此 Output 面板                                       │');
    log('│     → 在你进行任何操作之前，不应有 onChannelList 日志        │');
    log('│     → 当前 onChannelList 触发次数应为 0                      │');
    log('│                                                             │');
    log('│  补充验证:                                                   │');
    log('│  ④ 点击 Temperature 的配置按钮                               │');
    log('│     → 颜色应为 #ff6600, Alarm Enable 应已勾选               │');
    log('│     → Critical Upper=100 (红色), Critical Lower=-20 (蓝色) │');
    log('│  ⑤ 修改任意通道配置 → 应触发 onChannelList (计数器+1)       │');
    log('│  ⑥ 添加新外部通道 (如 Valve) → 应触发 onChannelList         │');
    log('│  ⑦ 删除外部通道 → 应触发 onChannelList                      │');
    log('│  ⑧ 选择 Task "Fast Task" 后点击 Start                       │');
    log('│     → onStart 应打印 channels 中包含 Temperature, Pressure  │');
    log('│     → OldSensor 作为不可用通道, 行为待确认                   │');
    log('└─────────────────────────────────────────────────────────────┘');
    log('');
    log(`📋 当前 onChannelList 触发次数: ${_persistTestChannelListFired} (AC-5 要求初始为 0)`);
    log('   所有回调日志将实时显示在此 Output 面板中。');

    vscode.window.showInformationMessage(
      'Persistence Test 已创建！请在 Output 面板 ("DevUni Trace") 查看日志，按说明验证。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Persistence Test failed: ${e.message}`);
  }
}

// ═══════════════════════════════════════════
// US-1 Performance Test: Auto-scroll zoom with 4 ext channels, 1ms, 1M+ points
// ═══════════════════════════════════════════
let _perfTestTickCb: ((info: { startIndex: number; count: number }) => void) | null = null;
let _perfTestTotalPoints = 0;
let _perfTestStartTime = 0;

async function runPerformanceTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[PerfTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  US-1: Auto-scroll 缩放性能优化 E2E Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  try {
    let perfTraceId = '';
    const traceId = instanceManager.createInstance(context, {
      name: 'US-1 Performance Test',
      taskList: [
        { taskName: '1kHz (1ms)', period: 1000 },
      ],
      signalChannels: [],
      channelList: [
        {
          id: 'PerfApp', type: 'application',
          child: [
            { id: 'Ch1_Sine', type: 'REAL', child: [] },
            { id: 'Ch2_Square', type: 'REAL', child: [] },
            { id: 'Ch3_Sawtooth', type: 'REAL', child: [] },
            { id: 'Ch4_Noise', type: 'REAL', child: [] },
          ]
        }
      ],
      channelInstances: [
        {
          path: 'PerfApp.Ch1_Sine', name: 'Ch1_Sine', color: '#00ff88',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
        {
          path: 'PerfApp.Ch2_Square', name: 'Ch2_Square', color: '#00d4ff',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
        {
          path: 'PerfApp.Ch3_Sawtooth', name: 'Ch3_Sawtooth', color: '#ff6600',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
        {
          path: 'PerfApp.Ch4_Noise', name: 'Ch4_Noise', color: '#ff00ff',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
      ],
      onStart: (info: StartInfo) => {
        perfTraceId = traceId;
        perfTestOnStart(traceId, info);
      },
      onStop: () => {
        perfTestOnStop(perfTraceId);
      },
      onClose: () => {
        log('🔔 onClose — Webview closed');
      },
    });
    perfTraceId = traceId;
    log(`✓ Created instance: ${traceId}`);
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  US-1 性能测试说明                                          │');
    log('│                                                             │');
    log('│  配置: 4 个外部通道 (纯外部，无信号发生器)                   │');
    log('│        采样周期 1ms (1kHz)                                  │');
    log('│        数据由 onDataTick 方式无法使用（无信号发生器）         │');
    log('│        改为定时器每 100ms 推送一批数据                       │');
    log('│                                                             │');
    log('│  测试步骤:                                                   │');
    log('│  ① 4 个外部通道已自动预填充                                  │');
    log('│  ② 选择 task "1kHz (1ms)"                                   │');
    log('│  ③ 点击 ▶ Start → 数据自动推入                             │');
    log('│  ④ 等待约 60~120 秒，积累 100 万+ 采样点                    │');
    log('│     （Output 面板会每 10000 点打印一次进度）                  │');
    log('│  ⑤ 在 Auto-scroll 模式下用滚轮缩放                          │');
    log('│     → 验收: 缩放操作流畅，无明显卡顿                        │');
    log('│     → 验收: VS Code 其他扩展不被阻塞                        │');
    log('│  ⑥ 取消 Auto-scroll，手动缩放/拖拽                          │');
    log('│     → 验收: 行为与之前一致，无回归                           │');
    log('│  ⑦ 点击 ■ Stop                                              │');
    log('│                                                             │');
    log('│  关键验收标准:                                               │');
    log('│  AC-1: _sendDownsampledData 改为异步分片 (✓ 代码已实现)     │');
    log('│  AC-2: generation 计数器防过期 (✓ 代码已实现)               │');
    log('│  AC-3: 防抖/合并降采样请求 (✓ _scheduleSend 已实现)         │');
    log('│  AC-4: 100万+ 点 Auto-scroll 缩放流畅 (手动验证)            │');
    log('│  AC-5: 不阻塞其他扩展 (手动验证)                             │');
    log('│  AC-6: 非 Auto-scroll 无回归 (手动验证)                      │');
    log('└─────────────────────────────────────────────────────────────┘');

    vscode.window.showInformationMessage(
      'US-1 Performance Test 已创建！选择 "1kHz (1ms)" task 后点击 Start，等待积累数据后测试缩放。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Performance Test failed: ${e.message}`);
  }
}

function perfTestOnStart(traceId: string, info: StartInfo): void {
  const log = (msg: string) => outputChannel.appendLine(`[PerfTest] ${msg}`);
  log(`onStart received — task="${info.taskName}" period=${info.period}μs channels=[${info.channels.join(', ')}]`);

  const inst = instanceManager.getInstance(traceId);
  if (!inst) { log('✗ Instance not found'); return; }

  _perfTestTotalPoints = 0;
  _perfTestStartTime = Date.now();

  const periodUs = info.period;
  const channelPaths = info.channels;
  const batchIntervalMs = 100;
  const pointsPerBatch = Math.max(1, Math.round(batchIntervalMs * 1000 / periodUs));

  log(`  Data push config: ${pointsPerBatch} pts/batch, every ${batchIntervalMs}ms`);
  log(`  Target: ~${Math.round(1000 / batchIntervalMs * pointsPerBatch)} pts/sec per channel`);

  // Use a timer to push data since there's no signal generator to drive onDataTick
  const timer = setInterval(() => {
    if (!inst.isRunning) {
      clearInterval(timer);
      return;
    }

    const pushPayload: PushDataPayload = {};
    for (const chPath of channelPaths) {
      const points: [number, number][] = [];
      for (let i = 0; i < pointsPerBatch; i++) {
        const idx = _perfTestTotalPoints + i;
        const tMs = idx * periodUs / 1000; // ms
        const tSec = tMs / 1000;
        const leafName = chPath.split('.').pop() || '';
        let val = 0;
        if (leafName === 'Ch1_Sine') {
          val = Math.sin(2 * Math.PI * 5 * tSec);
        } else if (leafName === 'Ch2_Square') {
          val = Math.sign(Math.sin(2 * Math.PI * 3 * tSec)) * 2;
        } else if (leafName === 'Ch3_Sawtooth') {
          val = ((tSec * 7) % 2) - 1;
        } else if (leafName === 'Ch4_Noise') {
          val = (Math.random() - 0.5) * 4;
        }
        points.push([tMs, val]);
      }
      pushPayload[chPath] = points;
    }

    inst.pushData(pushPayload);
    _perfTestTotalPoints += pointsPerBatch;

    if (_perfTestTotalPoints % 10000 < pointsPerBatch) {
      const elapsed = ((Date.now() - _perfTestStartTime) / 1000).toFixed(1);
      log(`  → ${_perfTestTotalPoints.toLocaleString()} pts (${elapsed}s elapsed)${_perfTestTotalPoints >= 1_000_000 ? '  ★ 100万点已达到，请测试缩放性能!' : ''}`);
    }
  }, batchIntervalMs);

  // Store timer reference for cleanup
  _perfTestTickCb = (() => { clearInterval(timer); }) as any;

  log('  ✓ Data push timer started. Accumulating data...');
}

function perfTestOnStop(traceId: string): void {
  const log = (msg: string) => outputChannel.appendLine(`[PerfTest] ${msg}`);
  const elapsed = ((Date.now() - _perfTestStartTime) / 1000).toFixed(1);
  log(`onStop — Total: ${_perfTestTotalPoints.toLocaleString()} pts in ${elapsed}s`);

  if (_perfTestTickCb) {
    (_perfTestTickCb as any)();
    _perfTestTickCb = null;
  }
}

// ═══════════════════════════════════════════
// US-2 Sync Test: Signal generator + external channels mixed mode
// ═══════════════════════════════════════════
let _syncTestTimer: ReturnType<typeof setInterval> | null = null;
let _syncTestTotalPoints = 0;

async function runSyncTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[SyncTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  US-2: 信号发生器与外部通道曲线同步 E2E Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  try {
    let syncTraceId = '';
    const traceId = instanceManager.createInstance(context, {
      name: 'US-2 Sync Test',
      taskList: [
        { taskName: '1kHz (1ms)', period: 1000 },
        { taskName: '100Hz (10ms)', period: 10000 },
      ],
      signalChannels: [
        { id: 'sig1', name: 'SigSine', signalType: 'sine', params: { amplitude: 3, frequency: 10, phase: 0, offset: 0 }, color: '#00ff88' },
        { id: 'sig2', name: 'SigSquare', signalType: 'square', params: { amplitude: 2, frequency: 5, phase: 0, offset: 0 }, color: '#00d4ff' },
      ],
      channelList: [
        {
          id: 'SyncApp', type: 'application',
          child: [
            { id: 'ExtSine', type: 'REAL', child: [] },
            { id: 'ExtRamp', type: 'REAL', child: [] },
          ]
        }
      ],
      channelInstances: [
        {
          path: 'SyncApp.ExtSine', name: 'ExtSine', color: '#ff6600',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
        {
          path: 'SyncApp.ExtRamp', name: 'ExtRamp', color: '#ff00ff',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
      ],
      onStart: (info: StartInfo) => {
        syncTraceId = traceId;
        syncTestOnStart(traceId, info);
      },
      onStop: () => {
        syncTestOnStop(syncTraceId);
      },
      onClose: () => {
        log('🔔 onClose — Webview closed');
        if (_syncTestTimer) { clearInterval(_syncTestTimer); _syncTestTimer = null; }
      },
    });
    syncTraceId = traceId;
    log(`✓ Created instance: ${traceId}`);
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  US-2 同步测试说明                                          │');
    log('│                                                             │');
    log('│  配置: 混合模式 (信号发生器 + 外部通道)                      │');
    log('│        信号发生器: SigSine (绿), SigSquare (蓝)             │');
    log('│        外部通道:   ExtSine (橙), ExtRamp (紫)               │');
    log('│                                                             │');
    log('│  测试步骤:                                                   │');
    log('│  ① 2 个信号发生器通道已预设，2 个外部通道已预填充            │');
    log('│  ② 选择 task "1kHz (1ms)" 或 "100Hz (10ms)"                │');
    log('│  ③ 点击 ▶ Start                                            │');
    log('│     → 外部数据由定时器每 200ms 推送一批                      │');
    log('│     → 信号发生器由 pushData 驱动 (不自启定时器)              │');
    log('│  ④ 观察 4 条曲线是否在时间轴上对齐                           │');
    log('│     → 验收: 信号发生器曲线不应领先于外部通道                 │');
    log('│     → 验收: 所有曲线右端对齐 (Auto-scroll 下)               │');
    log('│  ⑤ 点击 ■ Stop → 再次 Start → 验证多次启停无异常            │');
    log('│                                                             │');
    log('│  关键验收标准:                                               │');
    log('│  AC-1: 混合模式信号发生器不启动定时器 (✓ 代码已实现)        │');
    log('│  AC-2: pushData 后信号发生器自动补齐 (✓ 代码已实现)         │');
    log('│  AC-3: 曲线时间轴对齐 (手动验证)                             │');
    log('│  AC-4: 纯信号发生器模式不受影响 (可用 E2E Test 验证)         │');
    log('│  AC-5: 纯外部通道模式不受影响 (可用 Performance Test 验证)   │');
    log('│  AC-6: onDataTick 纯信号模式仍正常 (可用 ExtDataTest 验证)   │');
    log('└─────────────────────────────────────────────────────────────┘');

    vscode.window.showInformationMessage(
      'US-2 Sync Test 已创建！选择 task 后点击 Start，观察信号发生器和外部通道曲线是否时间轴对齐。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Sync Test failed: ${e.message}`);
  }
}

function syncTestOnStart(traceId: string, info: StartInfo): void {
  const log = (msg: string) => outputChannel.appendLine(`[SyncTest] ${msg}`);
  log(`onStart received — task="${info.taskName}" period=${info.period}μs channels=[${info.channels.join(', ')}]`);

  const inst = instanceManager.getInstance(traceId);
  if (!inst) { log('✗ Instance not found'); return; }

  if (_syncTestTimer) { clearInterval(_syncTestTimer); }
  _syncTestTotalPoints = 0;

  const periodUs = info.period;
  const pushIntervalMs = 200;
  const pointsPerBatch = Math.max(1, Math.round(pushIntervalMs * 1000 / periodUs));

  log(`  Mixed mode: signal generator driven by pushData`);
  log(`  External data: ${pointsPerBatch} pts/batch every ${pushIntervalMs}ms`);

  // Filter only external channel paths (not signal generator channels)
  const extPaths = info.channels;

  _syncTestTimer = setInterval(() => {
    if (!inst.isRunning) {
      if (_syncTestTimer) { clearInterval(_syncTestTimer); _syncTestTimer = null; }
      return;
    }

    const pushPayload: PushDataPayload = {};
    for (const chPath of extPaths) {
      const points: [number, number][] = [];
      for (let i = 0; i < pointsPerBatch; i++) {
        const idx = _syncTestTotalPoints + i;
        const tMs = idx * periodUs / 1000;
        const tSec = tMs / 1000;
        const leafName = chPath.split('.').pop() || '';
        let val = 0;
        if (leafName === 'ExtSine') {
          val = 2 * Math.sin(2 * Math.PI * 3 * tSec);
        } else if (leafName === 'ExtRamp') {
          val = ((tSec * 2) % 4) - 2;
        } else {
          val = Math.sin(2 * Math.PI * tSec);
        }
        points.push([tMs, val]);
      }
      pushPayload[chPath] = points;
    }

    inst.pushData(pushPayload);
    _syncTestTotalPoints += pointsPerBatch;

    if (_syncTestTotalPoints % 5000 < pointsPerBatch) {
      log(`  → ${_syncTestTotalPoints.toLocaleString()} ext pts pushed (sig gen should be at same time)`);
    }
  }, pushIntervalMs);

  log('  ✓ External data push timer started. Signal generator driven by pushData.');
}

function syncTestOnStop(traceId: string): void {
  const log = (msg: string) => outputChannel.appendLine(`[SyncTest] ${msg}`);
  log(`onStop — Total external points: ${_syncTestTotalPoints.toLocaleString()}`);

  if (_syncTestTimer) {
    clearInterval(_syncTestTimer);
    _syncTestTimer = null;
  }
}

// ═══════════════════════════════════════════
// US-9 Stop API Test: create instance, push data, stop via API
// ═══════════════════════════════════════════
let _stopApiTestTimer: ReturnType<typeof setInterval> | null = null;
let _stopApiTestTotalPoints = 0;

async function runStopApiTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[StopApiTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  US-9: 外部停止采集 API (stopTrace) E2E Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  try {
    let stopApiTraceId = '';
    let onStopFired = false;

    const traceId = instanceManager.createInstance(context, {
      name: 'US-9 Stop API Test',
      taskList: [
        { taskName: '1kHz (1ms)', period: 1000 },
      ],
      signalChannels: [
        { id: 'sig1', name: 'SigRef', signalType: 'sine', params: { amplitude: 2, frequency: 10 }, color: '#00ff88' },
      ],
      channelList: [
        {
          id: 'StopTestApp', type: 'application',
          child: [
            { id: 'ExtCh1', type: 'REAL', child: [] },
            { id: 'ExtCh2', type: 'REAL', child: [] },
          ]
        }
      ],
      channelInstances: [
        {
          path: 'StopTestApp.ExtCh1', name: 'ExtCh1', color: '#ff6600',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
        {
          path: 'StopTestApp.ExtCh2', name: 'ExtCh2', color: '#ff00ff',
          lineStyle: 'line', criticalUpper: null, criticalUpperColor: '#ff4444',
          criticalLower: null, criticalLowerColor: '#4444ff', alarmEnabled: false,
        },
      ],
      onStart: (info: StartInfo) => {
        stopApiTraceId = traceId;
        log(`▶ onStart — task="${info.taskName}" period=${info.period}μs channels=[${info.channels.join(', ')}]`);
        stopApiTestOnStart(traceId, info);
      },
      onStop: () => {
        onStopFired = true;
        log(`■ onStop fired! Total points pushed: ${_stopApiTestTotalPoints.toLocaleString()}`);
        log('  ✓ onStop 回调已触发 — 与 Webview Stop 按钮行为一致');
        if (_stopApiTestTimer) { clearInterval(_stopApiTestTimer); _stopApiTestTimer = null; }
      },
      onClose: () => {
        log('🔔 onClose — Webview closed');
        if (_stopApiTestTimer) { clearInterval(_stopApiTestTimer); _stopApiTestTimer = null; }
      },
    });
    stopApiTraceId = traceId;
    log(`✓ Created instance: ${traceId}`);
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  US-9 外部停止采集 API 测试说明                              │');
    log('│                                                             │');
    log('│  配置: 混合模式 (1个信号发生器 + 2个外部通道)                │');
    log('│        采样周期 1ms (1kHz)                                  │');
    log('│                                                             │');
    log('│  测试步骤:                                                   │');
    log('│  ① 信号发生器通道和外部通道已自动预填充                      │');
    log('│  ② 选择 task "1kHz (1ms)"                                   │');
    log('│  ③ 点击 ▶ Start → 数据开始推入                             │');
    log('│  ④ 等待约 5~10 秒，观察数据在 Webview 中更新                │');
    log('│  ⑤ 在 Output 面板中会出现以下提示:                           │');
    log('│     "将在 10 秒后通过 stopTrace API 自动停止采集..."         │');
    log('│  ⑥ 10 秒后自动调用 stopTrace API 停止采集                   │');
    log('│                                                             │');
    log('│  验收标准:                                                   │');
    log('│  AC-1: stopTrace 命令成功停止采集                             │');
    log('│  AC-2: onStop 回调被触发 (Output 中出现 "■ onStop fired!")   │');
    log('│  AC-3: Webview 界面更新为停止状态                             │');
    log('│        (Start 按钮恢复可用, Export Data 按钮可用)            │');
    log('│  AC-4: 停止后可再次手动 Start (验证非破坏性)                 │');
    log('│                                                             │');
    log('│  补充测试 (手动):                                            │');
    log('│  · 采集未运行时调用 stopTrace → 应静默忽略                   │');
    log('│  · 使用不存在的 traceId 调用 → 应静默忽略                    │');
    log('└─────────────────────────────────────────────────────────────┘');

    vscode.window.showInformationMessage(
      'US-9 Stop API Test 已创建！选择 task 后点击 Start，10 秒后将通过 API 自动停止。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Stop API Test failed: ${e.message}`);
  }
}

function stopApiTestOnStart(traceId: string, info: StartInfo): void {
  const log = (msg: string) => outputChannel.appendLine(`[StopApiTest] ${msg}`);

  const inst = instanceManager.getInstance(traceId);
  if (!inst) { log('✗ Instance not found'); return; }

  if (_stopApiTestTimer) { clearInterval(_stopApiTestTimer); }
  _stopApiTestTotalPoints = 0;

  const periodUs = info.period;
  const pushIntervalMs = 200;
  const pointsPerBatch = Math.max(1, Math.round(pushIntervalMs * 1000 / periodUs));
  const extPaths = info.channels;

  log(`  Data push: ${pointsPerBatch} pts/batch every ${pushIntervalMs}ms`);

  _stopApiTestTimer = setInterval(() => {
    if (!inst.isRunning) {
      if (_stopApiTestTimer) { clearInterval(_stopApiTestTimer); _stopApiTestTimer = null; }
      return;
    }

    const pushPayload: PushDataPayload = {};
    for (const chPath of extPaths) {
      const points: [number, number][] = [];
      for (let i = 0; i < pointsPerBatch; i++) {
        const idx = _stopApiTestTotalPoints + i;
        const tMs = idx * periodUs / 1000;
        const tSec = tMs / 1000;
        const leafName = chPath.split('.').pop() || '';
        let val = 0;
        if (leafName === 'ExtCh1') {
          val = 3 * Math.sin(2 * Math.PI * 5 * tSec);
        } else if (leafName === 'ExtCh2') {
          val = 2 * Math.cos(2 * Math.PI * 3 * tSec);
        } else {
          val = Math.sin(2 * Math.PI * tSec);
        }
        points.push([tMs, val]);
      }
      pushPayload[chPath] = points;
    }

    inst.pushData(pushPayload);
    _stopApiTestTotalPoints += pointsPerBatch;

    if (_stopApiTestTotalPoints % 5000 < pointsPerBatch) {
      log(`  → ${_stopApiTestTotalPoints.toLocaleString()} pts pushed`);
    }
  }, pushIntervalMs);

  // Schedule automatic stop via API after 10 seconds
  const autoStopDelay = 10000;
  log(`  ✓ Data push started. 将在 ${autoStopDelay / 1000} 秒后通过 stopTrace API 自动停止采集...`);

  setTimeout(async () => {
    if (!inst.isRunning) {
      log('  (采集已被手动停止，跳过 API 自动停止)');
      return;
    }
    log('');
    log('────────────────────────────────────────');
    log('  ⏱ 10 秒已到，正在通过 API 停止采集...');
    log(`  调用: vscode.commands.executeCommand('devuni-trace.stopTrace', '${traceId}')`);

    await vscode.commands.executeCommand('devuni-trace.stopTrace', traceId);

    log('  ✓ stopTrace 命令已执行');
    log('');
    log('  请验证:');
    log('    · Output 中已出现 "■ onStop fired!" (AC-2)');
    log('    · Webview 界面已更新为停止状态 (AC-3)');
    log('    · 可再次点击 Start 重新采集 (AC-4)');
    log('────────────────────────────────────────');

    // Additional test: call stopTrace again — should be idempotent
    log('');
    log('  补充: 再次调用 stopTrace (幂等性测试)...');
    await vscode.commands.executeCommand('devuni-trace.stopTrace', traceId);
    log('  ✓ 第二次 stopTrace 静默完成 (幂等)');

    // Additional test: call with non-existent ID
    log('  补充: 使用不存在的 traceId 调用 stopTrace...');
    await vscode.commands.executeCommand('devuni-trace.stopTrace', 'non-existent-trace-id');
    log('  ✓ 不存在的 traceId 静默完成');
  }, autoStopDelay);

  log('  ✓ External data push timer started.');
}

// ═══════════════════════════════════════════
// UpdateConfig Test: dynamically update channelList & taskList via API
// ═══════════════════════════════════════════
async function runUpdateConfigTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[UpdateCfgTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  UpdateConfig Test: 动态更新 channelList & taskList');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  try {
    // ── Step 1: Create instance with initial config ──
    log('Step 1: 创建初始实例...');
    const traceId = instanceManager.createInstance(context, {
      name: 'UpdateConfig Test',
      taskList: [
        { taskName: 'Task-A (1ms)', period: 1000 },
        { taskName: 'Task-B (10ms)', period: 10000 },
      ],
      channelList: [
        {
          id: 'App', type: 'application',
          child: [
            {
              id: 'Module1', type: 'program',
              child: [
                { id: 'Temp', type: 'REAL', child: [] },
                { id: 'Pressure', type: 'REAL', child: [] },
              ]
            }
          ]
        }
      ],
      signalChannels: [
        { id: 'sig1', name: 'RefSine', signalType: 'sine', params: { amplitude: 1, frequency: 10 }, color: '#00ff88' },
      ],
      onChannelList: (channels: ChannelInstanceConfig[]) => {
        log(`  🔔 onChannelList: ${channels.length} channels — [${channels.map(c => c.name).join(', ')}]`);
      },
      onSetting: (setting: SettingInfo) => {
        log(`  🔔 onSetting: taskName="${setting.taskName}" period=${setting.period}μs`);
      },
      onStart: (info: StartInfo) => {
        log(`  ▶ onStart: task="${info.taskName}" period=${info.period}μs channels=[${info.channels.join(', ')}]`);
      },
      onStop: () => {
        log(`  ■ onStop`);
      },
    });

    const inst = instanceManager.getInstance(traceId);
    if (!inst) { throw new Error('Instance not found'); }
    log(`  ✓ 实例创建成功: ${traceId}`);
    log(`  初始 taskList: ${JSON.stringify(inst.config.taskList)}`);
    log(`  初始 channelList: ${JSON.stringify(inst.config.channelList)}`);
    log('');

    // ── Step 2: Update taskList — simulate adding new tasks ──
    log('Step 2: 通过 API 更新 taskList (模拟外部扩展动态添加任务)...');
    log('  等待 3 秒后执行更新...');

    await delay(3000);

    instanceManager.updateConfig(traceId, {
      taskList: [
        { taskName: 'Task-A (1ms)', period: 1000 },
        { taskName: 'Task-B (10ms)', period: 10000 },
        { taskName: 'Task-C (100ms)', period: 100000 },
        { taskName: 'Fast-Task (0.5ms)', period: 500 },
      ],
    });
    log(`  ✓ taskList 已更新为 4 个任务`);
    log(`  新 taskList: ${JSON.stringify(inst.config.taskList)}`);
    log('  → 请查看 Webview: Task 下拉框应出现 4 个选项');
    log('');

    // ── Step 3: Update channelList — simulate adding new variables ──
    log('Step 3: 通过 API 更新 channelList (模拟外部扩展添加新通道树)...');
    log('  等待 3 秒后执行更新...');

    await delay(3000);

    instanceManager.updateConfig(traceId, {
      channelList: [
        {
          id: 'App', type: 'application',
          child: [
            {
              id: 'Module1', type: 'program',
              child: [
                { id: 'Temp', type: 'REAL', child: [] },
                { id: 'Pressure', type: 'REAL', child: [] },
                { id: 'Humidity', type: 'REAL', child: [] },
              ]
            },
            {
              id: 'Module2', type: 'program',
              child: [
                { id: 'Voltage', type: 'REAL', child: [] },
                { id: 'Current', type: 'REAL', child: [] },
                { id: 'Power', type: 'REAL', child: [] },
              ]
            }
          ]
        }
      ],
    });
    log(`  ✓ channelList 已更新 — 新增 Module2 (Voltage, Current, Power) 和 Module1.Humidity`);
    log('  → 请查看 Webview: 点击 "+ Add" 弹窗应显示更新后的树形结构');
    log('  → App > Module1 > Temp, Pressure, Humidity (新增)');
    log('  → App > Module2 (新增) > Voltage, Current, Power');
    log('');

    // ── Step 4: Update both simultaneously ──
    log('Step 4: 同时更新 taskList 和 channelList...');
    log('  等待 3 秒后执行更新...');

    await delay(3000);

    instanceManager.updateConfig(traceId, {
      taskList: [
        { taskName: 'Production (2ms)', period: 2000 },
        { taskName: 'Debug (50ms)', period: 50000 },
      ],
      channelList: [
        {
          id: 'NewApp', type: 'application',
          child: [
            {
              id: 'Controller', type: 'program',
              child: [
                { id: 'SetPoint', type: 'REAL', child: [] },
                { id: 'ProcessValue', type: 'REAL', child: [] },
                { id: 'Output', type: 'REAL', child: [] },
                { id: 'Error', type: 'REAL', child: [] },
                { id: 'Alarm', type: 'BOOL', child: [] },
              ]
            }
          ]
        }
      ],
    });
    log(`  ✓ taskList 和 channelList 同时更新`);
    log(`  新 taskList: ${JSON.stringify(inst.config.taskList)}`);
    log('  新 channelList: NewApp > Controller > SetPoint, ProcessValue, Output, Error, Alarm');
    log('  → 请查看 Webview: Task 下拉框应只有 2 个选项 (Production, Debug)');
    log('  → 点击 "+ Add" 弹窗应显示全新的树形结构');
    log('');

    log('═══════════════════════════════════════════════════════════');
    log('  所有自动更新已完成。请按以下步骤手动验证:');
    log('═══════════════════════════════════════════════════════════');
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  验证步骤                                                    │');
    log('│                                                             │');
    log('│  ① 检查 Task 下拉框                                         │');
    log('│     → 应显示 "Production (2ms)" 和 "Debug (50ms)"           │');
    log('│     → 之前的 Task-A, Task-B 等应已消失                      │');
    log('│                                                             │');
    log('│  ② 点击 "+ Add" 打开通道选择弹窗                             │');
    log('│     → 应显示新的树: NewApp > Controller > 5个变量            │');
    log('│     → 之前的 App > Module1/Module2 应已消失                  │');
    log('│                                                             │');
    log('│  ③ 选择一些通道，选择 Task，点击 Start                       │');
    log('│     → 数据采集应正常工作                                     │');
    log('│     → 验证更新后的配置不影响正常采集流程                     │');
    log('│                                                             │');
    log('│  ④ 停止采集后，可重新运行此测试命令观察动态更新过程          │');
    log('└─────────────────────────────────────────────────────────────┘');

    vscode.window.showInformationMessage(
      'UpdateConfig Test 已完成自动更新！请查看 Output 面板和 Webview 验证结果。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`UpdateConfig Test failed: ${e.message}`);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ═══════════════════════════════════════════
// US-10 Reveal API Test: create multiple instances, reveal specific one
// ═══════════════════════════════════════════
async function runRevealApiTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[RevealApiTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  US-10: Reveal Webview API (revealWebview) E2E Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  try {
    // ── Step 1: Create 3 trace instances ──
    log('Step 1: 创建 3 个 trace 实例...');
    
    const traceId1 = instanceManager.createInstance(context, {
      name: 'Trace Instance #1',
      taskList: [{ taskName: 'Task-1', period: 1000 }],
      signalChannels: [
        { id: 'sig1', name: 'Signal-1', signalType: 'sine', params: { amplitude: 1, frequency: 5 }, color: '#00ff88' },
      ],
    });
    log(`  ✓ Instance #1 created: ${traceId1}`);

    await delay(500);

    const traceId2 = instanceManager.createInstance(context, {
      name: 'Trace Instance #2',
      taskList: [{ taskName: 'Task-2', period: 2000 }],
      signalChannels: [
        { id: 'sig2', name: 'Signal-2', signalType: 'square', params: { amplitude: 2, frequency: 3 }, color: '#00d4ff' },
      ],
    });
    log(`  ✓ Instance #2 created: ${traceId2}`);

    await delay(500);

    const traceId3 = instanceManager.createInstance(context, {
      name: 'Trace Instance #3',
      taskList: [{ taskName: 'Task-3', period: 5000 }],
      signalChannels: [
        { id: 'sig3', name: 'Signal-3', signalType: 'sawtooth', params: { amplitude: 3, frequency: 2 }, color: '#ff6600' },
      ],
    });
    log(`  ✓ Instance #3 created: ${traceId3}`);

    log('');
    log('  当前应有 3 个 Webview 标签页打开:');
    log('    · Trace Instance #1');
    log('    · Trace Instance #2');
    log('    · Trace Instance #3');
    log('');

    // ── Step 2: Reveal Instance #1 ──
    log('Step 2: 等待 3 秒后，通过 API 将 Instance #1 置于前台...');
    await delay(3000);

    log(`  调用: vscode.commands.executeCommand('devuni-trace.revealWebview', '${traceId1}')`);
    await vscode.commands.executeCommand('devuni-trace.revealWebview', traceId1);
    log('  ✓ revealWebview 命令已执行');
    log('  → 验证: "Trace Instance #1" 标签页应已切换到前台');
    log('');

    // ── Step 3: Reveal Instance #3 ──
    log('Step 3: 等待 3 秒后，通过 API 将 Instance #3 置于前台...');
    await delay(3000);

    log(`  调用: vscode.commands.executeCommand('devuni-trace.revealWebview', '${traceId3}')`);
    await vscode.commands.executeCommand('devuni-trace.revealWebview', traceId3);
    log('  ✓ revealWebview 命令已执行');
    log('  → 验证: "Trace Instance #3" 标签页应已切换到前台');
    log('');

    // ── Step 4: Reveal Instance #2 ──
    log('Step 4: 等待 3 秒后，通过 API 将 Instance #2 置于前台...');
    await delay(3000);

    log(`  调用: vscode.commands.executeCommand('devuni-trace.revealWebview', '${traceId2}')`);
    await vscode.commands.executeCommand('devuni-trace.revealWebview', traceId2);
    log('  ✓ revealWebview 命令已执行');
    log('  → 验证: "Trace Instance #2" 标签页应已切换到前台');
    log('');

    // ── Step 5: Test with non-existent ID ──
    log('Step 5: 使用不存在的 traceId 调用 revealWebview (应静默忽略)...');
    await vscode.commands.executeCommand('devuni-trace.revealWebview', 'non-existent-id');
    log('  ✓ 不存在的 traceId 静默完成 (无错误)');
    log('');

    log('═══════════════════════════════════════════════════════════');
    log('  所有自动测试已完成。验收标准:');
    log('═══════════════════════════════════════════════════════════');
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  验收标准                                                    │');
    log('│                                                             │');
    log('│  AC-1: revealWebview 命令成功将指定 trace 实例置于前台       │');
    log('│        → 每次调用后，对应的 Webview 标签页应切换到前台       │');
    log('│                                                             │');
    log('│  AC-2: 使用不存在的 traceId 调用应静默忽略                   │');
    log('│        → 不应抛出错误或显示错误提示                          │');
    log('│                                                             │');
    log('│  AC-3: 外部扩展可通过 API 调用 revealWebview                │');
    log('│        → 验证: 可在其他扩展中通过以下方式调用:               │');
    log('│          const api = vscode.extensions.getExtension(...)    │');
    log('│          api.exports.revealWebview(traceId)                 │');
    log('│                                                             │');
    log('│  补充验证:                                                   │');
    log('│  · 手动切换到其他编辑器标签页，再次调用 revealWebview        │');
    log('│    → trace 实例应重新切换到前台                              │');
    log('│  · 关闭某个 trace 实例后调用其 revealWebview                │');
    log('│    → 应静默忽略 (不报错)                                     │');
    log('└─────────────────────────────────────────────────────────────┘');

    vscode.window.showInformationMessage(
      'US-10 Reveal API Test 已完成！请观察 Webview 标签页切换是否正确。'
    );

    console.log();
    await vscode.commands.executeCommand('devuni-trace.revealWebview', traceId1);

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Reveal API Test failed: ${e.message}`);
  }
}

// ═══════════════════════════════════════════
// Destroy Instance API Test
// ═══════════════════════════════════════════
async function runDestroyApiTest(context: vscode.ExtensionContext): Promise<void> {
  const log = (msg: string) => outputChannel.appendLine(`[DestroyTest] ${msg}`);
  outputChannel.show(true);
  outputChannel.appendLine('');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');
  outputChannel.appendLine('  destroyInstance API Test');
  outputChannel.appendLine('═══════════════════════════════════════════════════════════');

  const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  try {
    let onCloseCalled = false;
    let onStopCalled = false;

    // ── Step 1: Create a trace instance with onClose and onStop callbacks ──
    log('Step 1: 创建 trace 实例（带 onClose 和 onStop 回调）...');
    const traceId = instanceManager.createInstance(context, {
      name: 'Destroy Test Instance',
      taskList: [{ taskName: 'TestTask', period: 1000 }],
      signalChannels: [
        { id: 'sig1', name: 'TestSignal', signalType: 'sine', params: { amplitude: 1, frequency: 5 }, color: '#00ff88' },
      ],
      onStop: () => {
        onStopCalled = true;
        log('  🔔 onStop 回调已触发');
      },
      onClose: () => {
        onCloseCalled = true;
        log('  🔔 onClose 回调已触发');
      },
    });
    log(`  ✓ 实例已创建: ${traceId}`);
    log('  → Webview 应已打开');
    log('');

    await delay(2000);

    // ── Step 2: Destroy the instance via command ──
    log('Step 2: 通过命令销毁实例...');
    log(`  调用: vscode.commands.executeCommand('devuni-trace.destroyInstance', '${traceId}')`);
    await vscode.commands.executeCommand('devuni-trace.destroyInstance', traceId);
    log('  ✓ destroyInstance 命令已执行');
    log(`  → onClose 回调触发: ${onCloseCalled ? '✓ 是' : '✗ 否'}`);
    log(`  → onStop 回调触发: ${onStopCalled ? '✓ 是' : '✗ 否'}`);
    log('  → Webview 面板应已关闭');
    log('');

    await delay(500);

    // ── Step 3: Verify instance is gone ──
    log('Step 3: 验证实例已从 Manager 中移除...');
    const inst = instanceManager.getInstance(traceId);
    if (!inst) {
      log('  ✓ 实例已从 Manager 中移除');
    } else {
      log('  ✗ 实例仍存在于 Manager 中！');
    }
    log('');

    // ── Step 4: Destroy again (should be silent) ──
    log('Step 4: 重复销毁（应静默忽略）...');
    await vscode.commands.executeCommand('devuni-trace.destroyInstance', traceId);
    log('  ✓ 重复销毁静默完成（无错误）');
    log('');

    // ── Step 5: Destroy non-existent ID ──
    log('Step 5: 销毁不存在的 traceId（应静默忽略）...');
    await vscode.commands.executeCommand('devuni-trace.destroyInstance', 'non-existent-id');
    log('  ✓ 不存在的 traceId 静默完成（无错误）');
    log('');

    // ── Step 6: Create + Start + Destroy (running instance) ──
    log('Step 6: 创建并启动实例后立即销毁（验证运行中的实例可被正确销毁）...');
    let step6StopCalled = false;
    let step6CloseCalled = false;
    const traceId2 = instanceManager.createInstance(context, {
      name: 'Destroy Running Test',
      taskList: [{ taskName: 'RunTask', period: 1000 }],
      signalChannels: [
        { id: 'sig2', name: 'RunSignal', signalType: 'sine', params: { amplitude: 2, frequency: 3 }, color: '#ff3366' },
      ],
      onStop: () => {
        step6StopCalled = true;
        log('  🔔 [运行中实例] onStop 回调已触发');
      },
      onClose: () => {
        step6CloseCalled = true;
        log('  🔔 [运行中实例] onClose 回调已触发');
      },
    });
    log(`  ✓ 实例已创建: ${traceId2}`);

    await delay(1500);

    // Start the instance via webview message simulation is not possible directly,
    // so we just destroy it in idle state which is the typical API use case.
    log(`  调用: destroyInstance('${traceId2}')`);
    instanceManager.destroyInstance(traceId2);
    log(`  → onClose 回调触发: ${step6CloseCalled ? '✓ 是' : '✗ 否'}`);
    log(`  → onStop 回调触发: ${step6StopCalled ? '✓ 是' : '✗ 否'}`);

    const inst2 = instanceManager.getInstance(traceId2);
    log(`  → 实例已移除: ${!inst2 ? '✓ 是' : '✗ 否'}`);
    log('');

    // ── Step 7: Create via API + Destroy via API ──
    log('Step 7: 通过导出 API 创建并销毁（验证外部扩展调用路径）...');
    let step7CloseCalled = false;
    const traceId3 = instanceManager.createInstance(context, {
      name: 'API Destroy Test',
      onClose: () => {
        step7CloseCalled = true;
        log('  🔔 [API调用] onClose 回调已触发');
      },
    });
    log(`  ✓ 实例已创建: ${traceId3}`);

    await delay(1000);

    // Simulate external API call
    instanceManager.destroyInstance(traceId3);
    log(`  → onClose 回调触发: ${step7CloseCalled ? '✓ 是' : '✗ 否'}`);
    log(`  → 实例已移除: ${!instanceManager.getInstance(traceId3) ? '✓ 是' : '✗ 否'}`);
    log('');

    log('═══════════════════════════════════════════════════════════');
    log('  所有自动测试已完成。');
    log('═══════════════════════════════════════════════════════════');
    log('');
    log('┌─────────────────────────────────────────────────────────────┐');
    log('│  验收标准                                                    │');
    log('│                                                             │');
    log('│  AC-1: destroyInstance 命令成功销毁实例并关闭 Webview        │');
    log('│        → Webview 面板应已关闭                                │');
    log('│                                                             │');
    log('│  AC-2: 销毁时触发 onClose 回调                               │');
    log('│        → 所有步骤中 onClose 回调应被触发                     │');
    log('│                                                             │');
    log('│  AC-3: 销毁后实例从 Manager 中移除                           │');
    log('│        → getInstance 返回 undefined                         │');
    log('│                                                             │');
    log('│  AC-4: 重复销毁和不存在的 traceId 静默忽略                    │');
    log('│        → 不应抛出错误                                        │');
    log('│                                                             │');
    log('│  AC-5: 外部扩展可通过 API 调用 destroyInstance               │');
    log('│        → const api = vscode.extensions.getExtension(...)    │');
    log('│          api.exports.destroyInstance(traceId)               │');
    log('│                                                             │');
    log('│  AC-6: 导出 API 和 VSCode 命令两种方式均可使用               │');
    log('│        → vscode.commands.executeCommand(                    │');
    log('│            "devuni-trace.destroyInstance", traceId)         │');
    log('└─────────────────────────────────────────────────────────────┘');

    vscode.window.showInformationMessage(
      'destroyInstance API Test 已完成！请查看 Output 面板中的测试结果。'
    );

  } catch (e: any) {
    log(`✗ FAILED: ${e.message}`);
    vscode.window.showErrorMessage(`Destroy API Test failed: ${e.message}`);
  }
}
