# DevUniTrace - 第一次迭代 Sprint 概览

## Sprint 基本信息

**Sprint 名称**: DevUniTrace MVP 开发  
**Sprint 目标**: 实现一个VSCode插件，支持百万级时序数据的高性能可视化展示  
**开发周期**: 第一次迭代（完整功能实现）

## Sprint 目标

### 主要目标
1. ✅ 实现百万级时序数据的高性能加载和展示
2. ✅ 提供类似数字示波器的可视化界面
3. ✅ 支持多通道信号生成和实时刷新
4. ✅ 实现曲线分组功能，支持灵活的视图管理

### 核心价值
- 为开发者提供强大的时序数据分析工具
- 解决大规模数据可视化的性能瓶颈
- 提供直观、专业的示波器式交互体验

## Sprint 交付物

### 1. 核心功能模块

#### 数据层
- ✅ `CurveManager`: Float64Array 内存管理，支持百万级数据点
- ✅ `Downsampler`: LTTB (Largest-Triangle-Three-Buckets) 降采样算法
- ✅ `CsvWriter`: 实时CSV文件写入，自动分片（100万行/文件）
- ✅ `IDataSource` 接口：可扩展的数据源架构

#### 信号生成
- ✅ `SignalGenerator`: 多类型信号生成器
- ✅ 支持信号类型：正弦波、方波、锯齿波、线性、AM调制、FM调制
- ✅ 可配置参数：频率、幅度、相位、偏移等

#### 可视化层
- ✅ Webview 双标签页架构（数据源配置 / 示波器显示）
- ✅ uPlot 高性能图表渲染
- ✅ 数字示波器风格UI（深色背景、霓虹色曲线、网格）
- ✅ 最多支持20条曲线同时显示

#### 交互功能
- ✅ 自动滚动模式
- ✅ X轴/Y轴缩放（鼠标滚轮 + Ctrl）
- ✅ 拖拽平移
- ✅ 重置缩放
- ✅ 实时Tooltip显示所有曲线数值
- ✅ 曲线分组管理（类似Firefox标签页分组）
- ✅ 右键菜单分配曲线到分组
- ✅ 曲线显示/隐藏切换

### 2. 技术架构

```
Extension Host (Node.js)
├── SignalGenerator → IDataSource
├── CurveManager (Float64Array storage)
├── LTTB Downsampler
├── CsvWriter (real-time CSV)
└── TraceViewerProvider (Webview)
    └── postMessage → Webview

Webview (Browser)
├── Data Source Config Tab
├── Oscilloscope Display Tab
└── uPlot Charts (grouped/ungrouped)
```

### 3. 性能指标
- ✅ 支持百万级数据点
- ✅ 10fps 刷新率（100ms定时器）
- ✅ LTTB降采样至1000点用于显示
- ✅ 多图表视图同步缩放和交互

### 4. 代码交付

**核心文件结构**:
```
src/
├── extension.ts                    # 插件入口
├── TraceViewerProvider.ts          # Webview提供者 + HTML/CSS
├── datasource/
│   ├── IDataSource.ts              # 数据源接口
│   ├── SignalGenerator.ts          # 信号生成器
│   └── signals/                    # 各类信号实现
├── data/
│   ├── CurveManager.ts             # 内存管理
│   ├── Downsampler.ts              # LTTB降采样
│   └── CsvWriter.ts                # CSV写入
webview/
└── main.ts                         # Webview UI逻辑 + uPlot
```

## Sprint 时间线

### 阶段1: 需求分析与技术选型
- 讨论CSV文件加载方案
- 确定百万级数据性能优化策略
- 选择LTTB降采样算法
- 选择uPlot作为图表库

### 阶段2: 核心架构实现
- 实现IDataSource接口和SignalGenerator
- 实现CurveManager内存管理
- 实现LTTB Downsampler
- 实现CsvWriter实时写入

### 阶段3: UI与可视化
- 实现Webview双标签页
- 实现数字示波器风格UI
- 集成uPlot图表
- 实现交互功能（缩放、平移、tooltip）

### 阶段4: 高级功能
- 实现overlay/split模式切换
- 修复Y轴缩放闪烁问题
- 修复拖拽冲突问题
- 实现曲线分组功能

### 阶段5: 分组功能优化
- 添加X轴刻度到所有坐标系
- 实现右键菜单分配曲线
- 实现曲线显示/隐藏切换

## 技术债务与已知问题

### 已解决
- ✅ Y轴缩放时的视觉闪烁 → 使用`scales.y.range`回调
- ✅ Split模式下拖拽冲突 → 全局拖拽监听器
- ✅ Tooltip在split模式下的闪烁 → `_hoveredChartIdx`机制
- ✅ 自动滚动状态不一致 → 同步viewport消息

### 待优化
- 在巨量采集的数据的场景下（比如，4条曲线，每条500万个点），曲线的全数据量降采样的视觉图像有不够理想
   比如锯齿波曲线在50万点左右的降采样图像如下（蓝色的），也出现锯齿现象，这样是否合理？我认为应该是一个矩形
   ![alt text](image.png) 
- 在巨量数据的场景中，AutoScroll模式下进行缩放很卡。但进入到非AutoScroll模式就很顺畅

## 团队协作

**开发模式**: AI辅助结对编程  
**代码审查**: 实时反馈和迭代优化  
**测试方式**: 手动测试 + F5调试

## 下一步计划

### 潜在功能增强
1. 从外部CSV文件导入数据
2. 数据导出功能
3. 更多信号类型
4. 测量工具（光标、标记）
5. 触发功能
6. 数据分析工具（FFT、统计）

### 架构优化
1. 添加单元测试
2. 性能监控和优化
3. 错误处理增强
4. 用户配置持久化
