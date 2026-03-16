import { EventEmitter } from 'events';

// ── Generic channel info (name only) ──
export interface ChannelInfo {
  name: string;
}

// ── Signal generator specific ──
export type SignalType = 'sine' | 'line' | 'square' | 'sawtooth' | 'am' | 'fm';

export interface SignalParams {
  amplitude?: number;
  frequency?: number;
  phase?: number;
  offset?: number;
  value?: number;
  duty?: number;
  carrierFreq?: number;
  modFreq?: number;
  modDepth?: number;
  modIndex?: number;
}

export interface SignalChannelConfig extends ChannelInfo {
  id: string;
  signalType: SignalType;
  params: SignalParams;
  /** 曲线颜色（可选），默认从霓虹色板按序分配。新增于第三次迭代。 */
  color?: string;
}

// Backward-compatible alias used by SignalGenerator & CsvWriter
export type ChannelConfig = SignalChannelConfig;

// ── External data channel (read-only name) ──
export interface ExternalChannelInfo {
  name: string;
}

// ── Tree-shaped channel structure (third iteration) ──
/**
 * 树形通道结构，由外部插件通过 TraceConfig.channelList 提供。
 * 叶子节点：child 为空数组或 undefined。
 */
export interface ChannelTree {
  /** 节点标识，同级唯一 */
  id: string;
  /** 节点类型描述（如 'application', 'program', 'variable', or IEC 61131-3 types） */
  type: string;
  /** 子节点列表，叶子节点为空数组或 undefined */
  child?: ChannelTree[];
}

/**
 * 已创建的通道的完整配置。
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
  /** 是否启用报警着色 */
  alarmEnabled: boolean;
  /** IEC 61131-3 数据类型（可选） */
  dataType?: string;
  /** 信号发生器通道专用：信号类型（外部通道为 undefined） */
  signalType?: SignalType;
  /** 信号发生器通道专用：信号参数（外部通道为 undefined） */
  signalParams?: SignalParams;
}

// ── Start info (third iteration: channels use path) ──
export interface StartInfo {
  /** 外部通道的 path 列表 */
  channels: string[];
  /** 采样周期（微秒） */
  period: number;
  /** 任务名 */
  taskName: string;
}

// ── Setting info (third iteration) ──
export interface SettingInfo {
  /** 当前选中的任务名，手动模式下为 'manual' */
  taskName: string;
  /** 当前采样周期（微秒） */
  period: number;
}

// ── Data batch (unchanged) ──
export interface DataBatch {
  startIndex: number;
  count: number;
  timestamps: Float64Array;
  values: Float64Array[];
}

// ── Data source config ──
export interface DataSourceConfig {
  sampleRateHz: number;
  periodUs?: number;
  channels: ChannelConfig[];
}

// ── Trace config (for openTraceViewer / updateConfig) ──
export interface TaskInfo {
  taskName: string;
  period: number;   // 采样周期（微秒）
}

export interface TraceConfig {
  name: string;
  taskList?: TaskInfo[];
  /**
   * 可选通道的树形结构（供用户在 Webview 中选择）。
   * ⚠️ 第三次迭代变更：从 ExternalChannelInfo[] 改为 ChannelTree[]
   */
  channelList?: ChannelTree[];
  /**
   * 已保存的通道实例配置（用于恢复之前的通道选择和配置状态）。
   * 新增于第三次迭代。
   */
  channelInstances?: ChannelInstanceConfig[];
  signalChannels?: SignalChannelConfig[];
  /** 数据采集开始回调 */
  onStart?: (info: StartInfo) => void;
  /** 数据采集停止回调 */
  onStop?: () => void;
  /**
   * 通道列表变更回调。
   * 在用户添加/删除/修改通道配置时触发。
   * 新增于第三次迭代。
   */
  onChannelList?: (channels: ChannelInstanceConfig[]) => void;
  /**
   * 设置变更回调。
   * 在用户修改 Task 或 Period 时触发（防抖 300ms）。
   * 新增于第三次迭代。
   */
  onSetting?: (setting: SettingInfo) => void;
  /**
   * Webview 关闭回调。
   * 在 trace 实例的 Webview 面板被关闭（包括用户手动关闭、VS Code 窗口关闭等）后调用。
   * 在内部清理完成后触发，异常不影响清理流程。
   * 新增于第四次迭代。
   */
  onClose?: () => void;
}

// ── Push data payload ──
export interface PushDataPayload {
  [channelName: string]: [number, number][];  // [[index, value], ...]
}

// ── Neon color palette (shared between Extension Host and Webview) ──
export const NEON_COLORS: readonly string[] = [
  '#00ff88', '#00d4ff', '#ff6600', '#ff00ff', '#ffff00',
  '#00ffcc', '#ff3366', '#66ff00', '#3399ff', '#ff9900',
  '#cc00ff', '#00ff44', '#ff0066', '#00ccff', '#ffcc00',
  '#9933ff', '#33ff99', '#ff3300', '#0099ff', '#ff66cc',
] as const;

// ── IDataSource interface (unchanged) ──
export interface IDataSource extends EventEmitter {
  readonly id: string;
  readonly config: DataSourceConfig;
  readonly isRunning: boolean;

  start(): void;
  stop(): void;
  updateConfig(config: DataSourceConfig): void;
}
