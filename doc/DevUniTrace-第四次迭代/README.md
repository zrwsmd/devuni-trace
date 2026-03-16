# DevUniTrace 第四次迭代

## 迭代主题

**性能优化 · 数据同步 · 数据导入导出 · 自动清理 · 临界线增强 · 回调扩展**

## 文档目录

| 文档 | 说明 |
|------|------|
| [01-Sprint概览](./01-Sprint概览.md) | 迭代目标、范围、架构总览、关键设计决策 |
| [02-用户故事与需求](./02-用户故事与需求.md) | 8 个用户故事及验收标准 |
| [03-技术设计](./03-技术设计.md) | 数据流、模块变更、异步降采样、同步机制、压缩格式、锁文件清理、临界线绘制 |
| [04-API设计](./04-API设计.md) | TypeScript 接口变更、消息协议变更、.traceData 格式 |
| [05-实施计划与任务分解](./05-实施计划与任务分解.md) | 4 阶段实施计划、任务清单、依赖关系、风险分析 |

## 核心变更概要

1. **Auto-scroll 缩放性能优化** — `_sendDownsampledData()` 改为异步分片执行 + generation 计数器防过期 + 防抖合并，避免 Node.js 事件循环阻塞
2. **信号发生器与外部通道同步** — 混合模式下反转驱动关系：外部 `pushData` 驱动信号发生器补齐数据，新增 `generateUpTo()` 方法
3. **数据导出** — 新增 `DataExporter.ts`，将 session 目录打包为 `.traceData` 压缩文件（自定义归档 + gzip），Webview 添加 "Export Data" 按钮 + 进度条 UI
4. **数据导入** — "Load History" 改为选择 `.traceData` 文件，解压到 `trace-data` 目录后加载
5. **trace-data 自动清理** — 锁文件 `.active.lock` + PID 存活检测机制，兼容多 VS Code 实例；覆盖正常停止、Webview 关闭、窗口关闭、异常断电等场景
6. **Separate 模式临界线** — `criticalLinesPlugin` 扩展，在 Separate 模式子图中绘制水平虚线临界线，Grouped 模式不绘制
7. **移除手动采样周期输入** — 删除 "Manual Input" 选项，无 taskList 时禁止 Start
8. **Webview 关闭回调** — `TraceConfig` 新增 `onClose` 回调属性
