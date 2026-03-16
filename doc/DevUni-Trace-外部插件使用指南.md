# DevUni Trace — 外部 VS Code 插件使用指南

本文档面向需要集成 DevUni Trace 时序数据可视化功能的 VS Code 扩展开发者。

---

## 目录

- [1. 概述](#1-概述)
- [2. 快速开始](#2-快速开始)
- [3. API 参考](#3-api-参考)
- [4. 通道管理](#4-通道管理)
- [5. 数据推送](#5-数据推送)
- [6. 回调与事件](#6-回调与事件)
- [7. 配置持久化](#7-配置持久化)
- [8. 实例生命周期管理](#8-实例生命周期管理)
- [9. 完整示例](#9-完整示例)
- [10. 注意事项](#10-注意事项)
- [更新记录](#更新记录)

---

## 1. 概述

DevUni Trace 是一个 VS Code 扩展，提供实时时序数据的示波器式可视化。外部插件可以通过其 API：

- 打开 Trace 可视化面板
- 提供树形通道列表供用户选择
- 推送外部采集数据进行实时渲染
- 预配置信号发生器通道用于测试
- 接收通道/设置/关闭变更的回调通知
- 恢复之前保存的通道配置
- 停止采集、显示/隐藏面板、销毁实例

### 扩展标识

- **Extension ID**: `devuni-trace`
- **Package Name**: `devuni-trace`

---

## 2. 快速开始

### 2.1 获取 API

```typescript
import * as vscode from 'vscode';

// 激活 DevUni Trace 扩展并获取 API
const traceExt = vscode.extensions.getExtension('devuni-trace');
if (!traceExt) {
  vscode.window.showErrorMessage('DevUni Trace 扩展未安装');
  return;
}

const traceApi = traceExt.isActive ? traceExt.exports : await traceExt.activate();
```

### 2.2 API 方法

```typescript
interface DevUniTraceAPI {
  /** 创建并打开一个 Trace 实例，返回 traceId */
  openTraceViewer(config?: TraceConfig): string;

  /** 更新已有实例的配置（运行中不可调用） */
  updateConfig(traceId: string, config: Partial<TraceConfig>): boolean;

  /** 向指定实例推送外部数据 */
  pushData(traceId: string, data: PushDataPayload): void;

  /** 停止指定实例的数据采集（等效于用户点击 Stop） */
  stopTrace(traceId: string): Promise<void>;

  /** 将指定实例的 Webview 面板置于前台 */
  revealWebview(traceId: string): void;

  /** 销毁指定实例（关闭 Webview + 释放所有资源） */
  destroyInstance(traceId: string): void;
}
```

### 2.3 最小示例

```typescript
// 打开一个空的 Trace Viewer
const traceId = traceApi.openTraceViewer({ name: 'My Trace' });
```

---

## 3. API 参考

### 3.1 TraceConfig

创建 Trace 实例时的完整配置对象。所有属性（除 `name` 外）均为可选。

```typescript
interface TraceConfig {
  /** 实例显示名称（面板标题） */
  name: string;

  /** 可选的任务列表，用户在 Webview 中选择 */
  taskList?: TaskInfo[];

  /** 树形通道结构，供用户在 Webview 中浏览和选择 */
  channelList?: ChannelTree[];

  /** 预保存的通道实例配置，用于恢复之前的状态 */
  channelInstances?: ChannelInstanceConfig[];

  /** 预配置的信号发生器通道（用于测试或参考信号） */
  signalChannels?: SignalChannelConfig[];

  /** 用户点击 Start 时的回调 */
  onStart?: (info: StartInfo) => void;

  /** 用户点击 Stop 时的回调 */
  onStop?: () => void;

  /** 通道列表变更时的回调（添加/删除/修改通道） */
  onChannelList?: (channels: ChannelInstanceConfig[]) => void;

  /** 设置变更时的回调（Task/Period 修改，防抖 300ms） */
  onSetting?: (setting: SettingInfo) => void;

  /** Webview 关闭时的回调（用户关闭面板或调用 destroyInstance 时触发） */
  onClose?: () => void;
}
```

### 3.2 TaskInfo

```typescript
interface TaskInfo {
  taskName: string;   // 任务名称，显示在下拉框中
  period: number;     // 采样周期（微秒）
}
```

### 3.3 ChannelTree

树形通道结构。非叶子节点用于组织层级，叶子节点（`child` 为空数组或 `undefined`）代表可选择的通道。

```typescript
interface ChannelTree {
  /** 节点标识，同级唯一 */
  id: string;
  /** 节点类型：'application'/'program' 用于分层，IEC 类型用于叶子节点 */
  type: string;
  /** 子节点列表，叶子节点为空数组或 undefined */
  child?: ChannelTree[];
}
```

**叶子节点的 `type` 字段**支持 IEC 61131-3 数据类型自动推断：

| type 值 | 推断行为 |
|---------|---------|
| `BOOL` | 阶梯线 (step)，临界值 0/1 |
| `SINT`, `INT`, `DINT`, `LINT` | 直线 (line)，根据类型范围设置默认临界值 |
| `USINT`, `UINT`, `UDINT`, `ULINT` | 直线 (line)，根据类型范围设置默认临界值 |
| `BYTE`, `WORD`, `DWORD`, `LWORD` | 直线 (line)，根据位宽设置默认临界值 |
| `REAL`, `LREAL` | 直线 (line)，无默认临界值 |
| `variable` | 直线 (line)，**不进行类型推断** |
| 其他 | 直线 (line)，无默认临界值 |

**示例**：

```typescript
const channelList: ChannelTree[] = [
  {
    id: 'App-00', type: 'application',
    child: [
      {
        id: 'Pou-00', type: 'program',
        child: [
          { id: 'counter', type: 'INT', child: [] },
          { id: 'temperature', type: 'REAL', child: [] },
          { id: 'flag', type: 'BOOL', child: [] },
        ]
      }
    ]
  }
];
// 用户选择 counter 后，自动生成：
// path = "App-00.Pou-00.counter"
// dataType = "INT"
// lineStyle = "line" (推断), criticalUpper = 32767, criticalLower = -32768
```

### 3.4 ChannelInstanceConfig

通道的完整配置对象。用于以下场景：
- `TraceConfig.channelInstances`：创建实例时恢复通道配置
- `onChannelList` 回调参数：当前全量通道列表
- meta.json 通道记录

```typescript
interface ChannelInstanceConfig {
  /** 唯一标识，树形路径（如 'App-00.Pou-00.counter'） */
  path: string;
  /** 显示名称（叶子节点 id） */
  name: string;
  /** 曲线颜色（十六进制，如 '#00ff88'） */
  color: string;
  /** 连线方式 */
  lineStyle: 'scatter' | 'line' | 'step';
  /** 临界上限值，null 表示不启用 */
  criticalUpper: number | null;
  /** 临界上限线颜色 */
  criticalUpperColor: string;
  /** 临界下限值，null 表示不启用 */
  criticalLower: number | null;
  /** 临界下限线颜色 */
  criticalLowerColor: string;
  /** 是否启用报警着色 */
  alarmEnabled: boolean;
  /** IEC 61131-3 数据类型（自动从 channelTree 推断） */
  dataType?: string;
  /** 信号发生器通道专用：信号类型（外部通道为 undefined） */
  signalType?: 'sine' | 'line' | 'square' | 'sawtooth' | 'am' | 'fm';
  /** 信号发生器通道专用：信号参数（外部通道为 undefined） */
  signalParams?: Record<string, number>;
}
```

### 3.5 SignalChannelConfig

预配置的信号发生器通道。

```typescript
interface SignalChannelConfig {
  id: string;
  name: string;
  signalType: 'sine' | 'line' | 'square' | 'sawtooth' | 'am' | 'fm';
  params: {
    amplitude?: number;    // 振幅（默认 1）
    frequency?: number;    // 频率 Hz（默认 1）
    phase?: number;        // 相位 rad（默认 0）
    offset?: number;       // 偏移（默认 0）
    value?: number;        // 常量值（line 类型）
    duty?: number;         // 占空比（square 类型，0~1）
    carrierFreq?: number;  // 载波频率（AM/FM 类型）
    modFreq?: number;      // 调制频率
    modDepth?: number;     // 调制深度（AM）
    modIndex?: number;     // 调制指数（FM）
  };
  color?: string;          // 曲线颜色，默认从霓虹色板依次分配
}
```

### 3.6 StartInfo / SettingInfo

```typescript
/** onStart 回调参数 */
interface StartInfo {
  channels: string[];   // 外部通道的 path 列表
  period: number;       // 采样周期（微秒）
  taskName: string;     // 用户选择的任务名
}

/** onSetting 回调参数 */
interface SettingInfo {
  taskName: string;     // 当前任务名（从 taskList 中选择）
  period: number;       // 当前采样周期（微秒）
}
```

> ⚠️ 采样周期不再支持手动输入，`taskName` 始终为 `taskList` 中某个任务的名称。

### 3.7 PushDataPayload

```typescript
interface PushDataPayload {
  /** key: 通道 path, value: [采样索引, 数值] 对的数组 */
  [channelPath: string]: [number, number][];
}
```

---

## 4. 通道管理

### 4.1 通道类型

DevUni Trace 支持两种通道：

| 类型 | 说明 | 数据来源 |
|------|------|----------|
| **信号发生器通道** | 内置信号生成器，用于测试或参考 | 自动生成 |
| **外部通道** | 来自外部插件的实时数据 | 通过 `pushData` 推送 |

### 4.2 提供通道列表

通过 `channelList` 提供树形通道结构，用户在 Webview 中浏览和选择：

```typescript
traceApi.openTraceViewer({
  name: 'PLC Monitor',
  channelList: [
    {
      id: 'PLC1', type: 'application',
      child: [
        {
          id: 'MainProgram', type: 'program',
          child: [
            { id: 'MotorSpeed', type: 'REAL', child: [] },
            { id: 'MotorCurrent', type: 'REAL', child: [] },
            { id: 'RunningFlag', type: 'BOOL', child: [] },
          ]
        }
      ]
    }
  ]
});
```

用户选择后的通道 path 格式为 `PLC1.MainProgram.MotorSpeed`（各级 `id` 以 `.` 连接）。

### 4.3 动态更新通道列表

实例创建后，可以动态更新通道列表：

```typescript
traceApi.updateConfig(traceId, {
  channelList: newChannelTree,
});
```

> ⚠️ `updateConfig` 不能在运行状态下调用。

---

## 5. 数据推送

### 5.1 基本流程

1. 用户在 Webview 中选择外部通道并点击 Start
2. `onStart` 回调被触发，携带用户选择的通道 path 列表和采样周期
3. 外部插件开始采集并通过 `pushData` 推送数据
4. 用户点击 Stop 时，`onStop` 回调被触发

### 5.2 推送数据格式

```typescript
traceApi.pushData(traceId, {
  // key 是通道的 path（与 onStart 中收到的一致）
  'PLC1.MainProgram.MotorSpeed': [
    [0, 1500.0],    // [采样索引, 数值]
    [1, 1502.3],
    [2, 1498.7],
  ],
  'PLC1.MainProgram.MotorCurrent': [
    [0, 3.2],
    [1, 3.5],
    [2, 3.1],
  ],
});
```

**采样索引**为单调递增的整数，每次推送的起始索引应接续上一批次。

### 5.3 推送频率

建议按照实际采样周期批量推送，每批 10~100 个采样点，推送间隔 50~200ms。过高的推送频率会增加 UI 渲染负担。

---

## 6. 回调与事件

### 6.1 onStart — 开始采集

用户点击 Start 按钮时触发。

```typescript
traceApi.openTraceViewer({
  name: 'My Trace',
  channelList: [...],
  onStart: (info) => {
    console.log(`Task: ${info.taskName}, Period: ${info.period}μs`);
    console.log(`Channels to acquire: ${info.channels.join(', ')}`);

    // 在此启动数据采集，使用 info.channels 确定需要采集的通道
    startAcquisition(info.channels, info.period);
  },
});
```

### 6.2 onStop — 停止采集

```typescript
onStop: () => {
  stopAcquisition();
},
```

### 6.3 onChannelList — 通道变更通知

以下操作会触发：
- 用户添加/删除外部通道
- 用户修改通道配置（颜色、线型、临界值、报警）
- 用户添加/删除/修改信号发生器通道

```typescript
onChannelList: (channels) => {
  // channels 包含所有通道（信号 + 外部）的完整配置
  for (const ch of channels) {
    if (ch.signalType) {
      // 信号发生器通道
      console.log(`Signal: ${ch.name} [${ch.signalType}]`, ch.signalParams);
    } else {
      // 外部通道
      console.log(`External: ${ch.name} [${ch.dataType}] path=${ch.path}`);
    }
  }

  // 典型用法：保存通道配置以便下次恢复
  savedChannelInstances = channels.filter(ch => !ch.signalType);
},
```

> ⚠️ 通过 `channelInstances` 初始加载的通道不会触发此回调，仅用户主动操作才会触发。

### 6.4 onSetting — 设置变更通知

用户修改 Task 下拉框时触发（防抖 300ms）。

```typescript
onSetting: (setting) => {
  console.log(`Task: ${setting.taskName}, Period: ${setting.period}μs`);
  // 保存设置以便下次恢复
  savedTaskName = setting.taskName;
  savedPeriod = setting.period;
},
```

---

## 7. 配置持久化

### 7.1 保存与恢复通道配置

通过 `onChannelList` 回调保存配置，下次创建时通过 `channelInstances` 恢复：

```typescript
// ===== 保存 =====
let savedInstances: ChannelInstanceConfig[] = [];

const traceId = traceApi.openTraceViewer({
  name: 'My Trace',
  channelList: [...],
  onChannelList: (channels) => {
    // 保存外部通道配置（过滤掉信号发生器通道）
    savedInstances = channels.filter(ch => !ch.signalType);
    // 持久化到 globalState 或文件
    context.globalState.update('traceChannels', savedInstances);
  },
});

// ===== 恢复 =====
const restored = context.globalState.get<ChannelInstanceConfig[]>('traceChannels');

traceApi.openTraceViewer({
  name: 'My Trace',
  channelList: [...],
  channelInstances: restored,  // 恢复之前的通道配置
  onChannelList: (channels) => {
    // 继续保存
  },
});
```

### 7.2 恢复行为

- 恢复的通道直接出现在 External Channels 列表中，无需用户手动添加
- 通道的颜色、线型、临界值、报警等配置完整恢复
- `dataType` 自动从 `channelList` 树中解析（如果未显式提供）
- 如果通道的 `path` 在当前 `channelList` 树中不存在，通道仍然保留但标记为灰色 **"不可用"**
- 初始恢复不会触发 `onChannelList` 回调

### 7.3 数据导出与导入

- 采集停止后，可通过 Webview 的 **"Export Data"** 按钮将数据导出为 `.traceData` 压缩文件
- 通过 **"Load History"** 按钮选择 `.traceData` 文件导入历史数据
- 导出过程显示进度条，异步执行不阻塞 UI
- `trace-data` 目录下的旧 session 在每次新采集开始时自动清理（锁文件机制保护活跃 session）

---

## 8. 实例生命周期管理

### 8.1 完整生命周期

```
openTraceViewer  →  updateConfig  →  pushData  →  stopTrace  →  destroyInstance
     创建              配置更新         数据推送       停止采集        销毁实例
                                                       ↑
                                            revealWebview (面板控制)
```

### 8.2 停止采集（stopTrace）

外部插件可主动停止指定实例的数据采集，无需用户在 Webview 中点击 Stop：

```typescript
// 通过导出 API
traceApi.stopTrace(traceId);

// 或通过 VSCode 命令
await vscode.commands.executeCommand('devuni-trace.stopTrace', traceId);
```

- 流程与 Webview Stop 按钮完全一致（停止信号发生器/外部源、endSession、触发 `onStop` 回调）
- traceId 不存在或实例未运行时静默忽略

### 8.3 显示面板（revealWebview）

将指定实例的 Webview 切换到前台：

```typescript
traceApi.revealWebview(traceId);
```

- Webview 已打开 → 切换到前台
- Webview 已关闭 → 重新创建并打开
- traceId 不存在时静默忽略

### 8.4 销毁实例（destroyInstance）

彻底销毁 trace 实例，关闭 Webview 并释放所有资源：

```typescript
// 通过导出 API
traceApi.destroyInstance(traceId);

// 或通过 VSCode 命令
await vscode.commands.executeCommand('devuni-trace.destroyInstance', traceId);
```

- 停止正在运行的数据采集（如有）
- 关闭 Webview 面板
- 触发 `onClose` 回调（如已配置）
- 从内部 Manager 中移除实例引用
- traceId 不存在时静默忽略，重复调用幂等

### 8.5 onClose — Webview 关闭回调

当 trace 实例的 Webview 面板被关闭时（用户手动关闭、调用 `destroyInstance`、VS Code 窗口关闭），`onClose` 回调被触发：

```typescript
traceApi.openTraceViewer({
  name: 'My Trace',
  onClose: () => {
    console.log('Trace webview closed, cleaning up...');
    // 清理外部资源、更新状态等
  },
});
```

- 在内部清理完成后触发
- 回调中的异常被 catch，不影响清理流程
- 可通过 `updateConfig({ onClose: ... })` 动态更新

---

## 9. 完整示例

以下示例展示了一个完整的外部插件集成场景：

```typescript
import * as vscode from 'vscode';

// TypeScript 类型声明（从 DevUni Trace 的 IDataSource.ts 复制或引用）
interface TraceConfig {
  name: string;
  taskList?: { taskName: string; period: number }[];
  channelList?: ChannelTree[];
  channelInstances?: ChannelInstanceConfig[];
  signalChannels?: SignalChannelConfig[];
  onStart?: (info: { channels: string[]; period: number; taskName: string }) => void;
  onStop?: () => void;
  onChannelList?: (channels: ChannelInstanceConfig[]) => void;
  onSetting?: (setting: { taskName: string; period: number }) => void;
  onClose?: () => void;
}

interface ChannelTree { id: string; type: string; child?: ChannelTree[]; }
interface ChannelInstanceConfig {
  path: string; name: string; color: string;
  lineStyle: 'scatter' | 'line' | 'step';
  criticalUpper: number | null; criticalUpperColor: string;
  criticalLower: number | null; criticalLowerColor: string;
  alarmEnabled: boolean; dataType?: string;
  signalType?: string; signalParams?: Record<string, number>;
}
interface SignalChannelConfig {
  id: string; name: string;
  signalType: 'sine' | 'line' | 'square' | 'sawtooth' | 'am' | 'fm';
  params: Record<string, number>; color?: string;
}
interface PushDataPayload { [channelPath: string]: [number, number][]; }

// ─── 主逻辑 ───
let traceId: string | undefined;
let acquisitionTimer: NodeJS.Timeout | undefined;
let sampleIndex = 0;

export async function activate(context: vscode.ExtensionContext) {

  // 1. 获取 DevUni Trace API
  const traceExt = vscode.extensions.getExtension('devuni-trace');
  if (!traceExt) { return; }
  const traceApi = traceExt.isActive ? traceExt.exports : await traceExt.activate();

  // 2. 读取上次保存的通道配置
  const savedInstances = context.globalState.get<ChannelInstanceConfig[]>('myTrace.channels');

  // 3. 注册命令打开 Trace
  context.subscriptions.push(
    vscode.commands.registerCommand('myExtension.openTrace', () => {

      traceId = traceApi.openTraceViewer({
        name: 'PLC Data Monitor',

        // ── 任务列表 ──
        taskList: [
          { taskName: 'Fast Cycle', period: 1000 },   // 1ms
          { taskName: 'Slow Cycle', period: 10000 },   // 10ms
        ],

        // ── 通道树 ──
        channelList: [
          {
            id: 'PLC1', type: 'application',
            child: [
              {
                id: 'Drive', type: 'program',
                child: [
                  { id: 'Speed', type: 'REAL', child: [] },
                  { id: 'Current', type: 'REAL', child: [] },
                  { id: 'Position', type: 'DINT', child: [] },
                  { id: 'Error', type: 'BOOL', child: [] },
                ]
              }
            ]
          }
        ],

        // ── 恢复上次的通道选择 ──
        channelInstances: savedInstances,

        // ── 参考信号（用于对比） ──
        signalChannels: [
          {
            id: 'ref', name: 'RefSignal',
            signalType: 'sine',
            params: { amplitude: 100, frequency: 5 },
            color: '#00d4ff',
          },
        ],

        // ── 回调 ──
        onStart: (info) => {
          console.log(`[MyExt] Start: task=${info.taskName}, period=${info.period}μs`);
          console.log(`[MyExt] Channels: ${info.channels.join(', ')}`);

          sampleIndex = 0;
          const periodMs = info.period / 1000;

          // 模拟数据采集（实际场景中替换为真实通信）
          acquisitionTimer = setInterval(() => {
            const data: PushDataPayload = {};
            for (const path of info.channels) {
              const batchSize = 10;
              const points: [number, number][] = [];
              for (let i = 0; i < batchSize; i++) {
                const t = (sampleIndex + i) * (info.period / 1e6); // 秒
                const value = Math.sin(2 * Math.PI * 2 * t) * 100;  // 模拟数据
                points.push([sampleIndex + i, value]);
              }
              data[path] = points;
              sampleIndex += 10;
            }
            traceApi.pushData(traceId!, data);
          }, periodMs * 10); // 每 10 个采样周期推送一批
        },

        onStop: () => {
          console.log('[MyExt] Stop');
          if (acquisitionTimer) {
            clearInterval(acquisitionTimer);
            acquisitionTimer = undefined;
          }
        },

        onChannelList: (channels) => {
          // 保存外部通道配置
          const extChannels = channels.filter(ch => !ch.signalType);
          context.globalState.update('myTrace.channels', extChannels);
          console.log(`[MyExt] Channels updated: ${channels.length} total`);
        },

        onSetting: (setting) => {
          console.log(`[MyExt] Setting: task=${setting.taskName}, period=${setting.period}μs`);
        },

        onClose: () => {
          console.log('[MyExt] Trace webview closed');
          traceId = undefined;
        },
      });
    })
  );

  // 4. 注册命令停止和销毁
  context.subscriptions.push(
    vscode.commands.registerCommand('myExtension.stopTrace', () => {
      if (traceId) {
        traceApi.stopTrace(traceId);
      }
    }),
    vscode.commands.registerCommand('myExtension.destroyTrace', () => {
      if (traceId) {
        traceApi.destroyInstance(traceId);
        traceId = undefined;
      }
    }),
  );
}

export function deactivate() {
  if (acquisitionTimer) {
    clearInterval(acquisitionTimer);
  }
}
```

---

## 10. 注意事项

### 10.1 taskList 要求

- 采样周期不再支持手动输入，必须通过 `taskList` 提供
- 如果 `taskList` 为空或未提供，Webview 中 Start 按钮将禁用，并显示 "No task available" 提示
- 建议始终提供至少一个 task

### 10.2 运行时限制

- `updateConfig()` 不能在运行状态（Start 之后、Stop 之前）调用
- 运行状态下 Webview 中的"添加通道"、"配置"、"删除"按钮自动禁用
- 运行状态下仍可切换分组视图和 Separate/Grouped 模式

### 10.3 通道路径格式

- 外部通道的 `path` 由树形结构各级 `id` 以 `.` 连接而成
- `path` 是通道的唯一标识，`pushData` 和 `onStart` 中使用 `path` 引用通道
- `path` 中的 `.` 是保留分隔符，`id` 中不应包含 `.`

### 10.4 颜色

- DevUni Trace 使用 20 色霓虹色板自动为新通道分配颜色
- 外部通道和信号发生器通道的颜色均可自定义
- 颜色值为十六进制格式（如 `#00ff88`）

### 10.5 数据类型推断

- 仅在用户首次从树中选择通道时触发推断
- 推断结果作为默认值，用户可通过配置面板修改
- 通过 `channelInstances` 恢复的通道，`dataType` 会从 `channelList` 树中自动解析

### 10.6 不可用通道

- 当 `channelInstances` 中某通道的 `path` 在当前 `channelList` 树中不存在时，该通道在 Webview 中显示为灰色并标注"不可用"
- 不可用通道的配置仍然保留，用户仍可删除或保持
- 当 `channelList` 更新后包含了该 path，通道自动恢复为可用状态

### 10.7 pushData 中的通道名

- `pushData` 的 key 必须使用通道的 **path**（如 `PLC1.Drive.Speed`），与 `onStart` 回调中 `info.channels` 的值一致
- 不要使用通道的 `name`（如 `Speed`），除非 path 和 name 恰好相同

### 10.8 多实例

- 可以同时创建多个 Trace 实例，每个实例有独立的 `traceId`
- `pushData`、`updateConfig`、`stopTrace`、`revealWebview`、`destroyInstance` 均通过 `traceId` 区分目标实例

### 10.9 信号发生器同步

- 当同时存在信号发生器通道和外部通道（混合模式）时，信号发生器由 `pushData` 驱动，不自行生成数据
- 每次 `pushData` 后信号发生器自动补齐数据到外部通道的最大时间戳
- 纯信号发生器模式（无外部通道）保持原有自驱动行为

---

## 附录：20 色霓虹色板

```
#00ff88, #00d4ff, #ff6600, #ff00ff, #ffff00,
#00ffcc, #ff3366, #66ff00, #3399ff, #ff9900,
#cc00ff, #00ff44, #ff0066, #00ccff, #ffcc00,
#9933ff, #33ff99, #ff3300, #0099ff, #ff66cc
```

---

## 更新记录

| 日期 | 版本 | 变更内容 |
|------|------|----------|
| 2026-03-09 | v2 (第四次迭代) | 新增 API：`stopTrace`、`revealWebview`、`destroyInstance`；新增回调：`onClose`；新增章节「实例生命周期管理」；更新 `SettingInfo` 说明（移除手动输入）；新增 taskList 要求说明；新增信号发生器同步说明；新增数据导出/导入说明；更新完整示例代码 |
| 2026-03-04 | v1 (第三次迭代) | 初始版本：`openTraceViewer`、`updateConfig`、`pushData` API；`onStart`/`onStop`/`onChannelList`/`onSetting` 回调；通道管理、数据推送、配置持久化 |
