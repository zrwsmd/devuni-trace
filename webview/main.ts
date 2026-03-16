declare function acquireVsCodeApi(): {
  postMessage(msg: any): void;
  getState(): any;
  setState(state: any): void;
};

declare const uPlot: any;

const vscode = acquireVsCodeApi();

// ===== 20-color Neon palette (shared with Extension Host) =====
const NEON_COLORS: string[] = [
  '#00ff88', '#00d4ff', '#ff6600', '#ff00ff', '#ffff00',
  '#00ffcc', '#ff3366', '#66ff00', '#3399ff', '#ff9900',
  '#cc00ff', '#00ff44', '#ff0066', '#00ccff', '#ffcc00',
  '#9933ff', '#33ff99', '#ff3300', '#0099ff', '#ff66cc',
];

// Backward-compat alias used throughout chart rendering
const CHANNEL_COLORS = NEON_COLORS;

// ===== ChannelTree / ChannelInstanceConfig (mirrors Extension Host types) =====
interface ChannelTree {
  id: string;
  type: string;
  child?: ChannelTree[];
}

interface ChannelInstanceConfig {
  path: string;
  name: string;
  color: string;
  lineStyle: 'scatter' | 'line' | 'step';
  criticalUpper: number | null;
  criticalUpperColor: string;
  criticalLower: number | null;
  criticalLowerColor: string;
  alarmEnabled: boolean;
  dataType?: string;
  signalType?: string;
  signalParams?: Record<string, number>;
}

// ===== IEC 61131-3 data type inference =====
interface DataTypeConfig {
  lineStyle: 'scatter' | 'line' | 'step';
  criticalUpper?: number;
  criticalLower?: number;
}

const IEC_DATA_TYPE_CONFIG: Record<string, DataTypeConfig> = {
  'BOOL': { lineStyle: 'step', criticalUpper: 1, criticalLower: 0 },
  'SINT': { lineStyle: 'line', criticalUpper: 127, criticalLower: -128 },
  'INT': { lineStyle: 'line', criticalUpper: 32767, criticalLower: -32768 },
  'DINT': { lineStyle: 'line', criticalUpper: 2147483647, criticalLower: -2147483648 },
  'LINT': { lineStyle: 'line' },
  'USINT': { lineStyle: 'line', criticalUpper: 255, criticalLower: 0 },
  'UINT': { lineStyle: 'line', criticalUpper: 65535, criticalLower: 0 },
  'UDINT': { lineStyle: 'line', criticalUpper: 4294967295, criticalLower: 0 },
  'ULINT': { lineStyle: 'line', criticalLower: 0 },
  'BYTE': { lineStyle: 'line', criticalUpper: 255, criticalLower: 0 },
  'WORD': { lineStyle: 'line', criticalUpper: 65535, criticalLower: 0 },
  'DWORD': { lineStyle: 'line', criticalUpper: 4294967295, criticalLower: 0 },
  'LWORD': { lineStyle: 'line', criticalLower: 0 },
  'REAL': { lineStyle: 'line' },
  'LREAL': { lineStyle: 'line' },
};

function inferChannelConfig(dataType: string, channelName: string, path: string, index: number): ChannelInstanceConfig {
  const config: ChannelInstanceConfig = {
    path,
    name: channelName,
    color: NEON_COLORS[index % NEON_COLORS.length],
    lineStyle: 'line',
    criticalUpper: null,
    criticalUpperColor: '#ff4444',
    criticalLower: null,
    criticalLowerColor: '#4444ff',
    alarmEnabled: false,
    dataType,
  };
  if (dataType.toLowerCase() === 'variable') { return config; }
  const typeConfig = IEC_DATA_TYPE_CONFIG[dataType.toUpperCase()];
  if (typeConfig) {
    config.lineStyle = typeConfig.lineStyle;
    if (typeConfig.criticalUpper !== undefined) { config.criticalUpper = typeConfig.criticalUpper; }
    if (typeConfig.criticalLower !== undefined) { config.criticalLower = typeConfig.criticalLower; }
  }
  return config;
}

function isLeafNode(node: ChannelTree): boolean {
  return !node.child || node.child.length === 0;
}

/**
 * Resolve the leaf node's `type` from the channelTree given a dot-separated path.
 * Returns undefined if the path is not found.
 */
function resolveDataTypeFromTree(treePath: string, tree: ChannelTree[]): string | undefined {
  const segments = treePath.split('.');
  let current: ChannelTree[] = tree;
  for (let i = 0; i < segments.length; i++) {
    const node = current.find(n => n.id === segments[i]);
    if (!node) { return undefined; }
    if (i === segments.length - 1) { return node.type; }
    current = node.child ?? [];
  }
  return undefined;
}

// ===== Signal type definitions =====
interface SignalTypeInfo {
  label: string;
  params: Array<{ key: string; label: string; default: number; min?: number; max?: number; step?: number }>;
}

const SIGNAL_TYPES: Record<string, SignalTypeInfo> = {
  sine: {
    label: 'Sine',
    params: [
      { key: 'amplitude', label: 'Amplitude', default: 1, min: 0, step: 0.1 },
      { key: 'frequency', label: 'Freq (Hz)', default: 1, min: 0, step: 0.1 },
      { key: 'phase', label: 'Phase (rad)', default: 0, step: 0.1 },
      { key: 'offset', label: 'Offset', default: 0, step: 0.1 },
    ],
  },
  line: {
    label: 'Line (DC)',
    params: [
      { key: 'value', label: 'Value', default: 0, step: 0.1 },
    ],
  },
  square: {
    label: 'Square',
    params: [
      { key: 'amplitude', label: 'Amplitude', default: 1, min: 0, step: 0.1 },
      { key: 'frequency', label: 'Freq (Hz)', default: 1, min: 0, step: 0.1 },
      { key: 'duty', label: 'Duty Cycle', default: 0.5, min: 0, max: 1, step: 0.05 },
      { key: 'offset', label: 'Offset', default: 0, step: 0.1 },
    ],
  },
  sawtooth: {
    label: 'Sawtooth',
    params: [
      { key: 'amplitude', label: 'Amplitude', default: 1, min: 0, step: 0.1 },
      { key: 'frequency', label: 'Freq (Hz)', default: 1, min: 0, step: 0.1 },
      { key: 'offset', label: 'Offset', default: 0, step: 0.1 },
    ],
  },
  am: {
    label: 'AM Modulation',
    params: [
      { key: 'amplitude', label: 'Amplitude', default: 1, min: 0, step: 0.1 },
      { key: 'carrierFreq', label: 'Carrier (Hz)', default: 100, min: 0, step: 1 },
      { key: 'modFreq', label: 'Mod (Hz)', default: 10, min: 0, step: 0.1 },
      { key: 'modDepth', label: 'Mod Depth', default: 0.5, min: 0, max: 1, step: 0.05 },
      { key: 'offset', label: 'Offset', default: 0, step: 0.1 },
    ],
  },
  fm: {
    label: 'FM Modulation',
    params: [
      { key: 'amplitude', label: 'Amplitude', default: 1, min: 0, step: 0.1 },
      { key: 'carrierFreq', label: 'Carrier (Hz)', default: 100, min: 0, step: 1 },
      { key: 'modFreq', label: 'Mod (Hz)', default: 10, min: 0, step: 0.1 },
      { key: 'modIndex', label: 'Mod Index', default: 5, min: 0, step: 0.5 },
      { key: 'offset', label: 'Offset', default: 0, step: 0.1 },
    ],
  },
};

// ===== State =====
interface ChannelState {
  id: string;
  name: string;
  signalType: string;
  params: Record<string, number>;
  color: string;  // curve color (from NEON_COLORS)
}

interface CurveGroup {
  id: string;
  name: string;
  color: string;
  channelIds: string[];   // ordered list of channel IDs in this group
  hidden?: boolean;       // if true, this group's chart slot is hidden
}

const GROUP_COLORS = [
  '#00d4ff', '#ff6600', '#00cc66', '#ff0066', '#ffff00',
  '#9966ff', '#00ffcc', '#ff3333', '#66ff66', '#ff99cc',
];

let channels: ChannelState[] = [];
let channelCounter = 0;
let curveGroups: CurveGroup[] = [];
let groupCounter = 0;
let hiddenChannelIds = new Set<string>();
let isRunning = false;
let exportEnabled = false;

// ===== External channel instances (third iteration) =====
let channelTree: ChannelTree[] = [];
let extChannelInstances: ChannelInstanceConfig[] = [];

/** Total count of all channels ever added (for NEON color cycling) */
let totalChannelColorIndex = 0;
let subCharts: any[] = [];          // uPlot instances: one per group + one per ungrouped channel
let overviewChart: any = null;
let currentChannelNames: string[] = [];
let autoScrollEnabled = true;
let viewSpanMs = 5000;
let latestTMax = 0;

// Shared X viewport across all subcharts
let desiredXMin: number | null = null;
let desiredXMax: number | null = null;

// Flag: true while user is actively dragging (pan). While dragging,
// incoming data-updates must NOT change the X scale.
let isDragging = false;

// Debounce timer for sending viewport-change during drag
let dragSendTimer: any = null;

// Throttle timer for sending viewport-change during wheel zoom
let wheelSendTimer: any = null;

// ===== DOM helpers =====
const $ = (sel: string) => document.querySelector(sel) as HTMLElement;

// ===== Collapsible panel toggle =====
$('#panel-toggle')?.addEventListener('click', () => {
  const panel = $('#ds-panel');
  const arrow = $('#panel-arrow');
  if (!panel || !arrow) { return; }
  const isCollapsed = panel.classList.toggle('collapsed');
  if (isCollapsed) {
    arrow.classList.remove('open');
  } else {
    arrow.classList.add('open');
  }
  // Resize charts after the width transition (300ms) completes
  setTimeout(() => resizeCharts(), 320);
});

// ===== Signal Generator Config =====

function addChannel(signalType = 'sine'): void {
  channelCounter++;
  const ch: ChannelState = {
    id: `ch${channelCounter}`,
    name: `CH${channelCounter}`,
    signalType,
    params: {},
    color: NEON_COLORS[totalChannelColorIndex++ % NEON_COLORS.length],
  };
  const typeInfo = SIGNAL_TYPES[signalType];
  if (typeInfo) {
    for (const p of typeInfo.params) {
      ch.params[p.key] = p.default;
    }
  }
  channels.push(ch);
  syncDefaultGroup();
  renderChannelList();
  renderGroupList();
  updatePanelSummary();
  notifyChannelListChanged();
}

function removeChannel(id: string): void {
  channels = channels.filter((ch) => ch.id !== id);
  // Remove from all groups
  curveGroups.forEach((g) => {
    g.channelIds = g.channelIds.filter((cid) => cid !== id);
  });
  syncDefaultGroup();
  renderChannelList();
  renderGroupList();
  updatePanelSummary();
  notifyChannelListChanged();
}

function updatePanelSummary(): void {
  const el = $('#panel-summary');
  if (el) {
    el.textContent = channels.length > 0
      ? `(${channels.length} channel${channels.length > 1 ? 's' : ''})`
      : '(no channels)';
  }
}

function renderChannelList(): void {
  const container = $('#channel-list');
  if (!container) { return; }
  container.innerHTML = '';

  channels.forEach((ch) => {
    const item = document.createElement('div');
    item.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 0;';

    // Color swatch
    const swatch = document.createElement('span');
    swatch.style.cssText = `display:inline-block;width:12px;height:12px;border-radius:3px;background:${ch.color};flex-shrink:0;`;
    item.appendChild(swatch);

    // Name + signal type
    const nameSpan = document.createElement('span');
    nameSpan.style.cssText = 'flex:1;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const typeInfo = SIGNAL_TYPES[ch.signalType];
    nameSpan.textContent = `${ch.name} (${typeInfo?.label || ch.signalType})`;
    item.appendChild(nameSpan);

    // Configure button (opens popup)
    const cfgBtn = document.createElement('button');
    cfgBtn.className = 'btn btn-sm';
    cfgBtn.textContent = '\u2699';
    cfgBtn.title = 'Configure';
    cfgBtn.disabled = isRunning;
    cfgBtn.addEventListener('click', () => openSignalChannelConfigPopup(ch.id));
    item.appendChild(cfgBtn);

    // Remove button
    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-sm btn-danger';
    delBtn.textContent = '\u2715';
    delBtn.title = 'Remove';
    delBtn.disabled = isRunning;
    delBtn.addEventListener('click', () => removeChannel(ch.id));
    item.appendChild(delBtn);

    container.appendChild(item);
  });
}

/** Signal generator channel configuration popup */
function openSignalChannelConfigPopup(channelId: string): void {
  const ch = channels.find(c => c.id === channelId);
  if (!ch) { return; }
  dismissPopup();

  const overlay = document.createElement('div');
  overlay.className = 'popup-overlay';
  overlay.id = 'sig-config-popup-overlay';

  const popup = document.createElement('div');
  popup.className = 'popup-dialog';
  popup.style.cssText = 'width:340px;max-height:80vh;display:flex;flex-direction:column;';

  // Title
  const titleEl = document.createElement('div');
  titleEl.style.cssText = 'font-size:13px;font-weight:bold;color:var(--accent);padding:10px 14px;border-bottom:1px solid var(--border);';
  titleEl.textContent = 'Signal Channel Config';
  popup.appendChild(titleEl);

  // Scrollable body
  const body = document.createElement('div');
  body.style.cssText = 'padding:10px 14px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:8px;';

  // Working copies
  let workName = ch.name;
  let workColor = ch.color;
  let workSignalType = ch.signalType;
  let workParams: Record<string, number> = { ...ch.params };

  // Name
  const nameRow = document.createElement('div');
  nameRow.className = 'ds-row';
  nameRow.innerHTML = '<label>Name</label>';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.value = workName;
  nameInput.style.cssText = 'width:140px;';
  nameInput.addEventListener('input', () => { workName = nameInput.value; });
  nameRow.appendChild(nameInput);
  body.appendChild(nameRow);

  // Color
  const colorRow = document.createElement('div');
  colorRow.className = 'ds-row';
  colorRow.innerHTML = '<label>Color</label>';
  const colorWrap = document.createElement('div');
  colorWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
  for (const nc of NEON_COLORS) {
    const swatch = document.createElement('span');
    swatch.style.cssText = `display:inline-block;width:20px;height:20px;border-radius:4px;background:${nc};cursor:pointer;border:2px solid ${nc === workColor ? '#fff' : 'transparent'};`;
    swatch.addEventListener('click', () => {
      workColor = nc;
      colorWrap.querySelectorAll('span').forEach(s => (s as HTMLElement).style.borderColor = 'transparent');
      swatch.style.borderColor = '#fff';
    });
    colorWrap.appendChild(swatch);
  }
  colorRow.appendChild(colorWrap);
  body.appendChild(colorRow);

  // Signal Type
  const typeRow = document.createElement('div');
  typeRow.className = 'ds-row';
  typeRow.innerHTML = '<label>Signal Type</label>';
  const typeSelect = document.createElement('select');
  for (const [key, info] of Object.entries(SIGNAL_TYPES)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = info.label;
    if (key === workSignalType) { opt.selected = true; }
    typeSelect.appendChild(opt);
  }
  typeRow.appendChild(typeSelect);
  body.appendChild(typeRow);

  // Params container (rebuilt on signal type change)
  const paramsContainer = document.createElement('div');
  body.appendChild(paramsContainer);

  function rebuildParams(): void {
    paramsContainer.innerHTML = '';
    const ti = SIGNAL_TYPES[workSignalType];
    if (!ti) { return; }
    for (const p of ti.params) {
      const row = document.createElement('div');
      row.className = 'ds-row';
      row.innerHTML = `<label>${p.label}</label>`;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.value = String(workParams[p.key] ?? p.default);
      if (p.min !== undefined) { inp.min = String(p.min); }
      if (p.max !== undefined) { inp.max = String(p.max); }
      if (p.step !== undefined) { inp.step = String(p.step); }
      inp.addEventListener('change', () => { workParams[p.key] = parseFloat(inp.value) || 0; });
      row.appendChild(inp);
      paramsContainer.appendChild(row);
    }
  }
  rebuildParams();

  typeSelect.addEventListener('change', () => {
    workSignalType = typeSelect.value;
    workParams = {};
    const ti = SIGNAL_TYPES[workSignalType];
    if (ti) { for (const p of ti.params) { workParams[p.key] = p.default; } }
    rebuildParams();
  });

  popup.appendChild(body);

  // Buttons
  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid var(--border);';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn btn-sm';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => dismissPopup());
  const applyBtn = document.createElement('button');
  applyBtn.className = 'btn btn-sm btn-primary';
  applyBtn.textContent = 'Apply';
  applyBtn.addEventListener('click', () => {
    ch.name = workName.trim() || ch.name;
    ch.color = workColor;
    ch.signalType = workSignalType;
    ch.params = { ...workParams };
    dismissPopup();
    renderChannelList();
    renderGroupList();
    notifyChannelListChanged();
  });
  btnRow.appendChild(cancelBtn);
  btnRow.appendChild(applyBtn);
  popup.appendChild(btnRow);

  overlay.appendChild(popup);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) { dismissPopup(); } });
  document.body.appendChild(overlay);
}

// ===== Button handlers =====
$('#add-channel-btn')?.addEventListener('click', () => {
  if (!isRunning && channels.length < 20) { addChannel(); }
});

$('#start-btn')?.addEventListener('click', () => {
  if (isRunning || (channels.length === 0 && addedExternalChannels.size === 0)) { return; }
  const taskSelect = $('#task-select') as HTMLSelectElement;
  const periodUs = parseInt(taskSelect?.value) || 0;
  if (periodUs <= 0) { return; }
  const sampleRateHz = Math.round(1_000_000 / periodUs);
  vscode.postMessage({
    type: 'start',
    config: {
      sampleRateHz,
      periodUs,
      channels: channels.map((ch) => ({
        id: ch.id, name: ch.name, signalType: ch.signalType, params: ch.params, color: ch.color,
      })),
    },
  });
});

// ===== Task selector =====
$('#task-select')?.addEventListener('change', () => {
  const sel = $('#task-select') as HTMLSelectElement;
  if (!sel) { return; }
  const period = parseInt(sel.value);
  let taskName = '';
  if (traceConfig?.taskList) {
    const match = traceConfig.taskList.find(t => t.period === period);
    if (match) {
      taskName = match.taskName;
      // Valid task selected — remove any unavailable option and warning style
      const unavailOpt = sel.querySelector('option.unavailable-task');
      if (unavailOpt) { unavailOpt.remove(); }
      sel.classList.remove('has-unavailable-task');
      validateConfig();
    }
  }
  const periodUs = !isNaN(period) ? period : 0;
  vscode.postMessage({ type: 'set-period', periodUs, taskName });
  debouncedSettingChanged(taskName, periodUs);
});

// Debounced setting-changed notification (300ms)
let _settingChangedTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedSettingChanged(taskName: string, period: number): void {
  if (_settingChangedTimer) { clearTimeout(_settingChangedTimer); }
  _settingChangedTimer = setTimeout(() => {
    vscode.postMessage({ type: 'setting-changed', taskName, period });
    _settingChangedTimer = null;
  }, 300);
}

// ===== Export Data =====
let _isExporting = false;
$('#export-data-btn')?.addEventListener('click', () => {
  if (_isExporting || isRunning) { return; }
  _isExporting = true;
  vscode.postMessage({ type: 'export-data' });
});

$('#stop-btn')?.addEventListener('click', () => {
  if (!isRunning) { return; }
  vscode.postMessage({ type: 'stop' });
});

$('#load-history-btn')?.addEventListener('click', () => {
  if (isRunning) { return; }
  vscode.postMessage({ type: 'load-history' });
});

$('#auto-scroll-check')?.addEventListener('change', () => {
  const enabled = ($('#auto-scroll-check') as HTMLInputElement).checked;
  autoScrollEnabled = enabled;
  if (enabled) {
    // Clear manual viewport so extension sends latest window
    desiredXMin = null;
    desiredXMax = null;
  }
  vscode.postMessage({ type: 'auto-scroll', enabled });
  if (!enabled && desiredXMin != null && desiredXMax != null) {
    // Freeze the current viewport so extension serves this range
    sendViewportChange(desiredXMin, desiredXMax);
  }
});

// ===== Group Management =====

const DEFAULT_GROUP_ID = '__all_curves__';
let displayMode: 'separate' | 'grouped' = 'separate';

/** Ensure the default "All Curves" group always exists */
function ensureDefaultGroup(): void {
  if (!curveGroups.find(g => g.id === DEFAULT_GROUP_ID)) {
    curveGroups.unshift({
      id: DEFAULT_GROUP_ID,
      name: 'All Curves',
      color: '#a0a0a0',
      channelIds: [],
    });
  }
}

/** Get all known channel IDs (signal + external) */
function getAllChannelIds(): string[] {
  const ids: string[] = [];
  for (const ch of channels) { ids.push(ch.id); }
  for (const ci of extChannelInstances) { ids.push('ext:' + ci.path); }
  return ids;
}

/** Resolve channel color by id */
function getChannelColorById(chId: string): string {
  if (chId.startsWith('ext:')) {
    const path = chId.slice(4);
    const ci = extChannelInstances.find(c => c.path === path);
    return ci?.color || NEON_COLORS[0];
  }
  const ch = channels.find(c => c.id === chId);
  return ch?.color || NEON_COLORS[0];
}

/** Resolve channel name by id */
function getChannelNameById(chId: string): string {
  if (chId.startsWith('ext:')) {
    const path = chId.slice(4);
    const ci = extChannelInstances.find(c => c.path === path);
    return ci?.name || path;
  }
  const ch = channels.find(c => c.id === chId);
  return ch?.name || chId;
}

function getUngroupedChannels(): ChannelState[] {
  const groupedIds = new Set<string>();
  curveGroups.forEach((g) => g.channelIds.forEach((id) => groupedIds.add(id)));
  return channels.filter((ch) => !groupedIds.has(ch.id));
}

/** Build the ordered list of "chart slots": each slot is either a group or a single ungrouped channel */
interface ChartSlot {
  type: 'group' | 'ungrouped';
  groupId?: string;
  groupName?: string;
  channelIds: string[];     // channel IDs in this slot
  channelIndices: number[]; // indices into currentChannelNames
}

/** Map a channel ID to its index in currentChannelNames */
function channelIdToIndex(chId: string): number {
  if (chId.startsWith('ext:')) {
    const path = chId.slice(4);
    const ci = extChannelInstances.find(c => c.path === path);
    if (!ci) { return currentChannelNames.indexOf(path); }
    const idx = currentChannelNames.indexOf(ci.path);
    return idx >= 0 ? idx : currentChannelNames.indexOf(ci.name);
  }
  const ch = channels.find(c => c.id === chId);
  return ch ? currentChannelNames.indexOf(ch.name) : -1;
}

function buildChartSlots(): ChartSlot[] {
  const slots: ChartSlot[] = [];
  const coveredIndices = new Set<number>();

  if (displayMode === 'grouped') {
    // In grouped mode, each group with channels gets one chart (skip hidden groups)
    for (const g of curveGroups) {
      if (g.id === DEFAULT_GROUP_ID) { continue; } // skip default in grouped mode — handled below
      if (g.hidden) { continue; }
      const validIds = g.channelIds.filter(id => channelIdToIndex(id) >= 0);
      if (validIds.length === 0) { continue; }
      const indices = validIds.map(id => channelIdToIndex(id)).filter(i => i >= 0);
      indices.forEach(i => coveredIndices.add(i));
      slots.push({ type: 'group', groupId: g.id, groupName: g.name, channelIds: validIds, channelIndices: indices });
    }
    // Default group: show ALL its channels (a channel can appear in multiple groups)
    const defaultGroup = curveGroups.find(g => g.id === DEFAULT_GROUP_ID);
    if (defaultGroup && !defaultGroup.hidden) {
      const defaultIds = defaultGroup.channelIds.filter(id => channelIdToIndex(id) >= 0);
      if (defaultIds.length > 0) {
        const indices = defaultIds.map(id => channelIdToIndex(id)).filter(i => i >= 0);
        indices.forEach(i => coveredIndices.add(i));
        slots.push({ type: 'group', groupId: DEFAULT_GROUP_ID, groupName: 'All Curves', channelIds: defaultIds, channelIndices: indices });
      }
    }
    // Any remaining channels not in ANY group (truly orphan channels only)
    // Channels that belong to a hidden group should NOT get a fallback slot.
    const allGroupedIndices = new Set<number>();
    for (const g of curveGroups) {
      for (const chId of g.channelIds) {
        const idx = channelIdToIndex(chId);
        if (idx >= 0) { allGroupedIndices.add(idx); }
      }
    }
    for (let i = 0; i < currentChannelNames.length; i++) {
      if (coveredIndices.has(i) || allGroupedIndices.has(i)) { continue; }
      slots.push({ type: 'ungrouped', channelIds: [`unk-${i}`], channelIndices: [i] });
    }
  } else {
    // Separate mode: every channel gets its own individual chart.
    // Walk groups in order to determine display ordering, but each channel is a separate slot.
    // Skip channels belonging to hidden groups.
    for (const g of curveGroups) {
      if (g.hidden) { continue; }
      for (const chId of g.channelIds) {
        const idx = channelIdToIndex(chId);
        if (idx < 0 || coveredIndices.has(idx)) { continue; }
        coveredIndices.add(idx);
        slots.push({ type: 'ungrouped', channelIds: [chId], channelIndices: [idx] });
      }
    }
    // Any remaining channels not in any group
    for (let i = 0; i < currentChannelNames.length; i++) {
      if (coveredIndices.has(i)) { continue; }
      slots.push({ type: 'ungrouped', channelIds: [`ext-${i}`], channelIndices: [i] });
    }
  }
  return slots;
}

function createGroup(): void {
  groupCounter++;
  const g: CurveGroup = {
    id: `grp${groupCounter}`,
    name: `Group ${groupCounter}`,
    color: GROUP_COLORS[(groupCounter - 1) % GROUP_COLORS.length],
    channelIds: [],
  };
  curveGroups.push(g);
  renderGroupList();
  refreshChartsIfRunning();
}

function deleteGroup(groupId: string): void {
  if (groupId === DEFAULT_GROUP_ID) { return; } // cannot delete default group
  curveGroups = curveGroups.filter((g) => g.id !== groupId);
  renderGroupList();
  refreshChartsIfRunning();
}

function moveChannelToGroup(channelId: string, targetGroupId: string | null): void {
  // Remove from custom groups only (never remove from default "All Curves" group)
  curveGroups.forEach((g) => {
    if (g.id === DEFAULT_GROUP_ID) { return; } // keep in default group always
    g.channelIds = g.channelIds.filter((id) => id !== channelId);
  });
  // Add to target group if specified
  if (targetGroupId && targetGroupId !== DEFAULT_GROUP_ID) {
    const g = curveGroups.find((gr) => gr.id === targetGroupId);
    if (g && !g.channelIds.includes(channelId)) { g.channelIds.push(channelId); }
  }
  renderGroupList();
  refreshChartsIfRunning();
}

function copyChannelToGroup(channelId: string, targetGroupId: string): void {
  const g = curveGroups.find((gr) => gr.id === targetGroupId);
  if (g && !g.channelIds.includes(channelId)) {
    g.channelIds.push(channelId);
  }
  renderGroupList();
  refreshChartsIfRunning();
}

function refreshChartsIfRunning(): void {
  if (currentChannelNames.length > 0) {
    initSubCharts(currentChannelNames);
    initOverviewChart(currentChannelNames);
    vscode.postMessage({ type: 'request-full-update' });
  }
}

// Drag state for channel chips
let _chipDragChannelId: string | null = null;

function renderGroupList(): void {
  ensureDefaultGroup();
  const container = $('#group-list');
  if (!container) { return; }
  container.innerHTML = '';

  // Display mode toggle
  const toggleRow = document.createElement('div');
  toggleRow.style.cssText = 'display:flex;gap:4px;margin-bottom:6px;';
  const sepBtn = document.createElement('button');
  sepBtn.className = 'btn btn-sm' + (displayMode === 'separate' ? ' btn-primary' : '');
  sepBtn.textContent = 'Separate';
  sepBtn.addEventListener('click', () => { displayMode = 'separate'; renderGroupList(); refreshChartsIfRunning(); });
  const grpBtn = document.createElement('button');
  grpBtn.className = 'btn btn-sm' + (displayMode === 'grouped' ? ' btn-primary' : '');
  grpBtn.textContent = 'Grouped';
  grpBtn.addEventListener('click', () => {
    displayMode = 'grouped';
    // Unhide all groups when switching to Grouped mode so charts are visible
    curveGroups.forEach(g => { g.hidden = false; });
    renderGroupList();
    refreshChartsIfRunning();
  });
  toggleRow.appendChild(sepBtn);
  toggleRow.appendChild(grpBtn);
  container.appendChild(toggleRow);

  // Render each group
  curveGroups.forEach((g) => {
    const isDefault = g.id === DEFAULT_GROUP_ID;
    const groupDiv = document.createElement('div');
    groupDiv.className = 'group-container';
    groupDiv.dataset.groupId = g.id;

    // Header
    const header = document.createElement('div');
    header.className = 'group-header';
    const nameHtml = isDefault
      ? `<span class="group-color-dot" style="background:${g.color}"></span><span class="gname-text" style="font-style:italic;">${g.name}</span>`
      : `<span class="group-color-dot" style="background:${g.color}"></span><span class="gname-text">${g.name}</span>`;
    const eyeIcon = g.hidden ? '\uD83D\uDC41\u200D\uD83D\uDDE8' : '\uD83D\uDC41';
    const eyeTitle = g.hidden ? 'Show group' : 'Hide group';
    const hideBtn = `<span class="group-eye-btn" data-gid="${g.id}" title="${eyeTitle}" style="cursor:pointer;opacity:${g.hidden ? '0.4' : '1'};margin-right:4px;">${eyeIcon}</span>`;
    const deleteBtn = isDefault
      ? '' // no delete button for default group
      : `<button class="btn btn-sm btn-danger group-delete-btn" data-gid="${g.id}">\u2715</button>`;
    header.innerHTML = `<div class="group-name">${nameHtml}</div><div class="group-actions">${hideBtn}${deleteBtn}</div>`;
    if (g.hidden) { groupDiv.style.opacity = '0.5'; }
    groupDiv.appendChild(header);

    // Make name editable on double-click (only for non-default groups)
    if (!isDefault) {
      const nameSpan = header.querySelector('.gname-text') as HTMLElement;
      nameSpan.addEventListener('dblclick', () => {
        const input = document.createElement('input');
        input.className = 'group-name-input';
        input.value = g.name;
        nameSpan.replaceWith(input);
        input.focus();
        input.select();
        const finish = () => {
          g.name = input.value.trim() || g.name;
          renderGroupList();
          refreshChartsIfRunning();
        };
        input.addEventListener('blur', finish);
        input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { input.blur(); } });
      });
    }

    // Channels area
    const channelsDiv = document.createElement('div');
    channelsDiv.className = 'group-channels';
    g.channelIds.forEach((chId) => {
      const color = getChannelColorById(chId);
      const name = getChannelNameById(chId);
      const isHidden = hiddenChannelIds.has(chId);
      const chip = document.createElement('div');
      chip.className = 'channel-chip' + (isHidden ? ' hidden-curve' : '');
      chip.style.background = color + '22';
      chip.style.color = color;
      chip.draggable = isDefault; // only allow drag from "All Curves" group
      chip.dataset.channelId = chId;
      const eyeIcon = isHidden ? '\uD83D\uDC41\u200D\uD83D\uDDE8' : '\uD83D\uDC41';
      const removeHtml = !isDefault ? `<span class="chip-remove" data-chid="${chId}">\u2715</span>` : '';
      chip.innerHTML = `<span class="chip-dot" style="background:${color}"></span>${name}<span class="chip-eye" data-chid="${chId}" title="${isHidden ? 'Show' : 'Hide'}">${eyeIcon}</span>${removeHtml}`;
      if (isDefault) {
        chip.addEventListener('dragstart', (e) => {
          _chipDragChannelId = chId;
          chip.classList.add('dragging');
          e.dataTransfer!.effectAllowed = 'move';
        });
        chip.addEventListener('dragend', () => {
          _chipDragChannelId = null;
          chip.classList.remove('dragging');
        });
      }
      chip.addEventListener('contextmenu', (e) => showChipContextMenu(e, chId, g.id));
      channelsDiv.appendChild(chip);
    });
    groupDiv.appendChild(channelsDiv);

    // Drop target
    groupDiv.addEventListener('dragover', (e) => { e.preventDefault(); groupDiv.classList.add('drag-over'); });
    groupDiv.addEventListener('dragleave', () => { groupDiv.classList.remove('drag-over'); });
    groupDiv.addEventListener('drop', (e) => {
      e.preventDefault();
      groupDiv.classList.remove('drag-over');
      if (_chipDragChannelId) { copyChannelToGroup(_chipDragChannelId, g.id); _chipDragChannelId = null; }
    });

    container.appendChild(groupDiv);
  });

  // Event listeners for group hide/show toggle
  container.querySelectorAll('.group-eye-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const gid = (btn as HTMLElement).dataset.gid!;
      const g = curveGroups.find(gr => gr.id === gid);
      if (g) {
        g.hidden = !g.hidden;
        // If all groups are now hidden, auto-switch to Separate mode
        const allHidden = curveGroups.every(gr => gr.hidden);
        if (allHidden) {
          displayMode = 'separate';
        }
        renderGroupList();
        refreshChartsIfRunning();
      }
    });
  });
  // Event listeners for delete group buttons
  container.querySelectorAll('.group-delete-btn').forEach((btn) => {
    btn.addEventListener('click', () => deleteGroup((btn as HTMLElement).dataset.gid!));
  });
  // Event listeners for remove-from-group buttons (custom groups only)
  container.querySelectorAll('.chip-remove').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      moveChannelToGroup((btn as HTMLElement).dataset.chid!, null);
    });
  });
  // Event listeners for visibility toggle buttons
  container.querySelectorAll('.chip-eye').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleChannelVisibility((btn as HTMLElement).dataset.chid!);
    });
  });
}

// ===== Context Menu for Chips =====
function dismissContextMenu(): void {
  const old = document.querySelector('.chip-context-menu');
  if (old) { old.remove(); }
}

document.addEventListener('click', () => dismissContextMenu());
document.addEventListener('contextmenu', () => dismissContextMenu());

function showChipContextMenu(e: MouseEvent, channelId: string, sourceGroupId?: string): void {
  e.preventDefault();
  e.stopPropagation();
  dismissContextMenu();

  const menu = document.createElement('div');
  menu.className = 'chip-context-menu';
  menu.style.left = e.clientX + 'px';
  menu.style.top = e.clientY + 'px';

  const isFromDefault = !sourceGroupId || sourceGroupId === DEFAULT_GROUP_ID;

  // Only show copy/remove options when right-clicking from the default "All Curves" group
  if (isFromDefault) {
    // "Copy to group" items
    curveGroups.forEach((g) => {
      if (g.id === DEFAULT_GROUP_ID) { return; }
      if (g.channelIds.includes(channelId)) { return; }
      const item = document.createElement('div');
      item.className = 'ctx-item';
      item.innerHTML = `<span class="ctx-dot" style="background:${g.color}"></span>Copy to "${g.name}"`;
      item.addEventListener('click', () => { dismissContextMenu(); copyChannelToGroup(channelId, g.id); });
      menu.appendChild(item);
    });
  }

  // Separator + visibility toggle
  if (menu.childElementCount > 0) {
    const sep = document.createElement('div');
    sep.className = 'ctx-sep';
    menu.appendChild(sep);
  }

  const isHidden = hiddenChannelIds.has(channelId);
  const visItem = document.createElement('div');
  visItem.className = 'ctx-item';
  visItem.textContent = isHidden ? '\uD83D\uDC41 Show curve' : '\uD83D\uDE48 Hide curve';
  visItem.addEventListener('click', () => { dismissContextMenu(); toggleChannelVisibility(channelId); });
  menu.appendChild(visItem);

  document.body.appendChild(menu);

  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) { menu.style.left = (window.innerWidth - rect.width - 4) + 'px'; }
  if (rect.bottom > window.innerHeight) { menu.style.top = (window.innerHeight - rect.height - 4) + 'px'; }
}

function toggleChannelVisibility(channelId: string): void {
  if (hiddenChannelIds.has(channelId)) {
    hiddenChannelIds.delete(channelId);
  } else {
    hiddenChannelIds.add(channelId);
  }
  renderGroupList();
  updateSeriesVisibility();
}

function updateSeriesVisibility(): void {
  for (let si = 0; si < subCharts.length; si++) {
    const sc = subCharts[si];
    const slot = _currentSlots[si];
    if (!slot) { continue; }
    for (let j = 0; j < slot.channelIds.length; j++) {
      const chId = slot.channelIds[j];
      const hidden = hiddenChannelIds.has(chId);
      sc.setSeries(j + 1, { show: !hidden });
    }
  }
}

/** Auto-add new channels to the default group */
function syncDefaultGroup(): void {
  ensureDefaultGroup();
  const dg = curveGroups.find(g => g.id === DEFAULT_GROUP_ID)!;
  const allIds = getAllChannelIds();
  for (const id of allIds) {
    if (!dg.channelIds.includes(id)) {
      dg.channelIds.push(id);
    }
  }
  // Remove IDs that no longer exist
  const validSet = new Set(allIds);
  dg.channelIds = dg.channelIds.filter(id => validSet.has(id));
}

$('#create-group-btn')?.addEventListener('click', () => createGroup());

// ===== Reset Zoom =====
$('#reset-zoom-btn')?.addEventListener('click', () => {
  viewSpanMs = 5000;
  desiredXMin = null;
  desiredXMax = null;
  autoScrollEnabled = true;
  const cb = $('#auto-scroll-check') as HTMLInputElement;
  if (cb) { cb.checked = true; }
  vscode.postMessage({ type: 'auto-scroll', enabled: true });
  vscode.postMessage({ type: 'zoom-change', spanMs: viewSpanMs });

  // Reset all Y scales to auto-fit (range callback will handle it)
  subCharts.forEach((sc) => {
    sc._desiredYMin = null;
    sc._desiredYMax = null;
    // Trigger redraw so range callback recalculates Y auto-fit
    const xMin = sc.scales.x.min;
    const xMax = sc.scales.x.max;
    if (xMin != null && xMax != null) {
      sc.setScale('x', { min: xMin, max: xMax });
    }
  });
});

// ===== Channel rendering config resolution =====

/**
 * Resolve the rendering config for a channel by name.
 * Looks up extChannelInstances first, then signal generator channels, then falls back to defaults.
 */
function getChannelRenderConfig(channelName: string, channelIndex: number): {
  color: string; lineStyle: 'scatter' | 'line' | 'step';
  criticalUpper: number | null; criticalUpperColor: string;
  criticalLower: number | null; criticalLowerColor: string;
  alarmEnabled: boolean;
} {
  // Check extChannelInstances (by name or path)
  const ci = extChannelInstances.find(c => c.name === channelName || c.path === channelName);
  if (ci) {
    return {
      color: ci.color,
      lineStyle: ci.lineStyle,
      criticalUpper: ci.criticalUpper,
      criticalUpperColor: ci.criticalUpperColor,
      criticalLower: ci.criticalLower,
      criticalLowerColor: ci.criticalLowerColor,
      alarmEnabled: ci.alarmEnabled,
    };
  }
  // Check signal generator channels
  const sigCh = channels.find(c => c.name === channelName);
  if (sigCh) {
    return {
      color: sigCh.color,
      lineStyle: 'line',
      criticalUpper: null, criticalUpperColor: '#ff4444',
      criticalLower: null, criticalLowerColor: '#4444ff',
      alarmEnabled: false,
    };
  }
  // Default
  return {
    color: NEON_COLORS[channelIndex % NEON_COLORS.length],
    lineStyle: 'line',
    criticalUpper: null, criticalUpperColor: '#ff4444',
    criticalLower: null, criticalLowerColor: '#4444ff',
    alarmEnabled: false,
  };
}

// ===== Oscilloscope Subplots =====

/** Current chart slots, kept in sync with subCharts[] */
let _currentSlots: ChartSlot[] = [];

/**
 * uPlot plugin: alarm segment coloring.
 * For each series with alarmEnabled, redraws curve segments that exceed
 * critical thresholds using the configured alarm color, overpainting the
 * original curve line so the alarm regions are visually distinct.
 *
 * Uses uPlot's valToPos() API for pixel-perfect alignment with the
 * original curve under all zoom/pan/resize states.
 */
function criticalLinesPlugin(renderConfigs: ReturnType<typeof getChannelRenderConfig>[]): any {
  return {
    hooks: {
      draw: (u: any) => {
        const ctx = u.ctx;
        if (!u.scales.x || !u.scales.y) { return; }

        // Use uPlot's own valToPos for pixel-perfect coordinate mapping.
        // The third argument `true` returns canvas-pixel coords (already DPR-scaled),
        // matching the coordinate space uPlot draws its series in.
        const toX = (t: number) => u.valToPos(t, 'x', true);
        const toY = (v: number) => u.valToPos(v, 'y', true);

        // Clip to the plot area so alarm lines don't bleed into axes
        const pxRatio = devicePixelRatio;
        const clipLeft = u.bbox.left;
        const clipTop = u.bbox.top;
        const clipWidth = u.bbox.width;
        const clipHeight = u.bbox.height;

        for (let si = 0; si < renderConfigs.length; si++) {
          const rc = renderConfigs[si];
          if (!rc.alarmEnabled) { continue; }
          if (!u.data || !u.data[0] || !u.data[si + 1]) { continue; }
          
          // Skip if the series is hidden (series index is si+1 because series[0] is timestamps)
          const seriesIdx = si + 1;
          if (u.series[seriesIdx] && u.series[seriesIdx].show === false) { continue; }

          const timestamps = u.data[0];
          const values = u.data[si + 1];

          const getAlarmColor = (v: number | null | undefined): string | null => {
            if (v == null) { return null; }
            if (rc.criticalUpper != null && v > rc.criticalUpper) { return rc.criticalUpperColor; }
            if (rc.criticalLower != null && v < rc.criticalLower) { return rc.criticalLowerColor; }
            return null;
          };

          // Draw alarm-colored line segments that exactly overpaint the original curve.
          ctx.save();
          // Clip to the plot region
          ctx.beginPath();
          ctx.rect(clipLeft, clipTop, clipWidth, clipHeight);
          ctx.clip();

          // Match uPlot's line rendering: lineWidth is in canvas pixels (DPR-scaled)
          ctx.lineWidth = 1.5 * pxRatio;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';

          let prevColor: string | null = null;
          let pathStarted = false;

          for (let di = 0; di < values.length; di++) {
            const v = values[di];
            const t = timestamps[di];
            if (v == null || t == null) {
              if (pathStarted) { ctx.stroke(); pathStarted = false; prevColor = null; }
              continue;
            }

            const color = getAlarmColor(v);
            if (color == null) {
              if (pathStarted) { ctx.stroke(); pathStarted = false; prevColor = null; }
              continue;
            }

            const xPx = toX(t);
            const yPx = toY(v);

            if (!pathStarted || color !== prevColor) {
              if (pathStarted) { ctx.stroke(); }
              ctx.strokeStyle = color;
              ctx.beginPath();
              // Connect from the previous point for a continuous transition
              if (di > 0 && values[di - 1] != null && timestamps[di - 1] != null) {
                ctx.moveTo(toX(timestamps[di - 1]), toY(values[di - 1]));
                ctx.lineTo(xPx, yPx);
              } else {
                ctx.moveTo(xPx, yPx);
              }
              pathStarted = true;
            } else {
              ctx.lineTo(xPx, yPx);
            }
            prevColor = color;
          }
          if (pathStarted) { ctx.stroke(); }
          ctx.restore();
        }
      },
    },
  };
}

function initSubCharts(channelNames: string[]): void {
  const container = $('#subplots-container');
  if (!container) { return; }
  container.innerHTML = '';
  currentChannelNames = channelNames;

  // Destroy old charts
  subCharts.forEach((sc) => sc.destroy());
  subCharts = [];

  const numChannels = channelNames.length;
  if (numChannels === 0) { _currentSlots = []; return; }

  const slots = buildChartSlots();
  _currentSlots = slots;
  if (slots.length === 0) { return; }

  const totalHeight = container.clientHeight || 400;
  const w = container.clientWidth || 800;
  const perHeight = Math.max(80, Math.floor(totalHeight / slots.length));

  const xAxisConfig = {
    stroke: '#a0a0a0',
    grid: { stroke: '#1a3a5c', width: 1 },
    ticks: { stroke: '#2a5a8c', width: 1 },
    font: '11px Consolas',
    values: (_self: any, ticks: number[]) => ticks.map((v: number) => {
      const sec = v / 1000;
      if (Math.abs(sec) >= 1) { return sec.toFixed(2) + 's'; }
      return v.toFixed(0) + 'ms';
    }),
  };

  const yRangeCallback = (u: any, dataMin: number, dataMax: number) => {
    if (u._desiredYMin != null && u._desiredYMax != null) {
      return [u._desiredYMin, u._desiredYMax];
    }
    if (dataMin == null || dataMax == null) { return [0, 1]; }
    const pad = (dataMax - dataMin) * 0.1 || 1;
    return [dataMin - pad, dataMax + pad];
  };

  slots.forEach((slot, slotIdx) => {
    const isBottom = (slotIdx === slots.length - 1);
    const chartHeight = slots.length === 1 ? Math.max(100, totalHeight - 10) : perHeight;

    const subDiv = document.createElement('div');
    subDiv.className = 'subplot';
    subDiv.style.height = chartHeight + 'px';
    subDiv.dataset.slotIndex = String(slotIdx);

    // Label for the chart
    const labelEl = document.createElement('div');
    labelEl.className = 'subplot-label';
    if (slot.type === 'group') {
      const grp = curveGroups.find((g) => g.id === slot.groupId);
      labelEl.style.color = grp?.color || '#a0a0a0';
      labelEl.textContent = slot.groupName || 'Group';
    } else {
      const chIdx = slot.channelIndices[0];
      const rc = getChannelRenderConfig(channelNames[chIdx], chIdx);
      labelEl.style.color = rc.color;
      labelEl.textContent = channelNames[chIdx] || '';
    }
    subDiv.appendChild(labelEl);

    const chartDiv = document.createElement('div');
    chartDiv.className = 'subplot-chart';
    subDiv.appendChild(chartDiv);
    container.appendChild(subDiv);

    // Build series with custom colors and line styles
    const seriesDef: any[] = [{ label: 'Time (ms)' }];
    const slotRenderConfigs: ReturnType<typeof getChannelRenderConfig>[] = [];
    slot.channelIndices.forEach((chIdx) => {
      const rc = getChannelRenderConfig(channelNames[chIdx], chIdx);
      slotRenderConfigs.push(rc);
      const ch = channels[chIdx];
      const visible = ch ? !hiddenChannelIds.has(ch.id) : true;

      const seriesEntry: any = {
        label: channelNames[chIdx],
        stroke: rc.color,
        width: 1.5,
        show: visible,
      };

      // Line style: scatter → points only, step → stepAfter, line → default spline
      if (rc.lineStyle === 'scatter') {
        seriesEntry.paths = () => null; // no line
        seriesEntry.points = { show: true, size: 4, fill: rc.color };
      } else if (rc.lineStyle === 'step') {
        seriesEntry.paths = uPlot.paths.stepped?.({ align: 1 }) ?? undefined;
      }
      // else 'line' → default

      seriesDef.push(seriesEntry);
    });

    const needSync = slots.length > 1;
    const opts: any = {
      width: w,
      height: chartHeight,
      class: 'scope-chart',
      cursor: {
        show: true,
        drag: { x: false, y: false, setScale: false },
        ...(needSync ? { sync: { key: 'scope-sync' } } : {}),
      },
      legend: { show: false },
      scales: {
        x: { time: false, auto: false },
        y: { auto: true, range: yRangeCallback },
      },
      axes: [
        {
          ...xAxisConfig,
          show: true,
          // Non-bottom charts: show ticks but hide labels
          ...( !(isBottom || slots.length === 1) ? {
            values: () => [''],
            size: 20,
          } : {}),
        },
        {
          stroke: slot.type === 'group'
            ? (curveGroups.find((g) => g.id === slot.groupId)?.color || '#a0a0a0')
            : (slotRenderConfigs[0]?.color || NEON_COLORS[slot.channelIndices[0] % NEON_COLORS.length]),
          grid: { stroke: '#1a3a5c', width: 1 },
          ticks: { stroke: '#2a5a8c', width: 1 },
          font: '11px Consolas',
          size: (self: any, values: string[]) => {
            if (!values || values.length === 0) { return 60; }
            let maxLen = 0;
            for (const v of values) {
              if (v.length > maxLen) { maxLen = v.length; }
            }
            return Math.max(60, maxLen * 7 + 16);
          },
          values: (_self: any, ticks: number[]) => ticks.map((v: number) => {
            if (v === 0) { return '0'; }
            const abs = Math.abs(v);
            if (abs >= 1e7 || (abs > 0 && abs < 1e-3)) {
              return v.toExponential(2);
            }
            if (Number.isInteger(v)) { return String(v); }
            return v.toPrecision(6).replace(/\.?0+$/, '');
          }),
        },
      ],
      series: seriesDef,
      plugins: [
        subplotInteractionPlugin(slotIdx),
        subplotTooltipPlugin(slotIdx),
        criticalLinesPlugin(slotRenderConfigs),
      ],
    };

    // Empty initial data
    const data: number[][] = [[]];
    for (let i = 0; i < slot.channelIndices.length; i++) { data.push([]); }

    const chart = new uPlot(opts, data, chartDiv);
    (chart as any)._desiredYMin = null;
    (chart as any)._desiredYMax = null;
    (chart as any)._slotIndex = slotIdx;
    subCharts.push(chart);
  });
}

// ===== Track which subchart the mouse is hovering =====
let _hoveredChartIdx: number = -1;

// ===== Shared drag state (single global handler) =====
let _dragStartX: number | null = null;
let _dragStartY: number | null = null;
let _dragStartScaleMin: number | null = null;
let _dragStartScaleMax: number | null = null;
let _dragActivated = false;
let _dragOverEl: HTMLElement | null = null; // the over element that started the drag

// Register global mousemove/mouseup ONCE
let _globalDragListenersRegistered = false;
function ensureGlobalDragListeners(): void {
  if (_globalDragListenersRegistered) { return; }
  _globalDragListenersRegistered = true;

  window.addEventListener('mousemove', (e: MouseEvent) => {
    if (!isDragging || _dragStartX == null || _dragStartY == null ||
        _dragStartScaleMin == null || _dragStartScaleMax == null || !_dragOverEl) { return; }

    const rect = _dragOverEl.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) { return; }

    const dx = e.clientX - _dragStartX;
    const dy = e.clientY - _dragStartY;

    if (!_dragActivated) {
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) { return; }
      _dragActivated = true;
      _dragOverEl.style.cursor = 'grabbing';
    }

    const xRange = _dragStartScaleMax - _dragStartScaleMin;
    const dtMs = -(dx / rect.width) * xRange;
    let newXMin = _dragStartScaleMin + dtMs;
    let newXMax = _dragStartScaleMax + dtMs;
    desiredXMin = newXMin;
    desiredXMax = newXMax;
    syncXScale(newXMin, newXMax);

    if (!dragSendTimer) {
      dragSendTimer = setTimeout(() => {
        dragSendTimer = null;
        if (isDragging && desiredXMin != null && desiredXMax != null) {
          sendViewportChange(desiredXMin, desiredXMax);
        }
      }, 150);
    }
  });

  window.addEventListener('mouseup', () => {
    if (!isDragging) { return; }
    const wasDragActivated = _dragActivated;
    isDragging = false;
    _dragActivated = false;
    _dragStartX = null;
    _dragStartY = null;
    _dragStartScaleMin = null;
    _dragStartScaleMax = null;
    if (_dragOverEl) { _dragOverEl.style.cursor = ''; }
    _dragOverEl = null;

    if (dragSendTimer) {
      clearTimeout(dragSendTimer);
      dragSendTimer = null;
    }

    if (!wasDragActivated) { return; }
    if (desiredXMin == null || desiredXMax == null) { return; }

    // Disable auto-scroll if user dragged viewport away from the live edge
    // (either into history or beyond the latest data point)
    const range = desiredXMax - desiredXMin;
    const tolerance = range * 0.05;
    if (autoScrollEnabled && Math.abs(desiredXMax - latestTMax) > tolerance) {
      autoScrollEnabled = false;
      const cb = $('#auto-scroll-check') as HTMLInputElement;
      if (cb) { cb.checked = false; }
      vscode.postMessage({ type: 'auto-scroll', enabled: false });
    }
    sendViewportChange(desiredXMin, desiredXMax);
  });
}

/**
 * Interaction plugin for each subplot.
 * - Wheel: zoom X (shared across all subcharts)
 * - Ctrl+Wheel: zoom Y (only this subchart)
 * - Left-click drag: pan X (shared via global handler)
 */
function subplotInteractionPlugin(channelIdx: number) {
  return {
    hooks: {
      init: (u: any) => {
        const over = u.over;
        ensureGlobalDragListeners();

        over.addEventListener('wheel', (e: WheelEvent) => {
          e.preventDefault();

          if (e.ctrlKey) {
            // Ctrl + wheel: Y-axis zoom for this subplot only
            const { top, height } = over.getBoundingClientRect();
            const cursorY = e.clientY - top;
            const pct = 1 - cursorY / height;

            const yMin = u.scales.y.min;
            const yMax = u.scales.y.max;
            if (yMin == null || yMax == null) { return; }

            const range = yMax - yMin;
            const zoomFactor = e.deltaY > 0 ? 1.25 : 0.8;
            const newRange = Math.max(0.001, range * zoomFactor);

            const center = yMin + range * pct;
            const newMin = center - newRange * pct;
            const newMax = center + newRange * (1 - pct);

            u._desiredYMin = newMin;
            u._desiredYMax = newMax;
            u.setScale('y', { min: newMin, max: newMax });
            return;
          }

          // Plain wheel: X-axis zoom (shared)
          const { left, width } = over.getBoundingClientRect();
          const cursorX = e.clientX - left;
          const pct = cursorX / width;

          const xMin = u.scales.x.min;
          const xMax = u.scales.x.max;
          if (xMin == null || xMax == null) { return; }

          const range = xMax - xMin;
          const zoomFactor = e.deltaY > 0 ? 1.25 : 0.8;
          let newRange = range * zoomFactor;
          newRange = Math.max(10, Math.min(newRange, 3600000));

          if (autoScrollEnabled) {
            viewSpanMs = newRange;
            if (!wheelSendTimer) {
              wheelSendTimer = setTimeout(() => {
                wheelSendTimer = null;
                vscode.postMessage({ type: 'zoom-change', spanMs: viewSpanMs });
              }, 80);
            }
          } else {
            const center = xMin + range * pct;
            let newMin = center - newRange * pct;
            let newMax = center + newRange * (1 - pct);
            desiredXMin = newMin;
            desiredXMax = newMax;
            syncXScale(newMin, newMax);
            if (!wheelSendTimer) {
              wheelSendTimer = setTimeout(() => {
                wheelSendTimer = null;
                if (desiredXMin != null && desiredXMax != null) {
                  sendViewportChange(desiredXMin, desiredXMax);
                }
              }, 80);
            }
          }
        });

        over.addEventListener('mouseenter', () => { _hoveredChartIdx = channelIdx; });
        over.addEventListener('mouseleave', () => { if (_hoveredChartIdx === channelIdx) { _hoveredChartIdx = -1; } });

        over.addEventListener('mousedown', (e: MouseEvent) => {
          if (e.button !== 0) { return; }
          const xMin = u.scales.x.min;
          const xMax = u.scales.x.max;
          if (xMin == null || xMax == null) { return; }

          isDragging = true;
          _dragActivated = false;
          _dragStartX = e.clientX;
          _dragStartY = e.clientY;
          _dragStartScaleMin = xMin;
          _dragStartScaleMax = xMax;
          _dragOverEl = over;
        });
      },
    },
  };
}

/**
 * Tooltip plugin for each chart slot. Shows a combined tooltip with all channel
 * values at the hovered timestamp, aggregated from all chart slots.
 */
function subplotTooltipPlugin(slotIdx: number) {
  return {
    hooks: {
      setCursor: (u: any) => {
        const tt = $('#scope-tooltip');
        if (!tt) { return; }

        // When multiple charts exist, only the hovered one updates tooltip
        if (_currentSlots.length > 1 && _hoveredChartIdx !== slotIdx) { return; }

        const idx = u.cursor.idx;
        if (idx == null || idx < 0 || !u.data || !u.data[0] || idx >= u.data[0].length) {
          tt.style.display = 'none';
          return;
        }

        const t = u.data[0][idx];
        if (t == null) {
          tt.style.display = 'none';
          return;
        }

        // Format timestamp as "秒-毫秒-微秒.xxx"
        // t is in milliseconds
        const totalMs = Math.abs(t);
        const seconds = Math.floor(totalMs / 1000);
        const milliseconds = Math.floor(totalMs % 1000);
        const microseconds = (totalMs % 1) * 1000; // fractional ms to microseconds
        const timeStr = `${seconds}-${milliseconds.toString().padStart(3, '0')}-${microseconds.toFixed(3).padStart(7, '0')}`;

        // Build rows from all chart slots
        let rows = '';
        for (let si = 0; si < subCharts.length; si++) {
          const sc = subCharts[si];
          const slot = _currentSlots[si];
          if (!sc.data || !sc.data[0] || !slot) { continue; }
          const ts = sc.data[0];
          // Find the data index closest to timestamp t
          const dataIdx = (si === slotIdx) ? idx : binarySearch(ts, t);
          if (dataIdx < 0 || dataIdx >= ts.length) { continue; }
          // Read each series in this chart (skip series 0 = timestamps)
          for (let seriesJ = 0; seriesJ < slot.channelIndices.length; seriesJ++) {
            const chIdx = slot.channelIndices[seriesJ];
            const val = sc.data[seriesJ + 1]?.[dataIdx];
            if (val == null) { continue; }
            const rc = getChannelRenderConfig(currentChannelNames[chIdx], chIdx);
            const color = rc.color;
            const name = currentChannelNames[chIdx] || ('CH' + (chIdx + 1));
            rows += `<div class="tt-row"><div class="tt-dot" style="background:${color}"></div><span class="tt-name">${name}</span><span class="tt-val">${val.toFixed(4)}</span></div>`;
          }
        }

        if (!rows) {
          tt.style.display = 'none';
          return;
        }

        tt.innerHTML = `<div class="tt-time">${timeStr}</div>${rows}`;
        tt.style.display = 'block';

        // Position tooltip relative to scope-area
        const scopeArea = $('.scope-area');
        if (!scopeArea) { return; }
        const areaRect = scopeArea.getBoundingClientRect();

        const overRect = u.over.getBoundingClientRect();
        const cx = u.cursor.left ?? 0;
        const cy = u.cursor.top ?? 0;
        const offsetX = overRect.left - areaRect.left;
        const offsetY = overRect.top - areaRect.top;

        const ttW = tt.offsetWidth;
        const ttH = tt.offsetHeight;
        const margin = 12;

        let posX = offsetX + cx + margin;
        let posY = offsetY + cy + margin;

        if (posX + ttW > areaRect.width - 4) {
          posX = offsetX + cx - ttW - margin;
        }
        if (posY + ttH > areaRect.height - 4) {
          posY = offsetY + cy - ttH - margin;
        }
        posX = Math.max(2, Math.min(posX, areaRect.width - ttW - 2));
        posY = Math.max(2, Math.min(posY, areaRect.height - ttH - 2));

        tt.style.left = posX + 'px';
        tt.style.top = posY + 'px';
      },
    },
  };
}

/** Binary search: find index of closest value to target in sorted array */
function binarySearch(arr: number[], target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < target) { lo = mid + 1; }
    else { hi = mid; }
  }
  // Check if lo-1 is closer
  if (lo > 0 && Math.abs(arr[lo - 1] - target) < Math.abs(arr[lo] - target)) {
    return lo - 1;
  }
  return lo;
}

/** Set X scale on ALL subcharts */
function syncXScale(min: number, max: number): void {
  subCharts.forEach((sc) => {
    sc.setScale('x', { min, max });
  });
}

function sendViewportChange(tMin: number, tMax: number): void {
  const container = $('#subplots-container');
  vscode.postMessage({
    type: 'viewport-change',
    tMin,
    tMax,
    width: (container?.clientWidth) || 800,
  });
}

function initOverviewChart(channelNames: string[]): void {
  const container = $('#overview-container');
  if (!container) { return; }
  container.innerHTML = '';

  const series: any[] = [{ label: 'Time' }];
  channelNames.forEach((name, i) => {
    const rc = getChannelRenderConfig(name, i);
    series.push({
      label: name,
      stroke: rc.color + '80',
      width: 1,
      show: true,
    });
  });

  const opts = {
    width: container.clientWidth || 800,
    height: 45,
    class: 'scope-overview-chart',
    cursor: {
      show: false,
      drag: { x: false, y: false, setScale: false },
    },
    legend: { show: false },
    scales: { x: { time: false } },
    axes: [{ show: false }, { show: false }],
    series,
  };

  const data: number[][] = [[]];
  for (let i = 0; i < channelNames.length; i++) { data.push([]); }
  overviewChart = new uPlot(opts, data, container);
}

function updateChartData(msg: any): void {
  if (subCharts.length === 0 && msg.series?.length > 0) {
    const names = msg.series.map((s: any) => s.name);
    initSubCharts(names);
    initOverviewChart(names);
  }
  if (subCharts.length === 0) { return; }

  const series = msg.series;
  if (!series || series.length === 0) { return; }

  const timestamps = series[0].timestamps;

  // Track the actual latest timestamp in the full dataset
  if (msg.globalTMax != null) {
    latestTMax = msg.globalTMax;
  } else if (timestamps.length > 0) {
    latestTMax = timestamps[timestamps.length - 1];
  }

  // Determine X viewport
  let xMin: number | null = null;
  let xMax: number | null = null;

  if (isDragging) {
    xMin = desiredXMin;
    xMax = desiredXMax;
  } else if (autoScrollEnabled) {
    if (msg.tMin != null && msg.tMax != null) {
      desiredXMin = msg.tMin;
      desiredXMax = msg.tMax;
      xMin = msg.tMin;
      xMax = msg.tMax;
    }
  } else {
    xMin = desiredXMin;
    xMax = desiredXMax;
    // Fallback: if no manual viewport set yet (e.g. history load), use data range
    if (xMin == null || xMax == null) {
      if (msg.tMin != null && msg.tMax != null) {
        xMin = msg.tMin;
        xMax = msg.tMax;
        desiredXMin = xMin;
        desiredXMax = xMax;
      }
    }
  }

  // Route data to each chart slot based on its channel indices.
  // Each channel may have its own timestamps (LTTB downsamples independently),
  // so use the first channel's timestamps as the X axis for each slot.
  for (let si = 0; si < subCharts.length; si++) {
    const sc = subCharts[si];
    const slot = _currentSlots[si];
    if (!slot) { continue; }
    const primaryIdx = slot.channelIndices[0];
    const slotTimestamps = series[primaryIdx]?.timestamps ?? timestamps;
    const data: number[][] = [slotTimestamps];
    for (const chIdx of slot.channelIndices) {
      data.push(series[chIdx] ? series[chIdx].values : []);
    }
    sc.setData(data, false);
    if (xMin != null && xMax != null) {
      sc.setScale('x', { min: xMin, max: xMax });
    }
  }

  // Overview uses separate full-range data
  if (overviewChart && msg.overviewSeries && msg.overviewSeries.length > 0) {
    const ovTimestamps = msg.overviewSeries[0].timestamps;
    const ovData: number[][] = [ovTimestamps];
    for (let i = 0; i < msg.overviewSeries.length; i++) {
      ovData.push(msg.overviewSeries[i].values);
    }
    overviewChart.setData(ovData);
  }

  // Update info bar
  const infoPoints = $('#info-points');
  const infoTime = $('#info-time');
  if (infoPoints) { infoPoints.textContent = String(msg.totalPoints ?? 0); }
  if (infoTime && latestTMax > 0) {
    const sec = latestTMax / 1000;
    infoTime.textContent = sec >= 1 ? sec.toFixed(2) + 's' : latestTMax.toFixed(0) + 'ms';
  }
}

function resizeCharts(): void {
  const container = $('#subplots-container');
  const oc = $('#overview-container');

  if (container && subCharts.length > 0) {
    const totalHeight = container.clientHeight || 400;
    const w = container.clientWidth || 800;

    if (subCharts.length === 1) {
      // Single chart fills container
      const h = Math.max(100, totalHeight - 10);
      const subDiv = container.children[0] as HTMLElement;
      if (subDiv) { subDiv.style.height = h + 'px'; }
      subCharts[0].setSize({ width: w, height: h });
    } else {
      // Multiple charts: divide height among them
      const perHeight = Math.max(80, Math.floor(totalHeight / subCharts.length));
      subCharts.forEach((sc, i) => {
        const subDiv = container.children[i] as HTMLElement;
        if (subDiv) { subDiv.style.height = perHeight + 'px'; }
        sc.setSize({ width: w, height: perHeight });
      });
    }
  }
  if (overviewChart && oc) {
    overviewChart.setSize({ width: oc.clientWidth, height: 45 });
  }
}

// ===== Handle resize =====
let resizeTimeout: any = null;
window.addEventListener('resize', () => {
  if (resizeTimeout) { clearTimeout(resizeTimeout); }
  resizeTimeout = setTimeout(() => resizeCharts(), 150);
});

// ===== Message handling from Extension =====
window.addEventListener('message', (event) => {
  const msg = event.data;
  switch (msg.type) {
    case 'state-change':
      isRunning = msg.running;
      if (msg.exportEnabled !== undefined) { exportEnabled = msg.exportEnabled; }
      updateUIState();
      // Restore channel configs from history if provided
      if (msg.channelConfigs && Array.isArray(msg.channelConfigs)) {
        const allConfigs = msg.channelConfigs as ChannelInstanceConfig[];
        const signalNames = new Set(channels.map(ch => ch.name));

        // Restore signal channel colors from history configs
        const configByName = new Map(allConfigs.map(ci => [ci.name, ci]));
        for (const ch of channels) {
          const hc = configByName.get(ch.name);
          if (hc) { ch.color = hc.color; }
        }

        // Restore external channel instances (filter out signal channels)
        extChannelInstances = allConfigs.filter(ci => !signalNames.has(ci.name));
        addedExternalChannels.clear();
        for (const ci of extChannelInstances) { addedExternalChannels.add(ci.path); }
        renderChannelList();
        renderExtChannelList();
      }
      if (msg.channelNames) {
        initSubCharts(msg.channelNames);
        initOverviewChart(msg.channelNames);
      }
      // History loaded: disable auto-scroll for static browsing
      if (msg.historyLoaded) {
        autoScrollEnabled = false;
        const cb = $('#auto-scroll-check') as HTMLInputElement;
        if (cb) { cb.checked = false; }
      }
      break;
    case 'config-updated':
      handleConfigUpdated(msg.config);
      break;
    case 'load-progress':
      handleLoadProgress(msg.progress);
      break;
    case 'start-failed':
      isRunning = false;
      updateUIState();
      showStartError(msg.error ?? 'Start failed');
      break;
    case 'data-update':
      updateChartData(msg);
      break;
    case 'export-progress': {
      // Show progress bar and disable button on first progress (export actually started)
      const progressWrapP = $('#export-progress-wrap');
      if (progressWrapP) { progressWrapP.style.display = 'flex'; }
      const exportBtnP = $('#export-data-btn') as HTMLButtonElement;
      if (exportBtnP) { exportBtnP.disabled = true; }
      const bar = $('#export-progress-bar');
      const text = $('#export-progress-text');
      const pct = Math.round((msg.percent ?? 0) * 100);
      if (bar) { (bar as HTMLElement).style.width = pct + '%'; }
      if (text) { text.textContent = pct + '%'; }
      break;
    }
    case 'export-result': {
      _isExporting = false;
      const progressWrap = $('#export-progress-wrap');
      const exportBtn = $('#export-data-btn') as HTMLButtonElement;
      const banner = $('#config-error-banner');
      if (msg.success) {
        if (banner) {
          banner.style.display = 'block';
          banner.style.borderColor = 'var(--success)';
          banner.style.color = 'var(--success)';
          banner.style.background = 'rgba(0, 204, 102, 0.1)';
          banner.textContent = `Exported: ${msg.message}`;
        }
      } else if (msg.message !== 'Export cancelled') {
        if (banner) {
          banner.style.display = 'block';
          banner.style.borderColor = 'var(--danger)';
          banner.style.color = 'var(--danger)';
          banner.style.background = 'rgba(255, 68, 68, 0.15)';
          banner.textContent = `Export failed: ${msg.message}`;
        }
      }
      // Hide progress bar after short delay
      setTimeout(() => {
        if (progressWrap) { progressWrap.style.display = 'none'; }
        const bar = $('#export-progress-bar');
        if (bar) { (bar as HTMLElement).style.width = '0%'; }
      }, 500);
      // Re-enable export button (respect exportEnabled state)
      if (exportBtn) { exportBtn.disabled = !exportEnabled || isRunning || _isExporting; }
      // Auto-dismiss banner after 5s
      setTimeout(() => {
        if (banner && (banner.textContent?.startsWith('Exported:') || banner.textContent?.startsWith('Export failed:'))) {
          banner.style.display = 'none';
        }
      }, 5000);
      break;
    }
  }
});

// ===== Handle load-progress from extension =====
function handleLoadProgress(progress: { phase: string; currentFile?: string; filesLoaded: number; totalFiles: number; pointsLoaded: number; errorMessage?: string }): void {
  const banner = $('#config-error-banner');
  const loadBtn = $('#load-history-btn') as HTMLButtonElement;

  switch (progress.phase) {
    case 'reading-meta':
      if (banner) {
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--accent)';
        banner.style.color = 'var(--accent)';
        banner.style.background = 'rgba(0, 212, 255, 0.1)';
        banner.textContent = 'Reading meta.json...';
      }
      if (loadBtn) { loadBtn.disabled = true; }
      break;
    case 'loading-csv':
      if (banner) {
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--accent)';
        banner.style.color = 'var(--accent)';
        banner.style.background = 'rgba(0, 212, 255, 0.1)';
        banner.textContent = `Loading ${progress.currentFile ?? ''} (${progress.filesLoaded}/${progress.totalFiles}) — ${progress.pointsLoaded.toLocaleString()} pts`;
      }
      break;
    case 'done':
      if (banner) {
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--success)';
        banner.style.color = 'var(--success)';
        banner.style.background = 'rgba(0, 204, 102, 0.1)';
        banner.textContent = `Loaded ${progress.totalFiles} file(s), ${progress.pointsLoaded.toLocaleString()} points`;
      }
      if (loadBtn) { loadBtn.disabled = false; }
      // Auto-dismiss after 5s
      setTimeout(() => {
        if (banner && banner.style.borderColor === 'var(--success)') {
          banner.style.display = 'none';
        }
      }, 5000);
      break;
    case 'error':
      if (banner) {
        banner.style.display = 'block';
        banner.style.borderColor = 'var(--danger)';
        banner.style.color = 'var(--danger)';
        banner.style.background = 'rgba(255, 68, 68, 0.15)';
        banner.textContent = `Load error: ${progress.errorMessage ?? 'Unknown error'}`;
      }
      if (loadBtn) { loadBtn.disabled = false; }
      break;
  }
}

// ===== Handle config-updated from extension =====
interface TraceConfigMsg {
  name: string;
  taskList: Array<{ taskName: string; period: number }> | null;
  channelTree: ChannelTree[] | null;
  channelInstances: ChannelInstanceConfig[] | null;
  signalChannels: Array<{ id: string; name: string; signalType: string; params: Record<string, number>; color?: string }> | null;
}

let traceConfig: TraceConfigMsg | null = null;
let addedExternalChannels = new Set<string>();
let configErrors: string[] = [];

function handleConfigUpdated(config: TraceConfigMsg): void {
  traceConfig = config;

  // Update task dropdown
  const taskSelect = $('#task-select') as HTMLSelectElement;
  if (taskSelect) {
    const currentValue = taskSelect.value;
    taskSelect.innerHTML = '';
    if (config.taskList && config.taskList.length > 0) {
      for (const task of config.taskList) {
        const opt = document.createElement('option');
        opt.value = String(task.period);
        opt.textContent = `${task.taskName} (${task.period}\u03BCs)`;
        taskSelect.appendChild(opt);
      }
    } else {
      const opt = document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.selected = true;
      opt.textContent = 'No tasks available';
      taskSelect.appendChild(opt);
    }
    const opts = Array.from(taskSelect.options).map(o => o.value);
    if (currentValue && opts.includes(currentValue)) {
      taskSelect.value = currentValue;
      taskSelect.classList.remove('has-unavailable-task');
    } else if (currentValue && !opts.includes(currentValue) && config.taskList && config.taskList.length > 0) {
      // Current selection is not in the new list — mark as unavailable (but keep selectable so .value works)
      const unavailOpt = document.createElement('option');
      unavailOpt.value = currentValue;
      unavailOpt.textContent = `\u26A0 (unavailable) period=${currentValue}\u03BCs`;
      unavailOpt.className = 'unavailable-task';
      taskSelect.insertBefore(unavailOpt, taskSelect.firstChild);
      taskSelect.value = currentValue;
      taskSelect.classList.add('has-unavailable-task');
    } else {
      taskSelect.classList.remove('has-unavailable-task');
    }
    taskSelect.dispatchEvent(new Event('change'));
  }

  // Store channel tree
  if (config.channelTree) {
    channelTree = config.channelTree;
  }

  // If signalChannels provided, auto-create signal generator channels
  if (config.signalChannels && config.signalChannels.length > 0) {
    channels = config.signalChannels.map((sc, i) => ({
      id: sc.id || `ch${i + 1}`,
      name: sc.name,
      signalType: sc.signalType,
      params: { ...sc.params },
      color: sc.color || NEON_COLORS[totalChannelColorIndex++ % NEON_COLORS.length],
    }));
    channelCounter = channels.length;
  }

  // Restore external channel instances (from TraceConfig.channelInstances)
  // Filter out signal generator channels — they are managed by the channels[] array
  if (config.channelInstances && config.channelInstances.length > 0) {
    const signalNames = new Set(channels.map(ch => ch.name));
    extChannelInstances = config.channelInstances
      .filter(ci => !signalNames.has(ci.name))
      .map(ci => {
        const copy = { ...ci };
        // Resolve dataType from channelTree if not already set
        if (!copy.dataType && channelTree.length > 0) {
          const resolved = resolveDataTypeFromTree(copy.path, channelTree);
          if (resolved) { copy.dataType = resolved; }
        }
        return copy;
      });
    addedExternalChannels.clear();
    for (const ci of extChannelInstances) {
      addedExternalChannels.add(ci.path);
    }
  }

  // Sync default group with all current channels
  syncDefaultGroup();
  renderChannelList();
  renderGroupList();
  updatePanelSummary();

  // Update external channels section
  renderExtChannelList();

  // Run validation
  validateConfig();
}

// ===== Notify Extension of channel list changes =====
function notifyChannelListChanged(): void {
  // Build combined list: signal generator channels + external channel instances
  const allInstances: ChannelInstanceConfig[] = [];
  // Signal generator channels as ChannelInstanceConfig (include signal-specific fields)
  for (const ch of channels) {
    allInstances.push({
      path: ch.name,
      name: ch.name,
      color: ch.color,
      lineStyle: 'line',
      criticalUpper: null,
      criticalUpperColor: '#ff4444',
      criticalLower: null,
      criticalLowerColor: '#4444ff',
      alarmEnabled: false,
      signalType: ch.signalType,
      signalParams: { ...ch.params },
    });
  }
  // External channel instances
  for (const ci of extChannelInstances) {
    allInstances.push({ ...ci });
  }
  const signalNames = channels.map(ch => ch.name);
  vscode.postMessage({ type: 'channel-list-changed', channels: allInstances, signalChannelNames: signalNames });
}

// ===== External Channels: tree selection + config panel =====

/**
 * Check if a dot-separated path exists as a leaf node in the channelTree.
 * E.g. path="Plant.Controller.Temperature" traverses: Plant → Controller → Temperature
 */
function isPathInChannelTree(treePath: string, tree: ChannelTree[]): boolean {
  const segments = treePath.split('.');
  let current: ChannelTree[] = tree;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const node = current.find(n => n.id === seg);
    if (!node) { return false; }
    if (i === segments.length - 1) { return true; } // leaf found
    current = node.child ?? [];
  }
  return false;
}

function renderExtChannelList(): void {
  const section = $('#ext-channels-section');
  const container = $('#ext-channel-list');
  if (!section || !container) { return; }

  if (channelTree.length === 0 && extChannelInstances.length === 0) {
    section.style.display = 'none';
    return;
  }
  section.style.display = '';
  container.innerHTML = '';

  // Add button
  const addBtn = document.createElement('button');
  addBtn.className = 'btn btn-sm';
  addBtn.textContent = '+ Add';
  addBtn.disabled = isRunning || channelTree.length === 0;
  addBtn.addEventListener('click', () => openTreeSelectionPopup());
  container.appendChild(addBtn);

  // List of added external channels
  for (const ci of extChannelInstances) {
    const available = channelTree.length === 0 || isPathInChannelTree(ci.path, channelTree);

    const item = document.createElement('div');
    item.className = 'ext-ch-item';
    item.style.display = 'flex';
    item.style.alignItems = 'center';
    item.style.gap = '6px';
    item.style.padding = '3px 0';
    if (!available) { item.style.opacity = '0.45'; }

    // Color swatch
    const swatch = document.createElement('span');
    swatch.style.cssText = `display:inline-block;width:12px;height:12px;border-radius:3px;background:${available ? ci.color : '#888'};flex-shrink:0;`;
    item.appendChild(swatch);

    // Name (+ unavailable badge)
    const nameSpan = document.createElement('span');
    nameSpan.style.cssText = 'flex:1;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    if (available) {
      nameSpan.textContent = ci.name;
    } else {
      nameSpan.innerHTML = `${ci.name} <span style="color:#999;font-size:10px;">(不可用)</span>`;
    }
    nameSpan.title = ci.path;
    item.appendChild(nameSpan);

    // Configure button
    const cfgBtn = document.createElement('button');
    cfgBtn.className = 'btn btn-sm';
    cfgBtn.textContent = '\u2699';
    cfgBtn.title = 'Configure';
    cfgBtn.disabled = isRunning;
    cfgBtn.addEventListener('click', () => openChannelConfigPopup(ci.path));
    item.appendChild(cfgBtn);

    // Delete button
    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-sm btn-danger';
    delBtn.textContent = '\u2715';
    delBtn.title = 'Remove';
    delBtn.disabled = isRunning;
    delBtn.addEventListener('click', () => {
      extChannelInstances = extChannelInstances.filter(c => c.path !== ci.path);
      addedExternalChannels.delete(ci.path);
      syncDefaultGroup();
      renderExtChannelList();
      renderGroupList();
      notifyChannelListChanged();
      validateConfig();
    });
    item.appendChild(delBtn);

    container.appendChild(item);
  }
}

// ===== Tree Selection Popup =====
function openTreeSelectionPopup(): void {
  dismissPopup();
  const overlay = document.createElement('div');
  overlay.className = 'popup-overlay';
  overlay.id = 'tree-popup-overlay';

  const popup = document.createElement('div');
  popup.className = 'popup-dialog';
  popup.style.cssText = 'width:360px;max-height:70vh;display:flex;flex-direction:column;';

  const title = document.createElement('div');
  title.style.cssText = 'font-size:13px;font-weight:bold;color:var(--accent);padding:10px 14px;border-bottom:1px solid var(--border);';
  title.textContent = 'Select Channels';
  popup.appendChild(title);

  const treeContainer = document.createElement('div');
  treeContainer.style.cssText = 'flex:1;overflow-y:auto;padding:8px 14px;';

  // Track selected paths
  const selectedPaths = new Set<string>();

  function renderTreeNodes(nodes: ChannelTree[], ancestors: string[], container: HTMLElement): void {
    for (const node of nodes) {
      const currentPath = [...ancestors, node.id];
      const pathStr = currentPath.join('.');
      const leaf = isLeafNode(node);

      const row = document.createElement('div');
      row.style.cssText = `padding:2px 0;padding-left:${ancestors.length * 16}px;display:flex;align-items:center;gap:4px;font-size:11px;`;

      if (!leaf) {
        // Expandable node
        const toggle = document.createElement('span');
        toggle.style.cssText = 'cursor:pointer;user-select:none;width:14px;text-align:center;flex-shrink:0;';
        toggle.textContent = '\u25BC';
        const childDiv = document.createElement('div');
        let expanded = true;
        toggle.addEventListener('click', () => {
          expanded = !expanded;
          toggle.textContent = expanded ? '\u25BC' : '\u25B6';
          childDiv.style.display = expanded ? '' : 'none';
        });
        row.appendChild(toggle);

        const label = document.createElement('span');
        label.style.color = 'var(--text-secondary)';
        label.textContent = `${node.id} (${node.type})`;
        row.appendChild(label);
        container.appendChild(row);

        container.appendChild(childDiv);
        renderTreeNodes(node.child!, currentPath, childDiv);
      } else {
        // Leaf node — checkbox
        const alreadyAdded = addedExternalChannels.has(pathStr);
        const spacer = document.createElement('span');
        spacer.style.cssText = 'width:14px;flex-shrink:0;';
        row.appendChild(spacer);

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.style.accentColor = 'var(--accent)';
        cb.disabled = alreadyAdded;
        cb.checked = alreadyAdded;
        cb.addEventListener('change', () => {
          if (cb.checked) { selectedPaths.add(pathStr + '|' + node.id + '|' + node.type); }
          else { selectedPaths.delete(pathStr + '|' + node.id + '|' + node.type); }
        });
        row.appendChild(cb);

        const label = document.createElement('span');
        label.style.color = alreadyAdded ? 'var(--text-secondary)' : 'var(--text-primary)';
        label.textContent = node.id;
        if (alreadyAdded) { label.style.textDecoration = 'line-through'; label.style.opacity = '0.6'; }
        row.appendChild(label);

        const typeLabel = document.createElement('span');
        typeLabel.style.cssText = 'color:var(--text-secondary);font-size:10px;margin-left:4px;';
        typeLabel.textContent = `[${node.type}]`;
        row.appendChild(typeLabel);

        container.appendChild(row);
      }
    }
  }

  renderTreeNodes(channelTree, [], treeContainer);
  popup.appendChild(treeContainer);

  // Buttons
  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid var(--border);';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn btn-sm';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => dismissPopup());

  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'btn btn-sm btn-primary';
  confirmBtn.textContent = 'Confirm';
  confirmBtn.addEventListener('click', () => {
    for (const entry of selectedPaths) {
      const [pathStr, leafId, leafType] = entry.split('|');
      if (addedExternalChannels.has(pathStr)) { continue; }
      const ci = inferChannelConfig(leafType, leafId, pathStr, totalChannelColorIndex++);
      extChannelInstances.push(ci);
      addedExternalChannels.add(pathStr);
    }
    syncDefaultGroup();
    dismissPopup();
    renderExtChannelList();
    renderGroupList();
    notifyChannelListChanged();
    validateConfig();
  });

  btnRow.appendChild(cancelBtn);
  btnRow.appendChild(confirmBtn);
  popup.appendChild(btnRow);

  overlay.appendChild(popup);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) { dismissPopup(); } });
  document.body.appendChild(overlay);
}

// ===== Channel Configuration Popup =====
function openChannelConfigPopup(channelPath: string): void {
  const ci = extChannelInstances.find(c => c.path === channelPath);
  if (!ci) { return; }
  dismissPopup();

  const overlay = document.createElement('div');
  overlay.className = 'popup-overlay';
  overlay.id = 'config-popup-overlay';

  const popup = document.createElement('div');
  popup.className = 'popup-dialog';
  popup.style.cssText = 'width:380px;max-height:80vh;display:flex;flex-direction:column;';

  const title = document.createElement('div');
  title.style.cssText = 'font-size:13px;font-weight:bold;color:var(--accent);padding:10px 14px;border-bottom:1px solid var(--border);';
  title.textContent = 'Channel Configuration';
  popup.appendChild(title);

  const body = document.createElement('div');
  body.style.cssText = 'flex:1;overflow-y:auto;padding:10px 14px;display:flex;flex-direction:column;gap:10px;';

  // Working copy
  let workColor = ci.color;
  let workLineStyle = ci.lineStyle;
  let workCritUpper: string = ci.criticalUpper != null ? String(ci.criticalUpper) : '';
  let workCritUpperColor = ci.criticalUpperColor;
  let workCritLower: string = ci.criticalLower != null ? String(ci.criticalLower) : '';
  let workCritLowerColor = ci.criticalLowerColor;
  let workAlarm = ci.alarmEnabled;

  // Path (read-only)
  body.innerHTML += `<div class="ds-row"><label style="width:110px">Path</label><span style="font-size:11px;color:var(--text-secondary);word-break:break-all;">${ci.path}</span></div>`;

  // Data Type (read-only, if present)
  if (ci.dataType) {
    body.innerHTML += `<div class="ds-row"><label style="width:110px">Data Type</label><span style="font-size:11px;color:var(--accent);">${ci.dataType}</span></div>`;
  }

  // Color
  const colorRow = document.createElement('div');
  colorRow.className = 'ds-row';
  colorRow.innerHTML = '<label style="width:110px">Color</label>';
  const colorGrid = document.createElement('div');
  colorGrid.style.cssText = 'display:flex;flex-wrap:wrap;gap:3px;align-items:center;';
  for (const c of NEON_COLORS) {
    const swatch = document.createElement('span');
    swatch.style.cssText = `display:inline-block;width:18px;height:18px;border-radius:3px;background:${c};cursor:pointer;border:2px solid ${c === workColor ? '#fff' : 'transparent'};`;
    swatch.addEventListener('click', () => {
      workColor = c;
      colorGrid.querySelectorAll('span').forEach((s: any) => s.style.borderColor = 'transparent');
      swatch.style.borderColor = '#fff';
      customColorInput.value = c;
    });
    colorGrid.appendChild(swatch);
  }
  const customColorInput = document.createElement('input');
  customColorInput.type = 'color';
  customColorInput.value = workColor;
  customColorInput.style.cssText = 'width:28px;height:22px;border:none;background:none;cursor:pointer;padding:0;';
  customColorInput.addEventListener('input', () => {
    workColor = customColorInput.value;
    colorGrid.querySelectorAll('span').forEach((s: any) => s.style.borderColor = 'transparent');
  });
  colorGrid.appendChild(customColorInput);
  colorRow.appendChild(colorGrid);
  body.appendChild(colorRow);

  // Line Style
  const lsRow = document.createElement('div');
  lsRow.className = 'ds-row';
  lsRow.innerHTML = '<label style="width:110px">Line Style</label>';
  const lsSelect = document.createElement('select');
  lsSelect.style.cssText = 'background:var(--bg-primary);border:1px solid var(--border);color:var(--text-primary);padding:3px 6px;font-size:11px;border-radius:3px;';
  for (const ls of ['scatter', 'line', 'step'] as const) {
    const opt = document.createElement('option');
    opt.value = ls;
    opt.textContent = ls.charAt(0).toUpperCase() + ls.slice(1);
    if (ls === workLineStyle) { opt.selected = true; }
    lsSelect.appendChild(opt);
  }
  lsSelect.addEventListener('change', () => { workLineStyle = lsSelect.value as any; });
  lsRow.appendChild(lsSelect);
  body.appendChild(lsRow);

  // Alarm Enabled (placed above critical values so it can control their disabled state)
  const alarmRow = document.createElement('div');
  alarmRow.className = 'ds-row';
  alarmRow.innerHTML = '<label style="width:110px">Alarm Enable</label>';
  const alarmCb = document.createElement('input');
  alarmCb.type = 'checkbox';
  alarmCb.checked = workAlarm;
  alarmCb.style.accentColor = 'var(--accent)';
  alarmRow.appendChild(alarmCb);
  body.appendChild(alarmRow);

  // Critical Upper
  const cuRow = document.createElement('div');
  cuRow.className = 'ds-row';
  cuRow.innerHTML = '<label style="width:110px">Critical Upper</label>';
  const cuInput = document.createElement('input');
  cuInput.type = 'number';
  cuInput.value = workCritUpper;
  cuInput.placeholder = 'none';
  cuInput.style.cssText = 'width:80px;background:var(--bg-primary);border:1px solid var(--border);color:var(--text-primary);padding:3px 6px;font-size:11px;border-radius:3px;';
  cuInput.disabled = !workAlarm;
  cuInput.addEventListener('input', () => { workCritUpper = cuInput.value; });
  cuRow.appendChild(cuInput);
  const cuColorInput = document.createElement('input');
  cuColorInput.type = 'color';
  cuColorInput.value = workCritUpperColor;
  cuColorInput.style.cssText = 'width:28px;height:22px;border:none;background:none;cursor:pointer;padding:0;margin-left:4px;';
  cuColorInput.disabled = !workAlarm;
  cuColorInput.addEventListener('input', () => { workCritUpperColor = cuColorInput.value; });
  cuRow.appendChild(cuColorInput);
  body.appendChild(cuRow);

  // Critical Lower
  const clRow = document.createElement('div');
  clRow.className = 'ds-row';
  clRow.innerHTML = '<label style="width:110px">Critical Lower</label>';
  const clInput = document.createElement('input');
  clInput.type = 'number';
  clInput.value = workCritLower;
  clInput.placeholder = 'none';
  clInput.style.cssText = 'width:80px;background:var(--bg-primary);border:1px solid var(--border);color:var(--text-primary);padding:3px 6px;font-size:11px;border-radius:3px;';
  clInput.disabled = !workAlarm;
  clInput.addEventListener('input', () => { workCritLower = clInput.value; });
  clRow.appendChild(clInput);
  const clColorInput = document.createElement('input');
  clColorInput.type = 'color';
  clColorInput.value = workCritLowerColor;
  clColorInput.style.cssText = 'width:28px;height:22px;border:none;background:none;cursor:pointer;padding:0;margin-left:4px;';
  clColorInput.disabled = !workAlarm;
  clColorInput.addEventListener('input', () => { workCritLowerColor = clColorInput.value; });
  clRow.appendChild(clColorInput);
  body.appendChild(clRow);

  // Toggle critical inputs enabled/disabled when alarm checkbox changes
  alarmCb.addEventListener('change', () => {
    workAlarm = alarmCb.checked;
    cuInput.disabled = !workAlarm;
    cuColorInput.disabled = !workAlarm;
    clInput.disabled = !workAlarm;
    clColorInput.disabled = !workAlarm;
  });

  popup.appendChild(body);

  // Buttons
  const btnRow = document.createElement('div');
  btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid var(--border);';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn btn-sm';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => dismissPopup());

  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'btn btn-sm btn-primary';
  confirmBtn.textContent = 'Confirm';
  confirmBtn.addEventListener('click', () => {
    ci.color = workColor;
    ci.lineStyle = workLineStyle;
    ci.criticalUpper = workCritUpper !== '' ? parseFloat(workCritUpper) : null;
    ci.criticalUpperColor = workCritUpperColor;
    ci.criticalLower = workCritLower !== '' ? parseFloat(workCritLower) : null;
    ci.criticalLowerColor = workCritLowerColor;
    ci.alarmEnabled = workAlarm;
    dismissPopup();
    renderExtChannelList();
    notifyChannelListChanged();
    // Refresh chart rendering if running
    if (currentChannelNames.length > 0) {
      initSubCharts(currentChannelNames);
      vscode.postMessage({ type: 'request-full-update' });
    }
  });

  btnRow.appendChild(cancelBtn);
  btnRow.appendChild(confirmBtn);
  popup.appendChild(btnRow);

  overlay.appendChild(popup);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) { dismissPopup(); } });
  document.body.appendChild(overlay);
}

function dismissPopup(): void {
  const el = document.querySelector('.popup-overlay');
  if (el) { el.remove(); }
}

function validateConfig(): void {
  configErrors = [];

  if (traceConfig) {
    if (!traceConfig.taskList || traceConfig.taskList.length === 0) {
      configErrors.push('No task available. Please configure taskList externally.');
    } else {
      const taskSelect = $('#task-select') as HTMLSelectElement;
      if (taskSelect) {
        const selectedPeriod = parseInt(taskSelect.value);
        const found = traceConfig.taskList.some(t => t.period === selectedPeriod);
        if (!found) {
          configErrors.push(`Selected task (period=${selectedPeriod}\u03BCs) no longer exists in taskList`);
        }
      }
    }
  }

  // Show/hide error banner
  const banner = $('#config-error-banner');
  if (banner) {
    if (configErrors.length > 0) {
      banner.style.display = 'block';
      banner.textContent = configErrors.join('; ');
    } else {
      banner.style.display = 'none';
      banner.textContent = '';
    }
  }

  // Disable Start if errors or no channels
  const startBtn = $('#start-btn') as HTMLButtonElement;
  if (startBtn && !isRunning) {
    const hasAnyChannels = channels.length > 0 || extChannelInstances.length > 0;
    startBtn.disabled = configErrors.length > 0 || !hasAnyChannels;
  }
}

function showStartError(errorMsg: string): void {
  const banner = $('#config-error-banner');
  if (banner) {
    banner.style.display = 'block';
    banner.style.borderColor = '#f44';
    banner.style.color = '#f44';
    banner.style.background = 'rgba(255, 68, 68, 0.1)';
    banner.textContent = `Start failed: ${errorMsg}`;
  }
  // Auto-hide after 8 seconds
  setTimeout(() => {
    if (banner && banner.textContent?.startsWith('Start failed:')) {
      banner.style.display = 'none';
      banner.textContent = '';
    }
  }, 8000);
}

function updateUIState(): void {
  const startBtn = $('#start-btn') as HTMLButtonElement;
  const stopBtn = $('#stop-btn') as HTMLButtonElement;
  const addBtn = $('#add-channel-btn') as HTMLButtonElement;
  const statusDot = $('#status-dot');
  const statusText = $('#status-text');
  const taskSelect = $('#task-select') as HTMLSelectElement;

  const loadHistoryBtn = $('#load-history-btn') as HTMLButtonElement;
  const hasAnyChannels = channels.length > 0 || extChannelInstances.length > 0;
  const exportBtn = $('#export-data-btn') as HTMLButtonElement;
  if (startBtn) { startBtn.disabled = isRunning || configErrors.length > 0 || !hasAnyChannels; }
  if (stopBtn) { stopBtn.disabled = !isRunning; }
  if (addBtn) { addBtn.disabled = isRunning; }
  if (loadHistoryBtn) { loadHistoryBtn.disabled = isRunning; }
  if (taskSelect) { taskSelect.disabled = isRunning; }
  // Export button: enabled only after start → collect data → stop cycle
  if (exportBtn) { exportBtn.disabled = !exportEnabled || isRunning || _isExporting; }

  if (statusDot) { statusDot.className = 'status-dot' + (isRunning ? ' running' : ''); }
  if (statusText) { statusText.textContent = isRunning ? 'Running' : 'Stopped'; }

  const infoRate = $('#info-rate');
  if (infoRate) {
    const periodUs = parseInt(taskSelect?.value || '0');
    infoRate.textContent = isRunning && periodUs > 0
      ? `${periodUs}\u03BCs (${Math.round(1_000_000 / periodUs)} Hz)`
      : '-';
  }

  // Re-render external channel checkboxes (disable during running)
  renderExtChannelList();

  // Reset state when starting
  if (isRunning) {
    autoScrollEnabled = true;
    viewSpanMs = 5000;
    latestTMax = 0;
    desiredXMin = null;
    desiredXMax = null;
    const cb = $('#auto-scroll-check') as HTMLInputElement;
    if (cb) { cb.checked = true; }
    vscode.postMessage({ type: 'auto-scroll', enabled: true });
  }

  renderChannelList();
}

// ===== Init =====
ensureDefaultGroup();
updatePanelSummary();
renderGroupList();
vscode.postMessage({ type: 'webview-ready' });
