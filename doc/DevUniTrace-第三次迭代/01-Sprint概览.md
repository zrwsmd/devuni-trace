# DevUniTrace 第三次迭代 — Sprint 概览

## 1. 迭代目标

本次迭代围绕 **通道配置增强**、**外部通信回调** 和 **曲线分组重构** 三大主题展开，核心目标：

1. **树形通道选择与配置** — 将外部通道列表从扁平数组升级为树形结构（`ChannelTree`），在 Webview 中提供树形选择弹窗和通道配置面板（颜色、连线方式、临界值报警）。
2. **外部回调机制** — 新增 `onChannelList` / `onSetting` 回调，使外部 VSCode 扩展能够感知用户对通道列表和设置的变更，支撑 Trace 实例的持久化与恢复。
3. **曲线分组重构** — 取消"未分组"概念，改为默认分组（不可删除，包含所有曲线）+ 用户自定义分组（可增删，曲线可多组归属），采用拖拽交互。新增分离显示/分组显示切换按钮，支持一键切换到所有通道独立显示模式。

## 2. 迭代范围

### 2.1 需求一览

| # | 需求名称 | 优先级 | 涉及层 |
|---|---------|--------|--------|
| R1 | ChannelTree 树形数据结构 | P0 | 接口层 |
| R2 | 外部通道树形选择弹窗 | P0 | Webview |
| R3 | 外部通道配置面板（颜色、连线、临界值、报警） | P0 | Webview |
| R4 | 信号发生器通道颜色配置 | P1 | Webview |
| R5 | onChannelList 回调 | P0 | Extension / TraceInstance |
| R6 | Settings 调整（移除 Source Type + onSetting 回调） | P1 | Webview / Extension |
| R7 | Trace 实例持久化配置扩展 | P0 | TraceConfig / TraceInstance |
| R8 | 通道配置写入 meta.json | P1 | CsvWriter / HistoryLoader |
| R9 | 曲线分组重构 | P1 | Webview |
| R10 | IEC 61131-3 数据类型自动推断 | P1 | Webview / Extension |

### 2.2 不在范围内

- 曲线分组配置的持久化（跟随 meta.json 保存/恢复）— 可在后续迭代中实现
- 通道拖拽排序

## 3. 架构总览（第三次迭代后）

```
┌──────────────────────────────────────────────────────────────┐
│                    External VSCode Plugin                    │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────────┐  │
│  │ openTraceViewer │ updateConfig │  │ pushData           │  │
│  │ (TraceConfig)│  │ (partial)    │  │ (PushDataPayload)  │  │
│  └──────┬───────┘  └──────┬───────┘  └────────┬───────────┘  │
│         │                 │                   │              │
│  ┌──────┴─────────────────┴───────────────────┘              │
│  │  回调: onStart / onStop / onChannelList / onSetting        │
│  └───────────────────────────────────────────────────────────│
└──────────────────────┬───────────────────────────────────────┘
                       │ VSCode Command / Extension API
┌──────────────────────▼───────────────────────────────────────┐
│                  DevUni-trace Extension Host                 │
│                                                              │
│  TraceInstanceManager                                        │
│   └─ TraceInstance[]                                         │
│       ├─ TraceConfig  ←── channelTree + channelInstances     │
│       │                   + onChannelList + onSetting        │
│       ├─ SignalGenerator                                     │
│       ├─ ExternalSource                                      │
│       ├─ HistoryLoader                                       │
│       ├─ CurveManager                                        │
│       └─ CsvWriter  ←── meta.json 含通道完整配置               │
│                                                              │
└──────────────────────┬───────────────────────────────────────┘
                       │ postMessage / onDidReceiveMessage
┌──────────────────────▼───────────────────────────────────────┐
│                      Webview (Browser)                       │
│                                                              │
│  ┌─────────────────────────────────────────────────────────┐ │
│  │ 侧边栏                                                   │ │
│  │  ├─ Settings (Task / Period / onSetting)                │ │
│  │  ├─ Signal Generator（+ 颜色配置）                        │ │
│  │  ├─ External Channels（树形选择 + 配置面板）                │ │
│  │  └─ Curve Groups（默认组 + 自定义组 + 拖拽）                │ │
│  └─────────────────────────────────────────────────────────┘ │
│  ┌─────────────────────────────────────────────────────────┐ │
│  │ Scope Area (uPlot subplots)                             │ │
│  │  └─ 曲线颜色/连线方式/临界值线/报警着色                       │ │
│  └─────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

## 4. 关键设计决策

### 4.1 通道标识使用 `path`

`ChannelTree` 本身不含 `path` 属性，由系统根据用户选择的叶子节点在树中的路径自动生成（如 `App-00.Pou-00.var-00`）。`path` 作为通道在整个系统中的唯一标识，用于：

- `pushData` 的 channel 键
- `meta.json` 的通道标识
- `onStart` 回调中的通道列表
- `onChannelList` 回调中的通道标识

Webview 中外部通道列表仅显示叶子节点的 `id`（短名称），在配置弹窗中以只读方式显示完整 `path`。

### 4.2 通道配置属性

每个外部通道（和信号发生器通道）可配置：

| 属性 | 说明 | 默认值 |
|------|------|--------|
| `color` | 曲线颜色 | 从 20 色霓虹色板中按序分配 |
| `lineStyle` | 连线方式 | `'line'`（直线连接） |
| `criticalUpper` | 临界上限值 | `null`（不启用） |
| `criticalLower` | 临界下限值 | `null`（不启用） |
| `criticalUpperColor` | 临界上限线颜色 | `'#ff4444'` |
| `criticalLowerColor` | 临界下限线颜色 | `'#4444ff'` |
| `alarmEnabled` | 是否启用报警着色 | `false` |

连线方式枚举：`'scatter'`（散点）、`'line'`（直线）、`'step'`（阶梯线）

### 4.3 回调机制

| 回调 | 触发时机 | 参数 |
|------|---------|------|
| `onChannelList` | 添加/删除/修改通道配置时（包括外部通道和信号发生器通道） | 完整的已创建通道实例列表（含 path、color、lineStyle、临界值等） |
| `onSetting` | 修改 Task 选择 或 Period 时 | 完整的配置对象（taskName、period） |

### 4.4 曲线分组策略

- **默认分组**（`"All Curves"`）：不可删除、不可重命名；新添加的通道（外部通道或信号发生器通道）默认加入该分组；用户可自由向其中添加或删除通道
- **用户自定义分组**：可创建、删除、重命名；通过从曲线列表拖拽添加曲线
- 一条曲线可同时属于多个分组
- 分组仅影响图表显示（决定哪些曲线在同一子图中渲染），不影响数据采集
- **曲线胶囊右键菜单**：分组中的曲线胶囊支持右键菜单，提供"移动到分组"和"隐藏/显示"功能

## 5. 对现有代码的影响

### 5.1 接口层（`IDataSource.ts`）

- `TraceConfig.channelList` 类型从 `ExternalChannelInfo[]` 改为 `ChannelTree[]`
- 新增 `ChannelTree` 接口
- 新增 `ChannelInstanceConfig` 接口（已创建通道的完整配置）
- `TraceConfig` 新增 `channelInstances`、`onChannelList`、`onSetting` 属性

### 5.2 TraceInstance

- 处理新的 Webview 消息类型（通道配置变更、设置变更）
- 触发 `onChannelList` / `onSetting` 回调
- `start()` 时使用 `path` 通知外部
- `_syncConfigToWebview` 发送树形通道数据和通道实例配置

### 5.3 CsvWriter / HistoryLoader

- `meta.json` 扩展：每个通道记录含 `color`、`lineStyle`、`criticalUpper`、`criticalLower`、`criticalUpperColor`、`criticalLowerColor`、`alarmEnabled`
- `HistoryLoader` 读取 `meta.json` 时解析通道配置，传递给 Webview 恢复显示

### 5.4 Webview（`main.ts`）

- 移除当前外部通道的 checkbox 列表，改为"添加"按钮 + 树形选择弹窗
- 新增通道配置弹窗 UI
- 信号发生器通道增加颜色选择
- 移除 Settings 中的 Source Type
- 重构曲线分组 UI（默认组 + 自定义组 + 拖拽）
- 图表渲染支持自定义颜色、连线方式、临界值线、报警着色

## 6. 文档结构

| 文档 | 内容 |
|------|------|
| 01-Sprint概览.md | 本文档 |
| 02-用户故事与需求.md | 用户故事、验收标准 |
| 03-技术设计.md | 详细技术设计、类图、数据流 |
| 04-API设计.md | TraceConfig 接口、回调、消息协议 |
| 05-实施计划与任务分解.md | 分阶段实施计划、任务清单 |
