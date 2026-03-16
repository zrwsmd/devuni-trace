# DevUniTrace - 第二次迭代 API 设计文档

本文档定义 DevUniTrace 对外暴露的所有接口，供外部 VSCode 插件集成使用。

---

## 1. 接口总览

| 命令 | 功能 | 返回值 |
|------|------|--------|
| `devuni-trace.openTraceViewer` | 创建 Trace 实例 | `traceId: string` |
| `devuni-trace.updateConfig` | 更新实例配置 | `boolean` |
| `devuni-trace.pushData` | 推送数据到指定实例 | `void` |

两种等价调用方式：
- **VSCode Commands**: 通用，任何插件可调用，零序列化（同进程）
- **Extension Exports API**: 直接函数调用，零序列化

---

## 2. VSCode Commands

### 2.1 `devuni-trace.openTraceViewer`

创建一个新的 Trace 实例，打开独立的 Webview 面板。

**参数**: `config?: TraceConfig`

```typescript
interface TraceConfig {
  /** 实例名称，Webview Tab 标题 */
  name: string;

  /** 任务列表。用户通过选择任务来确定采样周期。
   *  如果不传，用户在 Webview 中手动输入采样周期（微秒） */
  taskList?: {
    taskName: string;   // 任务名称
    period: number;     // 采样周期（微秒），相邻采样点时间戳间隔
  }[];

  /** 外部数据通道列表。用户从中选择通道添加到视图，名称只读。
   *  如果不传，则不能创建外部数据通道，只能使用信号发生器 */
  channelList?: {
    name: string;       // 通道名称
  }[];

  /** 预设信号发生器通道列表。如果提供，Webview 以这些通道作为初始通道
   *  （替代默认通道），用户仍可自由添加/删除/修改。
   *  如果不传，Webview 不创建任何默认信号发生器通道。 */
  signalChannels?: {
    id: string;         // 通道唯一 ID
    name: string;       // 通道名称
    signalType: string; // 信号类型: 'sine' | 'line' | 'square' | 'sawtooth' | 'am' | 'fm'
    params: Record<string, number>; // 信号参数（amplitude, frequency, phase, offset 等）
  }[];

  /** Start 事件回调命令 ID。用户点击 Start 时调用此命令 */
  onStart?: string;

  /** Stop 事件回调命令 ID。用户点击 Stop 或关闭 Tab 时调用此命令 */
  onStop?: string;
}
```

**返回值**: `string` — 唯一的 Trace 实例 ID

**行为**:
- 创建独立的 Webview 面板，Tab 标题为 `config.name`
- 创建独立的后端对象（CurveManager、CsvWriter 等）
- 如果不传 `config`，创建空实例（只能用信号发生器 + 手动输入周期）
- 如果传了 `signalChannels`，Webview 以这些通道作为初始信号发生器通道（替代默认通道），用户仍可自由添加/删除/修改
- 保存数据时，meta.json 中每个通道带 `type` 字段（`'signal'` 或 `'external'`），信号通道同时保存 `signalType` + `params`
- 载入历史数据时，信号通道还原到信号发生器区域（而非外部通道区域）

**调用示例**:
```typescript
const traceId = await vscode.commands.executeCommand('devuni-trace.openTraceViewer', {
  name: 'Motor Monitor',
  taskList: [
    { taskName: 'Fast Task', period: 100 },     // 100μs
    { taskName: 'Slow Task', period: 1000 },     // 1000μs
  ],
  channelList: [
    { name: 'Temperature' },
    { name: 'Pressure' },
    { name: 'RPM' },
  ],
  onStart: 'myPlugin.onTraceStart',
  onStop: 'myPlugin.onTraceStop',
});
// traceId = "trace-1709012345678-0"
```

---

### 2.2 `devuni-trace.updateConfig`

更新已有 Trace 实例的配置。属性可缺省，缺省表示不修改。

**参数**:
```typescript
{
  traceId: string;                // 目标 Trace 实例 ID
  config: Partial<TraceConfig>;   // 要更新的配置（缺省属性不修改）
}
```

**返回值**: `boolean` — 是否成功

**异常**:
- 实例不存在 → `Error('Trace instance {traceId} not found')`
- Running 状态 → `Error('Cannot update config while running')`

**行为**:
- 更新后立即同步 Webview UI
- 如果更新了 `taskList`，且用户已选择的任务不在新列表中 → Webview 报错提醒，禁止 Start
- 如果更新了 `channelList`，且已添加的通道不在新列表中 → Webview 报错提醒，禁止 Start

**调用示例**:
```typescript
// 只更新任务列表，其他配置不变
await vscode.commands.executeCommand('devuni-trace.updateConfig', {
  traceId: traceId,
  config: {
    taskList: [
      { taskName: 'Fast Task', period: 50 },    // 更新为 50μs
      { taskName: 'Slow Task', period: 500 },
      { taskName: 'New Task', period: 2000 },   // 新增任务
    ],
  },
});
```

---

### 2.3 `devuni-trace.pushData`

向指定 Trace 实例推送一批数据。仅在 Running 状态下生效。

**参数**:
```typescript
{
  traceId: string;
  data: {
    [channelName: string]: [number, number][];
    // 通道名 → [[序号, 值], [序号, 值], ...]
    // 时间戳 = 序号 × 采样周期（由用户选择的任务决定）
  };
}
```

**返回值**: `void`

**异常**:
- 实例不存在 → `Error('Trace instance {traceId} not found')`

**行为**:
- 未 Running 时静默忽略
- 通道名不在用户已选通道中时忽略该通道数据
- 数据格式错误时记录 warning，忽略

**调用示例**:
```typescript
await vscode.commands.executeCommand('devuni-trace.pushData', {
  traceId: traceId,
  data: {
    'Temperature': [[0, 25.3], [1, 25.4], [2, 25.5], [3, 25.6]],
    'Pressure':    [[0, 101.2], [1, 101.3], [2, 101.4], [3, 101.5]],
    // 假设采样周期 = 100μs
    // Temperature[0] 的时间戳 = 0 × 100 = 0μs
    // Temperature[1] 的时间戳 = 1 × 100 = 100μs
  },
});
```

**大批量推送示例**:
```typescript
const N = 100_000;
const tempData: [number, number][] = [];
const pressData: [number, number][] = [];
for (let i = 0; i < N; i++) {
  tempData.push([baseIndex + i, readTemperature(i)]);
  pressData.push([baseIndex + i, readPressure(i)]);
}

await vscode.commands.executeCommand('devuni-trace.pushData', {
  traceId,
  data: { 'Temperature': tempData, 'Pressure': pressData },
});
```

---

## 3. 事件回调

### 3.1 onStart 回调

**触发时机**: 用户在 Webview 中点击 Start  
**回调参数**:
```typescript
{
  traceId: string,
  event: 'start',
  task: { name: string, period: number },  // 用户选择的任务名称和采样周期（微秒）
  channels: string[],                       // 用户勾选的外部通道名称列表
}
```

**错误处理**:
- 回调正常返回（无异常） → Start 成功，正常启动采集
- 回调抛出异常（`throw new Error('...')`） → Start 失败，异常 message 将显示在 Webview UI 中，采集不会启动

**典型用途**:
- 外部插件在 `onStart` 回调中校验 `task` 和 `channels` 是否匹配自身能力
- 例如：载入历史数据后的通道列表可能包含外部插件不支持的通道，此时 `throw new Error('不支持的通道: XXX')` 阻止启动

```typescript
// 示例：外部插件的 onStart 回调实现
vscode.commands.registerCommand('my-plugin.onTraceStart', (payload) => {
  const { task, channels } = payload;
  // 校验任务是否匹配
  if (!mySupportedTasks.has(task.name)) {
    throw new Error(`不支持的任务: ${task.name}`);
  }
  // 校验通道是否匹配
  const unsupported = channels.filter(ch => !myChannels.has(ch));
  if (unsupported.length > 0) {
    throw new Error(`不支持的通道: ${unsupported.join(', ')}`);
  }
  // 校验通过，开始推送数据
  startDataPush(payload.traceId, task.period, channels);
});
```

### 3.2 onStop 回调

**触发时机**: 用户点击 Stop，或用户关闭 Webview Tab  
**回调参数**:
```typescript
// 用户点击 Stop
{ traceId: string, event: 'stop' }

// 用户关闭 Tab（实例销毁）
{ traceId: string, event: 'stop', reason: 'disposed' }
```

### 3.3 回调容错
- 未配置回调命令 → 不报错
- 回调命令不存在 → catch 异常，记录 warning
- 回调执行超时 → 不等待，异步执行

---

## 4. Extension Exports API

```typescript
interface DevUniTraceAPI {
  openTraceViewer(config?: TraceConfig): string;
  updateConfig(traceId: string, config: Partial<TraceConfig>): boolean;
  pushData(traceId: string, data: { [channelName: string]: [number, number][] }): void;
}

// 获取 API
const ext = vscode.extensions.getExtension('your-publisher.devuni-trace');
const api: DevUniTraceAPI = (await ext?.activate()) as DevUniTraceAPI;
```

---

## 5. 完整集成流程

### 5.1 外部实时数据源典型工作流

```
外部插件                           DevUniTrace                        用户
   │                                 │                                │
   │── openTraceViewer(config) ────→ │── 创建实例 + Webview ─────────→ │
   │←── traceId ──────────────────── │                                │
   │                                 │                                │
   │                                 │                    选择任务 ──→ │
   │                                 │                    选择通道 ──→ │
   │                                 │                                │
   │                                 │←───── 点击 Start ───────────── │
   │←── onStart(traceId) ──────────  │── 清空数据，进入 Running ──────→ │
   │                                 │                                │
   │── pushData(traceId, batch1) ──→ │── 渲染 ────────────────────────→│
   │── pushData(traceId, batch2) ──→ │── 渲染 ────────────────────────→│
   │   ...                           │                                │
   │                                 │←───── 点击 Stop ──────────────  │
   │←── onStop(traceId) ───────────  │                                │
   │                                 │                                │
   │                                 │←───── 关闭 Tab ───────────────  │
   │←── onStop(traceId, disposed) ─  │── 销毁实例 ─────────────────────│
   │                                 │                                │
   │── pushData(traceId) ─────────→  │── Error: instance not found ───│
```

### 5.2 历史数据加载 + 后续采集工作流

```
外部插件                           DevUniTrace                        用户
   │                                 │                                │
   │── openTraceViewer(config) ────→ │── 创建实例 ────────────────────→│
   │                                 │                                │
   │                                 │←── 点击"加载历史数据" ─────────   │
   │                                 │── 读取 meta.json → updateConfig │
   │                                 │── 流式加载 CSV ────────────────→ │ (进度条)
   │                                 │── 历史数据展示 ─────────────────→│ (静态浏览)
   │                                 │                                │
   │                                 │←───── 点击 Start ─────────────  │
   │←── onStart(traceId) ──────────  │── 清空历史数据，重新采集 ────────→ │
   │                                 │                                │
   │── pushData(traceId, data) ────→ │── 渲染新数据 ───────────────────→│
```

### 5.3 无 config 的纯信号发生器工作流

```
外部插件/用户                      DevUniTrace                        用户
   │                                 │                                │
   │── openTraceViewer() ──────────→ │── 创建空实例 ──────────────────→ │
   │                                 │                                │
   │                                 │                 手动输入周期 ──→ │
   │                                 │                 添加信号发生器 ─→ │
   │                                 │                 点击 Start ───→ │
   │                                 │── 信号发生器开始生成数据 ───────→  │
```

---

## 6. 数据格式规范

### 6.1 采样点格式

```typescript
[序号, 值]   // [number, number]
// 序号: 非负整数，单调递增
// 值: IEEE 754 双精度浮点数
// 时间戳 = 序号 × 采样周期（微秒）
```

### 6.2 通道名

- **类型**: `string`
- **约束**: 非空，必须在 `config.channelList` 中声明过
- **用途**: pushData 中作为 key 索引，Webview 中显示

### 6.3 Trace ID

- **类型**: `string`
- **格式**: `trace-{timestamp}-{counter}`
- **生命周期**: 从 `openTraceViewer` 到 Webview Tab 关闭

---

## 7. 错误处理

| 场景 | 异常/行为 |
|------|----------|
| openTraceViewer 无参数 | 正常创建空实例 |
| updateConfig 实例不存在 | 抛出异常 |
| updateConfig Running 状态 | 抛出异常 |
| pushData 实例不存在 | 抛出异常 |
| pushData 未 Running | 静默忽略 |
| pushData 通道名不在已选列表中 | 忽略该通道 |
| 回调命令不存在 | catch，记录 warning |

---

## 8. 版本兼容性

### 当前版本: v2.0

所有 API 均为 v2.0 新增，替代 v1.0 的 `devuni-trace.open` 命令。

### 未来扩展预留

```typescript
interface DevUniTraceAPI {
  // v2.0 (当前)
  openTraceViewer(config?: TraceConfig): string;
  updateConfig(traceId: string, config: Partial<TraceConfig>): boolean;
  pushData(traceId: string, data: PushDataPayload): void;

  // v2.1 (未来可能)
  closeTraceViewer(traceId: string): void;
  getInstances(): Array<{ traceId: string; name: string; isRunning: boolean }>;
  startTrace(traceId: string): void;
  stopTrace(traceId: string): void;
}
```
