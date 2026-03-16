# DevUniTrace 第四次迭代 — API 设计

## 1. TypeScript 接口定义

### 1.1 TraceConfig（扩展）

```typescript
export interface TraceConfig {
  /** Trace 实例名称 */
  name: string;

  /** 任务列表，用于 Task 下拉框 */
  taskList?: TaskInfo[];

  /** 可选通道的树形结构（供用户在 Webview 中选择） */
  channelList?: ChannelTree[];

  /** 已保存的通道实例配置（用于恢复之前的通道选择和配置状态） */
  channelInstances?: ChannelInstanceConfig[];

  /** 信号发生器通道配置 */
  signalChannels?: SignalChannelConfig[];

  /** 数据采集开始回调 */
  onStart?: (info: StartInfo) => void;
  /** 数据采集停止回调 */
  onStop?: () => void;
  /** 通道列表变更回调 */
  onChannelList?: (channels: ChannelInstanceConfig[]) => void;
  /** 设置变更回调 */
  onSetting?: (setting: SettingInfo) => void;

  /**
   * Webview 关闭回调。
   * 在 trace 实例的 Webview 面板被关闭（包括用户手动关闭、VS Code 窗口关闭等）后调用。
   * 在内部清理完成后触发，异常不影响清理流程。
   * ⚠️ 第四次迭代新增。
   */
  onClose?: () => void;
}
```

### 1.2 其他接口（无变更）

以下接口保持第三次迭代的定义，无变更：

- `ChannelTree`
- `ChannelInstanceConfig`
- `StartInfo`
- `SettingInfo`
- `SignalChannelConfig`
- `TaskInfo`
- `PushDataPayload`

## 2. SignalGenerator 扩展

### 2.1 generateUpTo（新增）

```typescript
// src/datasource/SignalGenerator.ts

export class SignalGenerator extends EventEmitter implements IDataSource {
  // ...现有属性和方法...

  /**
   * 按需生成数据到指定时间戳（被动模式）。
   * 从当前 _sampleIndex 开始计算需要的采样点数，使时间戳达到 targetTimeMs。
   * 仅在混合模式下由 TraceInstance.pushData() 调用。
   * ⚠️ 第四次迭代新增。
   *
   * @param targetTimeMs - 目标时间戳（毫秒）
   */
  generateUpTo(targetTimeMs: number): void;
}
```

## 3. CsvWriter 扩展

### 3.1 currentSessionDir（新增）

```typescript
// src/data/CsvWriter.ts

export class CsvWriter {
  // ...现有属性和方法...

  /**
   * 当前活跃 session 的目录绝对路径。
   * 未开始或已结束时返回 null。
   * ⚠️ 第四次迭代新增。
   */
  get currentSessionDir(): string | null;

  /**
   * 清理 trace-data 下所有非活跃的 session 目录。
   * 通过锁文件（.active.lock）+ PID 存活检测判断是否活跃。
   * 异步执行，内部 catch 所有错误，不抛异常。
   * ⚠️ 第四次迭代新增。
   *
   * @param currentSessionDir - 当前正在创建的 session 目录（跳过不删除）
   */
  async cleanupOldSessions(currentSessionDir?: string): Promise<void>;
}
```

### 3.2 锁文件格式

```json
{
  "pid": 12345,
  "traceId": "trace-001",
  "startTime": 1709712000000
}
```

- `pid`: `process.pid`，用于跨实例 PID 存活检测
- `traceId`: trace 实例 ID，用于调试追踪
- `startTime`: 采集开始时间戳，用于调试追踪

### 3.3 startSession / endSession 行为变更

```typescript
startSession(config, extraChannelNames, channelInstances):
  // ...现有逻辑...
  // 新增：创建 .active.lock 锁文件
  fs.writeFileSync(
    path.join(sessionDir, '.active.lock'),
    JSON.stringify({ pid: process.pid, traceId, startTime: Date.now() })
  );
  // 新增：异步清理旧 session（不阻塞）
  this.cleanupOldSessions(sessionDir).catch(() => {});

endSession():
  // ...现有逻辑...
  // 新增：删除 .active.lock 锁文件
  try {
    fs.unlinkSync(path.join(this._sessionDir, '.active.lock'));
  } catch (_) {}
```

## 4. DataExporter（新增模块）

### 4.1 模块接口

```typescript
// src/data/DataExporter.ts

/**
 * 将 session 目录打包压缩为 .traceData 文件。
 * 使用自定义二进制归档格式 + gzip 压缩。
 * ⚠️ 第四次迭代新增。
 *
 * @param sessionDir - session 目录绝对路径（如 trace-data/session_1234567890）
 * @param outputPath - 输出文件绝对路径（如 /Users/xxx/export.traceData）
 * @param onProgress - 进度回调，参数为 0~1 之间的百分比（按文件粒度报告）
 */
export async function exportSession(
  sessionDir: string,
  outputPath: string,
  onProgress?: (percent: number) => void
): Promise<void>;

/**
 * 将 .traceData 文件解压到指定目录下的新 session 子目录。
 * ⚠️ 第四次迭代新增。
 *
 * @param traceDataPath - .traceData 文件绝对路径
 * @param traceDataDir - trace-data 目录绝对路径
 * @returns 解压后的 session 目录绝对路径
 */
export async function importSession(traceDataPath: string, traceDataDir: string): Promise<string>;
```

### 4.2 .traceData 二进制归档格式

```
整体结构（gzip 压缩前）：

Offset  Size    Field
0       4       uint32LE: 文件数量 N
4       变长    文件条目 #1
...     变长    文件条目 #2
...     ...     ...
...     变长    文件条目 #N

每个文件条目：

Offset  Size    Field
0       4       uint32LE: 相对路径 UTF-8 字节长度 (pathLen)
4       pathLen 相对路径 UTF-8 字节（使用 '/' 作为路径分隔符）
4+pathLen 4     uint32LE: 文件内容字节长度 (contentLen)
8+pathLen contentLen  文件内容字节
```

**跨平台兼容**：归档中的路径统一使用 `/` 分隔符，解包时根据当前 OS 转换为 `path.sep`。

## 5. VSCode 命令 API 变更

### 5.1 openTraceViewer（变更）

```typescript
// 新增 onClose 回调示例
vscode.commands.executeCommand('devuni-trace.openTraceViewer', {
  name: 'MyTrace',
  taskList: [
    { taskName: 'MainTask', period: 1000 },
  ],
  channelList: [/* ChannelTree[] */],
  onStart: (info) => { /* ... */ },
  onStop: () => { /* ... */ },
  onChannelList: (channels) => { /* ... */ },
  onSetting: (setting) => { /* ... */ },
  // ⚠️ 第四次迭代新增
  onClose: () => {
    console.log('Trace instance webview closed');
    // 清理外部资源、更新状态等
  },
} as TraceConfig);
```

### 5.2 updateConfig（变更）

```typescript
// 支持动态更新 onClose 回调
vscode.commands.executeCommand('devuni-trace.updateConfig', {
  instanceId: 'xxx',
  config: {
    onClose: () => { /* 新的回调 */ },
  }
});
```

### 5.3 pushData（无变更）

接口不变。混合模式下内部行为变更（驱动信号发生器），但对外部调用者透明。

### 5.4 stopTrace（新增 — US-9）

```typescript
/**
 * 停止指定 trace 实例的数据采集。
 * 流程与 Webview 中 Stop 按钮完全一致。
 * 若实例不存在或未在运行中，静默忽略。
 *
 * @param traceId - trace 实例的 ID（即 openTraceViewer 时 config.name 或返回的 instanceId）
 */
await vscode.commands.executeCommand('devuni-trace.stopTrace', traceId);
```

**使用示例**：

```typescript
// 外部扩展：创建实例 -> 推送数据 -> 停止采集
const traceId = await vscode.commands.executeCommand('devuni-trace.openTraceViewer', config);

// ... 推送数据 ...
await vscode.commands.executeCommand('devuni-trace.pushData', { instanceId: traceId, channels: [...] });

// 采集结束，停止 trace 实例
await vscode.commands.executeCommand('devuni-trace.stopTrace', traceId);
```

**行为说明**：

| 场景 | 行为 |
|------|------|
| traceId 存在且正在运行 | 执行 `stop()` 流程，触发 `onStop` 回调 |
| traceId 存在但未运行 | 静默忽略（幂等） |
| traceId 不存在 | 静默忽略 |

### 5.5 revealWebview（新增 — US-10）

```typescript
/**
 * 将指定 trace 实例的 Webview 面板置于前台。
 * 若实例不存在或 Webview 已关闭，静默忽略。
 *
 * @param traceId - trace 实例的 ID
 */
await vscode.commands.executeCommand('devuni-trace.revealWebview', traceId);
```

**使用示例**：

```typescript
// 外部扩展：创建多个实例后，将特定实例置于前台
const traceId1 = await vscode.commands.executeCommand('devuni-trace.openTraceViewer', config1);
const traceId2 = await vscode.commands.executeCommand('devuni-trace.openTraceViewer', config2);

// 将 traceId1 对应的 Webview 置于前台
await vscode.commands.executeCommand('devuni-trace.revealWebview', traceId1);

// 或通过导出的 API 直接调用
const api = vscode.extensions.getExtension('devuni.devuni-trace')?.exports;
api?.revealWebview(traceId1);
```

**行为说明**：

| 场景 | 行为 |
|------|------|
| traceId 存在且 Webview 打开 | 调用 `panel.reveal()` 将 Webview 置于前台 |
| traceId 存在但 Webview 已关闭 | 重新创建并打开 Webview |
| traceId 不存在 | 静默忽略 |

## 6. Webview ↔ Extension 消息协议

### 6.1 新增消息（Webview → Extension）

#### export-data

```typescript
{
  type: 'export-data';
}
```

触发场景：用户点击 "Export Data" 按钮。

### 6.2 新增消息（Extension → Webview）

#### export-progress

```typescript
{
  type: 'export-progress';
  percent: number;  // 0~1 之间的进度值（如 0.5 表示 50%）
}
```

触发场景：导出过程中，每处理完一个文件后报告当前进度。Webview 收到后更新进度条 UI。

#### export-result

```typescript
{
  type: 'export-result';
  success: boolean;
  message: string;  // 成功时为文件路径/提示，失败时为错误信息
}
```

触发场景：导出操作完成或失败。Webview 收到后隐藏进度条，显示结果状态提示。

### 6.3 变更消息

| 消息 | 变更说明 |
|------|---------|
| `load-history`（Webview → Extension） | 消息格式不变，但 TraceInstance 端处理逻辑改为选择 .traceData 文件 |

### 6.4 移除消息

无消息移除。

## 7. E2E 测试命令更新

### 7.1 现有测试命令扩展

在 `extension.ts` 的 E2E 测试命令中演示 `onClose` 回调：

```typescript
// devuni-trace.runCallbackTest 或类似测试命令中
const config: TraceConfig = {
  name: 'E2E Test - onClose',
  taskList: [{ taskName: 'TestTask', period: 1000 }],
  onStart: (info) => { console.log('[E2E] Started:', info); },
  onStop: () => { console.log('[E2E] Stopped'); },
  onChannelList: (ch) => { console.log('[E2E] Channels:', ch.length); },
  onSetting: (s) => { console.log('[E2E] Setting:', s); },
  // 第四次迭代新增
  onClose: () => {
    vscode.window.showInformationMessage('[E2E] Trace instance webview was closed!');
  },
};
```
