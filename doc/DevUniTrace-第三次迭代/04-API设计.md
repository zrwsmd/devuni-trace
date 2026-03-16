# DevUniTrace 第三次迭代 — API 设计

## 1. TypeScript 接口定义

### 1.1 ChannelTree（新增）

```typescript
/**
 * 树形通道结构，由外部插件通过 TraceConfig.channelList 提供。
 * 叶子节点：child 为空数组或 undefined。
 */
export interface ChannelTree {
  /** 节点标识，同级唯一 */
  id: string;
  /** 节点类型描述（如 'application', 'program', 'variable'） */
  type: string;
  /** 子节点列表，叶子节点为空数组或 undefined */
  child?: ChannelTree[];
}
```

### 1.2 ChannelInstanceConfig（新增）

```typescript
/**
 * 已创建的外部通道的完整配置。
 * 用于：
 * - TraceConfig.channelInstances（创建时恢复）
 * - onChannelList 回调参数
 * - meta.json 通道记录
 * - Webview 通道配置状态
 */
export interface ChannelInstanceConfig {
  /** 唯一标识，树形路径（如 'App-00.Pou-00.var-01'） */
  path: string;
  /** 显示名称（叶子节点 id） */
  name: string;
  /** 曲线颜色（十六进制，如 '#00ff88'） */
  color: string;
  /** 连线方式 */
  lineStyle: 'scatter' | 'line' | 'step';
  /** 临界上限值，null 表示不启用 */
  criticalUpper: number | null;
  /** 临界上限线颜色和上限报警着色颜色 */
  criticalUpperColor: string;
  /** 临界下限值，null 表示不启用 */
  criticalLower: number | null;
  /** 临界下限线颜色和下限报警着色颜色 */
  criticalLowerColor: string;
  /** 是否启用报警着色（超过上限按 criticalUpperColor 着色，低于下限按 criticalLowerColor 着色） */
  alarmEnabled: boolean;
  /** IEC 61131-3 数据类型（可选），用于自动推断默认配置。新增于第三次迭代。 */
  dataType?: string;
}
```

### 1.3 TraceConfig（扩展）

```typescript
export interface TraceConfig {
  /** Trace 实例名称 */
  name: string;

  /** 任务列表，用于 Task 下拉框 */
  taskList?: TaskInfo[];

  /**
   * 可选通道的树形结构（供用户在 Webview 中选择）。
   * ⚠️ 第三次迭代变更：从 ExternalChannelInfo[] 改为 ChannelTree[]
   */
  channelList?: ChannelTree[];

  /**
   * 已保存的通道实例配置（用于恢复之前的通道选择和配置状态）。
   * 创建实例时传入，Webview 将直接显示这些通道。
   * 新增于第三次迭代。
   */
  channelInstances?: ChannelInstanceConfig[];

  /** 信号发生器通道配置 */
  signalChannels?: SignalChannelConfig[];

  /** 数据采集开始回调 */
  onStart?: (info: StartInfo) => void;
  /** 数据采集停止回调 */
  onStop?: () => void;

  /**
   * 通道列表变更回调。
   * 在用户添加/删除/修改外部通道配置时触发。
   * 参数为当前所有已创建外部通道的完整配置列表。
   * 新增于第三次迭代。
   */
  onChannelList?: (channels: ChannelInstanceConfig[]) => void;

  /**
   * 设置变更回调。
   * 在用户修改 Task 或 Period 时触发（防抖 300ms）。
   * 新增于第三次迭代。
   */
  onSetting?: (setting: SettingInfo) => void;
}
```

### 1.4 StartInfo（扩展）

```typescript
export interface StartInfo {
  /**
   * 外部通道的 path 列表。
   * ⚠️ 第三次迭代变更：从通道 name 改为 path 标识。
   */
  channels: string[];
  /** 采样周期（微秒） */
  period: number;
  /** 任务名 */
  taskName: string;
}
```

### 1.5 SettingInfo（新增）

```typescript
export interface SettingInfo {
  /** 当前选中的任务名，手动模式下为 'manual' */
  taskName: string;
  /** 当前采样周期（微秒） */
  period: number;
}
```

### 1.6 SignalChannelConfig（扩展）

```typescript
export interface SignalChannelConfig {
  id: string;
  name: string;
  signalType: string;
  params: Record<string, number>;
  /** 曲线颜色（可选），默认从霓虹色板按序分配。新增于第三次迭代。 */
  color?: string;
}
```

## 2. VSCode 命令 API

### 2.1 openTraceViewer（变更）

```typescript
// 命令标识：devuni-trace.openTraceViewer
// 参数：TraceConfig（含新字段）
//
// 示例：
vscode.commands.executeCommand('devuni-trace.openTraceViewer', {
  name: 'MyTrace',
  taskList: [
    { taskName: 'MainTask', period: 1000 },
  ],
  channelList: [
    {
      id: 'App-00', type: 'application',
      child: [
        {
          id: 'Pou-00', type: 'program',
          child: [
            { id: 'var-00', type: 'variable', child: [] },
            { id: 'var-01', type: 'variable', child: [] },
          ]
        }
      ]
    }
  ],
  // 恢复之前保存的通道配置（可选）
  channelInstances: [
    {
      path: 'App-00.Pou-00.var-01',
      name: 'var-01',
      color: '#00ff88',
      lineStyle: 'line',
      criticalUpper: 100,
      criticalLower: -50,
      criticalColor: '#ff4444',
      alarmEnabled: true,
    }
  ],
  onStart: (info) => {
    console.log('Trace started, channels:', info.channels);
    // info.channels = ['App-00.Pou-00.var-01']
    // 根据 path 启动数据采集
  },
  onStop: () => {
    console.log('Trace stopped');
  },
  onChannelList: (channels) => {
    console.log('Channel list changed:', channels);
    // 保存到持久化存储
  },
  onSetting: (setting) => {
    console.log('Setting changed:', setting);
    // 保存到持久化存储
  },
} as TraceConfig);
```

### 2.2 updateConfig（变更）

```typescript
// 命令标识：devuni-trace.updateConfig
// 参数：{ instanceId: string, config: Partial<TraceConfig> }
//
// 支持动态更新 channelList（树形结构）。
// 注意：更新 channelList 不会自动清除已添加的 channelInstances，
//       但如果已添加通道的 path 在新树中不存在，Webview 会标记为"不可用"。
vscode.commands.executeCommand('devuni-trace.updateConfig', {
  instanceId: 'xxx',
  config: {
    channelList: [/* 新的树形结构 */],
  }
});
```

### 2.3 pushData（无变更）

```typescript
// 命令标识：devuni-trace.pushData
// 参数：PushDataPayload
//
// channel 字段使用通道的 path 标识。
vscode.commands.executeCommand('devuni-trace.pushData', {
  instanceId: 'xxx',
  channel: 'App-00.Pou-00.var-01',  // 使用 path
  values: [1.0, 2.0, 3.0],
});
```

## 3. Webview ↔ Extension 消息协议

### 3.1 Webview → Extension（新增/变更）

#### channel-list-changed（新增，替代 add-external-channel / remove-external-channel）

```typescript
{
  type: 'channel-list-changed';
  channels: ChannelInstanceConfig[];  // 当前所有已创建外部通道的完整列表
}
```

触发场景：
- 用户通过树形弹窗添加通道
- 用户删除通道
- 用户修改通道配置（颜色、连线方式、临界值、报警）

#### setting-changed（新增）

```typescript
{
  type: 'setting-changed';
  taskName: string;   // 当前任务名，手动模式为 'manual'
  period: number;     // 采样周期（微秒）
}
```

触发场景：
- 用户切换 Task 下拉框
- 用户手动输入 Period（防抖 300ms）

#### start（变更）

```typescript
{
  type: 'start';
  // 不再需要在此消息中传递通道列表，TraceInstance 直接使用 _channelInstances
}
```

### 3.2 Extension → Webview（变更）

#### config-updated（变更）

```typescript
{
  type: 'config-updated';
  config: {
    name: string;
    taskList: TaskInfo[] | null;
    channelTree: ChannelTree[] | null;              // 变更：原 channelList，改名为 channelTree
    channelInstances: ChannelInstanceConfig[] | null; // 新增
    signalChannels: SignalChannelConfig[] | null;    // 含 color 字段
  };
}
```

#### state-change（变更）

```typescript
{
  type: 'state-change';
  running: boolean;
  channelNames?: string[];
  historyLoaded?: boolean;
  channelConfigs?: Array<{        // 新增：历史加载时的通道配置
    name: string;
    path?: string;
    type: 'signal' | 'external';
    color?: string;
    lineStyle?: 'scatter' | 'line' | 'step';
    criticalUpper?: number | null;
    criticalUpperColor?: string;
    criticalLower?: number | null;
    criticalLowerColor?: string;
    alarmEnabled?: boolean;
    dataType?: string;
  }>;
}
```

### 3.3 移除的消息

| 消息 | 原用途 | 替代方案 |
|------|--------|---------|
| `add-external-channel` | 添加单个外部通道 | `channel-list-changed`（全量） |
| `remove-external-channel` | 移除单个外部通道 | `channel-list-changed`（全量） |

## 4. meta.json 格式（扩展）

### 4.1 完整格式

```json
{
  "taskName": "MainTask",
  "period": 1000,
  "channels": [
    {
      "name": "sine-1",
      "type": "signal",
      "color": "#00ff88"
    },
    {
      "name": "cosine-1",
      "type": "signal",
      "color": "#00d4ff"
    },
    {
      "name": "var-01",
      "path": "App-00.Pou-00.var-01",
      "type": "external",
      "color": "#ff6600",
      "lineStyle": "line",
      "criticalUpper": 100,
      "criticalUpperColor": "#ff4444",
      "criticalLower": -50,
      "criticalLowerColor": "#4444ff",
      "alarmEnabled": true,
      "dataType": "INT"
    },
    {
      "name": "var-00",
      "path": "App-00.Pou-00.var-00",
      "type": "external",
      "color": "#ff00ff",
      "lineStyle": "step",
      "criticalUpper": 1,
      "criticalUpperColor": "#ff4444",
      "criticalLower": 0,
      "criticalLowerColor": "#4444ff",
      "alarmEnabled": false,
      "dataType": "BOOL"
    }
  ]
}
```

### 4.2 向下兼容

旧版 meta.json（不含新字段）仍然可被正确加载：

```json
{
  "taskName": "MainTask",
  "period": 1000,
  "channels": [
    { "name": "sine-1", "type": "signal" },
    { "name": "ext-ch-1", "type": "external" }
  ]
}
```

加载时缺失字段使用默认值（见技术设计文档 §6.2）。

## 5. 霓虹色板常量

```typescript
/**
 * 20 色霓虹色板，用于默认颜色分配。
 * 在 Extension Host 和 Webview 中共享。
 */
export const NEON_COLORS: readonly string[] = [
  '#00ff88', '#00d4ff', '#ff6600', '#ff00ff', '#ffff00',
  '#00ffcc', '#ff3366', '#66ff00', '#3399ff', '#ff9900',
  '#cc00ff', '#00ff44', '#ff0066', '#00ccff', '#ffcc00',
  '#9933ff', '#33ff99', '#ff3300', '#0099ff', '#ff66cc',
] as const;
```
