# DevUniTrace - 第二次迭代文档

## 文档概览

本目录包含 DevUniTrace 项目第二次迭代的完整设计文档。核心目标：引入 Trace 实例概念，支持多实例运行，实现外部实时数据导入和历史数据加载。

## 文档结构

### [01-Sprint概览.md](./01-Sprint概览.md)
Sprint 目标、Trace 实例概念、采样周期模型、技术架构、数据通道模型、实施阶段、技术风险

### [02-用户故事与需求.md](./02-用户故事与需求.md)
8 个用户故事（47 SP）：Trace 实例管理、任务周期配置、外部数据导入、事件通知与生命周期、配置更新、历史数据加载、信号发生器参考波形、数据采集行为

### [03-技术设计.md](./03-技术设计.md)
系统架构、核心模块设计（TraceInstanceManager、TraceInstance、ExternalSource、HistoryLoader）、接口重构、CurveManager 改造、插件间通信、Webview UI 改造、状态转换、错误处理

### [04-API设计.md](./04-API设计.md)
对外 VSCode 命令完整定义（openTraceViewer、updateConfig、pushData）、Extension API、事件回调机制、集成流程时序图、数据格式规范

### [05-实施计划与任务分解.md](./05-实施计划与任务分解.md)
4 个阶段、18 个 Task、依赖关系图、测试检查表

### [06-迭代总结.md](./06-迭代总结.md)
迭代完成报告：功能完成度、文件变更总览、5 个 Bug 修复记录、关键架构决策（onDataTick 同步回调 + CsvWriter deferred flush）、E2E 测试、API 清单、回归测试检查表

## 核心设计变更（相对初版设计）

| 变更 | 初版设计 | 修订后 |
|------|---------|--------|
| 实例模型 | 单例 | 多实例（TraceInstanceManager） |
| 命令集 | createChannel, pushData, setEventHandler | openTraceViewer, updateConfig, pushData |
| 采样配置 | 采样频率 (Hz) | 任务周期（微秒）/ 任务列表选择 |
| 通道创建 | 外部命令创建 | config.channelList 声明，用户选择 |
| 事件回调 | setEventHandler 独立注册 | config.onStart/onStop 创建时配置 |
| 数据格式 | timestamps + values[] | { channelName: [[序号, 值]] }，时间戳=序号×周期 |
| 数据源关系 | 外部/历史互斥 | 不再互斥，统一通过 config 管理 |
| Start 行为 | 保留数据继续 | 清空所有数据重新采集 |
| 实例销毁 | 无 | Tab 关闭→onStop(disposed)→释放资源 |

## 快速导航

- **项目整体** → `01-Sprint概览.md`
- **功能需求** → `02-用户故事与需求.md`
- **技术架构** → `03-技术设计.md`
- **对外 API** → `04-API设计.md`（外部插件开发者必读）
- **开发计划** → `05-实施计划与任务分解.md`

## 项目关键数据

- **8 个用户故事**，47 Story Points
- **4 个实施阶段**，18 个 Task
- **3 个新增模块**: TraceInstanceManager, ExternalSource, HistoryLoader
- **3 个 VSCode 命令**: openTraceViewer, updateConfig, pushData
