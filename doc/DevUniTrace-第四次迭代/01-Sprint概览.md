# DevUniTrace 第四次迭代 — Sprint 概览

## 1. 迭代目标

本次迭代围绕 **性能优化**、**数据同步**、**数据管理** 和 **UI/回调增强** 四大主题展开，核心目标：

1. **Auto-scroll 缩放性能优化** — 解决 Auto-scroll 模式下大数据量缩放操作导致 Node.js 事件循环阻塞的问题，采用异步分片降采样 + 防抖合并方案。
2. **信号发生器与外部通道同步** — 混合模式下反转驱动关系，由外部 `pushData` 驱动信号发生器补齐数据，确保曲线时间轴对齐。
3. **数据导出/导入** — 支持将采集数据导出为 `.traceData` 压缩文件，并从压缩文件载入历史数据。
4. **trace-data 自动清理** — 锁文件机制自动清理作废 session，兼容多 VS Code 实例并发场景和异常退出。
5. ~~**Separate 模式临界线**~~ — **已取消**（可通过添加水平DC信号的信号发生通道 + group 方式替代实现）。
6. **移除手动采样周期输入** — 所有采样周期从 taskList 导入，无 taskList 时禁止 Start。
7. **Webview 关闭回调** — `TraceConfig` 新增 `onClose` 回调，通知外部扩展 Webview 被关闭。
8. **外部停止采集 API** — 外部扩展可通过 `stopTrace` 命令按 traceId 停止 trace 实例的数据采集，流程与 Webview 中 Stop 按钮一致。
9. **Webview 显示控制 API** — 外部扩展可通过 `revealWebview` 命令按 traceId 将指定 trace 实例的 Webview 置于前台。

## 2. 迭代范围

### 2.1 需求一览

| # | 需求名称 | 优先级 | 涉及层 |
|---|---------|--------|--------|
| US-1 | Auto-scroll 缩放性能优化 | P0 | TraceInstance / Downsampler |
| US-2 | 信号发生器与外部通道同步 | P0 | TraceInstance / SignalGenerator |
| US-3 | 数据导出（.traceData） | P1 | 新增 DataExporter / TraceInstance / Webview |
| US-4 | 数据导入（从 .traceData 载入） | P1 | TraceInstance / HistoryLoader / Webview |
| US-5 | trace-data 自动清理 | P1 | CsvWriter / TraceInstance |
| ~~US-6~~ | ~~Separate 模式临界线显示~~ | ~~P1~~ | ~~Webview~~ （已取消） |
| US-7 | 移除手动采样周期输入 | P2 | Webview / TraceInstance |
| US-8 | Webview 关闭回调 | P2 | IDataSource / TraceInstance |
| US-9 | 外部停止采集 API（stopTrace） | P1 | extension.ts / TraceInstanceManager / TraceInstance |
| US-10 | Webview 显示控制 API（revealWebview） | P2 | extension.ts / TraceInstanceManager / TraceInstance |

### 2.2 不在范围内

- 曲线分组配置的持久化（跟随 meta.json 保存/恢复）
- .traceData 文件的版本管理/迁移

## 3. 架构总览（第四次迭代后）

```
┌──────────────────────────────────────────────────────────────┐
│                    External VSCode Plugin                    │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────────┐  │
│  │ openTraceViewer │ updateConfig │  │ pushData           │  │
│  │ (TraceConfig)│  │ (partial)    │  │ (PushDataPayload)  │  │
│  └──────┬───────┘  └──────┬───────┘  └────────┬───────────┘  │
│  ┌──────────────────┐  ┌────────────────────────────────┐  │
│  │ stopTrace (US-9) │  │ revealWebview (US-10, 新增)    │  │
│  │ (traceId)        │  │ (traceId)                      │  │
│  └──────┬───────────┘  └────────┬───────────────────────┘  │
│         │                 │      │              │           │
│  ┌──────┴─────────────────┴───────────────────┘              │
│  │  回调: onStart / onStop / onChannelList / onSetting       │
│  │        / onClose (新增)                                   │
│  └───────────────────────────────────────────────────────────│
└──────────────────────┬───────────────────────────────────────┘
                       │ VSCode Command / Extension API
┌──────────────────────▼───────────────────────────────────────┐
│                  DevUni-trace Extension Host                 │
│                                                              │
│  TraceInstanceManager                                        │
│   └─ TraceInstance[]                                         │
│       ├─ TraceConfig  ←── + onClose 回调                     │
│       ├─ SignalGenerator  ←── + generateUpTo() 按需生成       │
│       ├─ ExternalSource                                      │
│       ├─ HistoryLoader  ←── 支持从解压目录加载                 │
│       ├─ CurveManager                                        │
│       ├─ CsvWriter  ←── + 锁文件 .active.lock + 清理机制      │
│       ├─ DataExporter (新增)  ←── 导出/导入 .traceData        │
│       └─ _sendDownsampledDataAsync()  ←── 异步分片 + 防抖     │
│                                                              │
└──────────────────────┬───────────────────────────────────────┘
                       │ postMessage / onDidReceiveMessage
┌──────────────────────▼───────────────────────────────────────┐
│                      Webview (Browser)                       │
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐ │
│  │ 侧边栏                                                   │ │
│  │  ├─ Settings (Task 下拉框，移除 Manual Input)              │ │
│  │  ├─ Signal Generator                                    │ │
│  │  ├─ External Channels                                   │ │
│  │  ├─ Curve Groups                                        │ │
│  │  └─ Export Data / Load History (.traceData)             │ │
│  └─────────────────────────────────────────────────────────┘ │
│  ┌─────────────────────────────────────────────────────────┐ │
│  │ Scope Area (uPlot subplots)                             │ │
│  └─────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

## 4. 关键设计决策

### 4.1 异步分片降采样（US-1）

将 `_sendDownsampledData()` 从同步方法改为 `async _sendDownsampledDataAsync()`，每处理若干通道后通过 `setImmediate` 让出事件循环。引入递增的 `_sendGeneration` 计数器，异步任务完成时若 generation 已过期则丢弃结果，避免旧数据覆盖新数据。

### 4.2 信号发生器同步模式（US-2）

当同时存在外部通道和信号发生器通道时（混合模式），信号发生器不启动定时器，改为被动模式。每次 `pushData` 后，根据外部通道最大时间戳调用 `SignalGenerator.generateUpTo(targetTimeMs)` 按需补齐。纯信号发生器模式保持原有自驱动行为。

### 4.3 .traceData 压缩格式（US-3/US-4）

使用 Node.js 内置 `zlib` 模块，自定义二进制归档格式：

```
[GZip 压缩]
  ├─ 4 字节：文件数量 N (uint32 LE)
  └─ N 个文件条目：
       ├─ 4 字节：相对路径长度 (uint32 LE)
       ├─ 路径字节 (UTF-8)
       ├─ 4 字节：文件内容长度 (uint32 LE)
       └─ 文件内容字节
```

后缀名 `.traceData`。导入时解压到 `trace-data/` 目录下新建 session 目录。

### 4.4 锁文件 + PID 检测清理机制（US-5）

**正常场景覆盖**：

| 场景 | 锁文件清除方式 |
|------|--------------|
| 用户点击 Stop 按钮 | `stop()` → `_csvWriter.endSession()` 删除锁文件 |
| 关闭正在采集的 Webview | `panel.onDidDispose()` → `_cleanup()` → `endSession()` 删除锁文件 |
| 关闭 VS Code 窗口 | VS Code 会 dispose 所有 panel → 同上 |

**异常场景（断电/进程被强杀）**：

进程异常终止时来不及删除锁文件。采用 **PID 存活检测** 方案：清理时读取锁文件中的 `pid`，通过 `process.kill(pid, 0)` 检测进程是否存活。进程不存活则判定为残留锁文件，安全删除该 session 目录。

**多 VS Code 实例兼容**：所有实例共享同一 `trace-data` 目录。清理时仅删除无锁文件或锁文件 PID 已死亡的 session，不影响其他实例的活跃 session。

### ~~4.5 Separate 模式临界线（US-6）~~ — 已取消

> 已取消。原因：可通过添加水平DC信号的信号发生通道，通过 group 方式实现相同效果，无需在 criticalLinesPlugin 中增加额外绘制逻辑。

### 4.6 移除手动采样周期（US-7）

删除 Task 下拉框中的 "Manual Input" 选项和手动输入框。若 `taskList` 为空，显示 "No tasks available" 提示并禁止 Start。

### 4.7 onClose 回调（US-8）

`TraceConfig` 新增可选属性 `onClose?: () => void`。在 `panel.onDidDispose()` 中，完成内部清理后调用 `onClose`。异常不影响清理流程。

### 4.8 外部停止采集 API（US-9）

新增 `devuni-trace.stopTrace` VSCode 命令，参数为 `traceId: string`。外部扩展调用此命令后，TraceInstanceManager 根据 traceId 查找对应实例，调用其 `stop()` 方法，流程与 Webview 中 Stop 按钮完全一致（停止信号发生器/外部源、endSession、发送最终数据、更新 UI 状态）。

## 5. 对现有代码的影响

### 5.1 接口层（`IDataSource.ts`）

- `TraceConfig` 新增 `onClose` 回调属性

### 5.2 TraceInstance

- `_sendDownsampledData()` → `_sendDownsampledDataAsync()`（异步分片 + generation 计数器）
- `start()` 新增混合模式判断，信号发生器不启动定时器
- `pushData()` 扩展：混合模式下驱动信号发生器 `generateUpTo()`
- 新增 `'export-data'` 消息处理
- `_loadHistory()` 改为选择 `.traceData` 文件
- `panel.onDidDispose()` 调用 `onClose` 回调
- `_handleMessage('set-period')` 移除 manual 分支

### 5.3 SignalGenerator

- 新增 `generateUpTo(targetTimeMs)` 方法

### 5.4 CsvWriter

- 新增锁文件 `.active.lock` 创建/删除
- 新增 `cleanupOldSessions()` 方法
- 暴露 `currentSessionDir` 只读属性

### 5.5 新增 DataExporter

- `exportSession(sessionDir, outputPath)` — 打包压缩
- `importSession(traceDataPath, outputDir)` — 解压还原

### 5.6 extension.ts / TraceInstanceManager

- 新增 `devuni-trace.stopTrace` 命令注册
- TraceInstanceManager 新增 `stopTrace(traceId)` 方法

### 5.7 Webview（`main.ts`）

- 新增 "Export Data" 按钮
- "Load History" 改为选择 `.traceData` 文件
- 移除 "Manual Input" 选项和手动输入框
- 无 taskList 时显示提示并禁止 Start

## 6. 文档结构

| 文档 | 内容 |
|------|------|
| 01-Sprint概览.md | 本文档 |
| 02-用户故事与需求.md | 用户故事、验收标准 |
| 03-技术设计.md | 详细技术设计、数据流、模块变更 |
| 04-API设计.md | TraceConfig 接口变更、消息协议、.traceData 格式 |
| 05-实施计划与任务分解.md | 分阶段实施计划、任务清单 |
