# DevUniTrace - 第二次迭代 Sprint 概览

## Sprint 基本信息

**Sprint 名称**: DevUniTrace 多数据源扩展与 Trace 实例管理  
**Sprint 目标**: 引入 Trace 实例概念，实现外部实时数据导入和历史数据加载，完成多实例多数据源架构  
**开发周期**: 第二次迭代  
**前置依赖**: 第一次迭代全部完成

## Sprint 目标

### 主要目标
1. 引入 **Trace 实例**概念：支持多实例，每个实例拥有独立的 Webview 和后端对象
2. 实现**外部实时数据导入**（外部插件通过 VSCode 命令配置并推送数据）
3. 实现**历史数据加载**（从之前的会话目录加载数据）
4. 信号发生器可与上述数据源并存，作为参考波形
5. 重构采样配置：从"采样频率"改为"任务周期"模型

### 核心价值
- 多实例架构使同一个 VSCode 窗口内可同时监控多组数据
- 打通与外部插件的数据通道，使 DevUniTrace 成为通用的时序数据可视化组件
- 支持回顾和分析历史采集数据
- 信号发生器参考波形辅助数据分析

## 核心概念：Trace 实例

### 定义
一个 **Trace 实例**是 DevUniTrace 的基本工作单元，包含：
- 一个独立的 Webview 面板（Tab 标题显示实例名称）
- 一套独立的后端对象（CurveManager、CsvWriter、数据源等）
- 一个唯一的 Trace ID

### 生命周期
```
创建 (openTraceViewer) → 配置中 → [Start] → 运行中 → [Stop] → 已停止 → [关闭Tab] → 销毁
                           ↑                                  │
                           └──────────────────────────────────┘
```

### 关键规则
- 每次调用 `devuni-trace.openTraceViewer` 创建一个新的 Trace 实例
- 后续所有命令（`pushData`、`updateConfig`）均需传入 `traceId` 指定目标实例
- 用户关闭 Webview Tab 时实例销毁，通知外部插件（`onStop` 回调，`reason: 'disposed'`）
- Start 采集时清空之前所有已有数据（包括历史数据展示），重新开始
- Running 状态下不可修改配置、不可修改采样周期、不可添加删除数据通道

### 采样周期模型
第一次迭代使用"采样频率 (Hz)"，第二次迭代改为"任务周期"模型：
- 外部插件通过 `config.taskList` 声明可用任务（名称 + 周期）
- 用户在 Webview 中选择任务来确定采样周期
- 任务周期 = 两个相邻采样点时间戳的间隔时间（微秒）
- 如果未传入 `taskList`，用户可手动输入采样周期（单位：微秒）

## Sprint 交付物

### 1. 核心功能模块

#### Trace 实例管理 (TraceInstanceManager)
- 管理所有 Trace 实例的创建、查找、销毁
- 通过 Trace ID 路由命令到对应实例
- Webview 关闭时自动清理实例资源并通知外部插件

#### 外部实时数据源 (ExternalSource)
- 通过 `openTraceViewer` 命令的 `config.channelList` 声明外部数据通道
- 通过 `pushData` 命令接收外部插件推送的数据
- 数据格式：按通道名索引，每个采样点由"序号 + 值"构成，时间戳 = 序号 × 采样周期
- Start/Stop 时通过命令回调通知外部插件

#### 历史数据加载 (HistoryLoader)
- 通过文件选择器选择会话目录
- 读取 `meta.json` 元数据文件 → 等价于 `updateConfig`，更新实例配置
- 流式加载 CSV 分片文件，支持加载进度展示
- 加载完成后静态浏览；Start 时清空历史数据重新采集

#### 信号发生器参考波形
- 无论是否有外部数据通道，都可添加信号发生器通道作为参考波形
- 所有通道（信号发生器/外部/历史）都支持独立的显示/隐藏控制

#### 插件间通信
- 注册 VSCode 命令：`openTraceViewer`、`updateConfig`、`pushData`
- 导出 Extension API 供外部插件直接调用
- Start/Stop/Dispose 事件通过命令回调通知外部插件

### 2. 技术架构

```
Extension Host (Node.js)
├── TraceInstanceManager (新增：管理所有 Trace 实例)
│   ├── Map<traceId, TraceInstance>
│   └── 命令路由：traceId → TraceInstance
│
├── VSCode Commands (对外暴露)
│   ├── devuni-trace.openTraceViewer  ← 创建实例，返回 traceId
│   ├── devuni-trace.updateConfig     ← 更新实例配置
│   └── devuni-trace.pushData         ← 推送数据到指定实例
│
├── TraceInstance (每个实例独立)
│   ├── TraceViewerProvider (Webview)
│   ├── ExternalSource (外部数据接收)
│   ├── HistoryLoader (历史数据加载)
│   ├── SignalGenerator (参考波形)
│   ├── CurveManager (数据存储)
│   ├── Downsampler (LTTB)
│   └── CsvWriter (CSV 记录)
│
└── Extension API (exported) — 与命令功能一致

Webview (Browser) — 每个 Trace 实例一个
├── Task & Period Config (任务选择 / 手动输入采样周期)
├── Channel List (外部通道只读选择 + 信号发生器通道可编辑)
├── Oscilloscope Display
├── uPlot Charts (grouped/ungrouped)
└── Curve Groups
```

### 3. 数据通道模型

```
通道来源：
┌──────────────────────────────────────────────────┐
│  外部数据通道（通过 config.channelList 声明）        │
│  ┌────────────────────────────────────────────┐  │
│  │ 用户从 channelList 中选择通道添加到视图        │  │
│  │ 通道名称只读，不可修改                         │  │
│  │ Start 后通过 pushData 命令接收数据            │  │
│  └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────┐
│  历史数据通道（通过 meta.json 加载）                 │
│  ┌────────────────────────────────────────────┐  │
│  │ 加载 meta.json 等价于 updateConfig           │  │
│  │ 自动创建通道并加载历史数据展示                  │  │
│  │ Start 时清空历史数据，重新采集                 │  │
│  └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────┐
│  信号发生器通道（用户在 UI 中自由创建）                │
│  ┌────────────────────────────────────────────┐  │
│  │ 可配置信号类型、频率、幅度等参数                │  │
│  │ 与外部/历史通道并存，作为参考波形               │  │
│  └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────┘

所有通道 → CurveManager → Downsampler → Webview 渲染
所有通道均支持独立的显示/隐藏控制
```

### 4. 数据推送格式

```typescript
// pushData 数据格式
{
  traceId: string,
  data: {
    'channelName': [number, number][],  // [[序号, 值], [序号, 值], ...]
    // 时间戳 = 序号 × 采样周期
  }
}
```

### 5. 性能指标
- 支持多个 Trace 实例同时运行
- 支持低频大批量数据推送（单次 10 万+ 点）
- 历史数据流式加载，不阻塞 UI
- 保持第一次迭代的百万级数据展示能力
- 插件间通信零序列化开销（同进程对象传递）

### 6. 代码交付

**新增/修改文件结构**:
```
src/
├── extension.ts                    # 修改：注册新命令，导出 API
├── TraceInstanceManager.ts         # 新增：Trace 实例管理器
├── TraceViewerProvider.ts          # 修改：适配 Trace 实例，支持多数据源
├── datasource/
│   ├── IDataSource.ts              # 修改：解耦通道配置，任务周期模型
│   ├── SignalGenerator.ts          # 修改：适配任务周期
│   ├── ExternalSource.ts           # 新增：外部实时数据源
│   ├── HistoryLoader.ts            # 新增：历史数据加载器
│   └── signals/                    # 不变
├── data/
│   ├── CurveManager.ts             # 修改：支持多源数据汇入
│   ├── Downsampler.ts              # 不变
│   └── CsvWriter.ts                # 不变
webview/
└── main.ts                         # 修改：任务选择 UI、数据源 UI 重构
```

## 实施阶段

### 阶段 1: Trace 实例管理与接口重构
- 实现 `TraceInstanceManager`（实例创建、查找、销毁、命令路由）
- 解耦 `ChannelConfig`，引入任务周期模型替代采样频率
- 注册新命令 `openTraceViewer`、`updateConfig`
- 重构 `TraceViewerProvider` 适配 Trace 实例

### 阶段 2: 外部实时数据源
- 实现 `ExternalSource`（接收 pushData 命令数据）
- 实现数据格式解析（序号×采样周期→时间戳）
- 实现 Start/Stop/Dispose 事件通知
- Webview UI：任务选择、外部通道选择（只读）

### 阶段 3: 历史数据加载
- 实现 `HistoryLoader`（meta.json 读取 → updateConfig + CSV 流式加载）
- UI：文件选择器、加载进度
- 加载完成后静态浏览；Start 时清空重新采集

### 阶段 4: 参考波形与整合
- 实现信号发生器与外部/历史数据通道并存
- 所有通道独立显示/隐藏控制
- 集成测试、边界情况处理

## 技术风险

| 风险 | 影响 | 缓解措施 |
|------|------|----------|
| 多实例内存占用 | 每个实例独立数据存储 | 实例销毁时立即释放资源 |
| VSCode 命令参数大小限制 | 大批量数据推送可能受限 | 同进程插件直接传对象引用，绕过 JSON 序列化 |
| 外部插件未感知实例销毁 | 持续推送到不存在的实例 | Dispose 时回调通知 + pushData 返回错误 |
| 历史 CSV 文件过大导致加载缓慢 | 用户体验差 | 流式加载 + 进度条 + 异步读取 |
| updateConfig 后状态不一致 | UI 与后端数据不同步 | 配置更新后立即同步 Webview，校验当前选择的任务是否仍有效 |

## 团队协作

**开发模式**: AI 辅助结对编程  
**代码审查**: 实时反馈和迭代优化  
**测试方式**: 手动测试 + F5 调试 + 模拟外部插件测试
