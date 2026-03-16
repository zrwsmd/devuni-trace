# VS Code 扩展间通信机制

本文档总结了 VS Code 扩展之间进行通信的各种方式，包括方法调用、回调注册、事件通知等机制。

---

## 目录

1. [命令方式（Command-based）](#1-命令方式command-based)
2. [Extension API 导出方式](#2-extension-api-导出方式)
3. [事件回调机制](#3-事件回调机制)
4. [通信方式对比](#4-通信方式对比)
5. [最佳实践](#5-最佳实践)

---

## 1. 命令方式（Command-based）

### 1.1 基本原理

通过 VS Code 的命令系统进行通信，使用字符串标识符调用命令。

### 1.2 实现方式

#### 提供方（扩展 A）

```typescript
// extension.ts
export function activate(context: vscode.ExtensionContext) {
  // 注册命令
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'extensionA.doSomething',
      (arg1: string, arg2: number) => {
        console.log(`Received: ${arg1}, ${arg2}`);
        return { success: true, data: 'result' };
      }
    )
  );
}
```

#### 调用方（扩展 B）

```typescript
// 调用扩展 A 的命令
const result = await vscode.commands.executeCommand(
  'extensionA.doSomething',
  'hello',
  42
);
console.log(result); // { success: true, data: 'result' }
```

### 1.3 package.json 配置

```json
{
  "contributes": {
    "commands": [
      {
        "command": "extensionA.doSomething",
        "title": "Do Something"
      }
    ]
  }
}
```

### 1.4 优缺点

**优点：**
- 简单易用，无需获取扩展实例
- 支持异步调用（返回 Promise）
- 可以在命令面板中手动触发

**缺点：**
- 无类型检查（字符串调用）
- 参数类型不安全
- 性能略低（需要命令分发）
- 调用方不知道命令是否存在

---

## 2. Extension API 导出方式

### 2.1 基本原理

扩展的 `activate()` 函数可以返回一个对象作为公共 API，其他扩展通过 `getExtension().exports` 访问。

### 2.2 实现方式

#### 提供方（扩展 A）

```typescript
// extension.ts
export interface ExtensionAAPI {
  doSomething(arg1: string, arg2: number): Promise<{ success: boolean; data: string }>;
  registerCallback(callback: (data: any) => void): void;
}

export function activate(context: vscode.ExtensionContext): ExtensionAAPI {
  // 内部实现
  const callbacks: ((data: any) => void)[] = [];

  // 导出公共 API
  return {
    doSomething: async (arg1: string, arg2: number) => {
      console.log(`Received: ${arg1}, ${arg2}`);
      return { success: true, data: 'result' };
    },
    
    registerCallback: (callback: (data: any) => void) => {
      callbacks.push(callback);
    }
  };
}
```

#### 调用方（扩展 B）

```typescript
import { ExtensionAAPI } from 'extensionA'; // 需要安装类型定义

// 获取扩展实例
const extension = vscode.extensions.getExtension<ExtensionAAPI>('publisher.extensionA');

if (!extension) {
  throw new Error('Extension A not found');
}

// 激活扩展（如果尚未激活）
const api = await extension.activate();

// 调用 API（有类型检查）
const result = await api.doSomething('hello', 42);
console.log(result.data); // TypeScript 知道 result 的类型

// 注册回调
api.registerCallback((data) => {
  console.log('Callback triggered:', data);
});
```

### 2.3 类型定义共享

为了让调用方获得类型检查，需要共享类型定义：

**方式 1：发布独立的类型包**

```bash
# extensionA-types 包
npm install @extensionA/types
```

**方式 2：在主扩展中导出类型**

```typescript
// extensionA/src/api.ts
export interface ExtensionAAPI {
  doSomething(arg1: string, arg2: number): Promise<Result>;
}

// extensionA/package.json
{
  "main": "./out/extension.js",
  "types": "./out/api.d.ts"
}
```

### 2.4 优缺点

**优点：**
- **类型安全**：完整的 TypeScript 类型检查
- **性能更好**：直接函数调用，无命令分发
- **IDE 支持**：自动补全、参数提示
- **灵活性高**：可以导出复杂对象、类实例等

**缺点：**
- 需要共享类型定义
- 调用前需要检查扩展是否安装
- 需要显式激活扩展

---

## 3. 事件回调机制

### 3.1 方式一：通过命令注册回调

#### 提供方（扩展 A）

```typescript
export function activate(context: vscode.ExtensionContext) {
  // 当某个事件发生时，调用注册的命令
  function notifyStop(traceId: string, reason: string) {
    // 调用外部注册的回调命令
    vscode.commands.executeCommand('extensionB.onStopNotify', {
      traceId,
      reason,
      timestamp: Date.now()
    });
  }

  // 导出 API，允许外部指定回调命令
  return {
    startTrace: (config: { onStop?: string }) => {
      // 保存回调命令名称
      const callbackCommand = config.onStop;
      
      // 当停止时触发
      setTimeout(() => {
        if (callbackCommand) {
          vscode.commands.executeCommand(callbackCommand, {
            traceId: 'trace-123',
            reason: 'user-stopped'
          });
        }
      }, 5000);
    }
  };
}
```

#### 调用方（扩展 B）

```typescript
export function activate(context: vscode.ExtensionContext) {
  // 注册回调命令
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'extensionB.onStopNotify',
      (payload: { traceId: string; reason: string; timestamp: number }) => {
        console.log(`Trace ${payload.traceId} stopped: ${payload.reason}`);
        vscode.window.showInformationMessage(`Trace stopped at ${new Date(payload.timestamp)}`);
      }
    )
  );

  // 调用扩展 A 的 API，传入回调命令名称
  const extensionA = vscode.extensions.getExtension('publisher.extensionA');
  const api = await extensionA?.activate();
  
  api?.startTrace({
    onStop: 'extensionB.onStopNotify'  // 传入回调命令名称
  });
}
```

### 3.2 方式二：通过 API 直接注册函数回调

#### 提供方（扩展 A）

```typescript
export interface ExtensionAAPI {
  onDataReceived(callback: (data: DataPayload) => void): vscode.Disposable;
}

export function activate(context: vscode.ExtensionContext): ExtensionAAPI {
  const dataCallbacks: ((data: DataPayload) => void)[] = [];

  // 模拟数据接收
  setInterval(() => {
    const data = { value: Math.random() };
    // 触发所有回调
    dataCallbacks.forEach(cb => cb(data));
  }, 1000);

  return {
    onDataReceived: (callback: (data: DataPayload) => void) => {
      dataCallbacks.push(callback);
      
      // 返回 Disposable 用于取消注册
      return new vscode.Disposable(() => {
        const index = dataCallbacks.indexOf(callback);
        if (index > -1) {
          dataCallbacks.splice(index, 1);
        }
      });
    }
  };
}
```

#### 调用方（扩展 B）

```typescript
const extensionA = vscode.extensions.getExtension<ExtensionAAPI>('publisher.extensionA');
const api = await extensionA?.activate();

// 注册回调
const disposable = api?.onDataReceived((data) => {
  console.log('Received data:', data);
});

// 取消注册
context.subscriptions.push(disposable!);
```

### 3.3 方式三：使用 EventEmitter

#### 提供方（扩展 A）

```typescript
import { EventEmitter } from 'events';

export interface ExtensionAAPI {
  events: EventEmitter;
}

export function activate(context: vscode.ExtensionContext): ExtensionAAPI {
  const events = new EventEmitter();

  // 模拟事件触发
  setInterval(() => {
    events.emit('data', { value: Math.random() });
  }, 1000);

  return { events };
}
```

#### 调用方（扩展 B）

```typescript
const extensionA = vscode.extensions.getExtension<ExtensionAAPI>('publisher.extensionA');
const api = await extensionA?.activate();

// 监听事件
api?.events.on('data', (data) => {
  console.log('Received data:', data);
});

// 取消监听
api?.events.off('data', callback);
```

### 3.4 方式四：使用 VS Code Event 模式

```typescript
import * as vscode from 'vscode';

export interface ExtensionAAPI {
  onDataReceived: vscode.Event<DataPayload>;
}

export function activate(context: vscode.ExtensionContext): ExtensionAAPI {
  const onDataReceivedEmitter = new vscode.EventEmitter<DataPayload>();

  // 模拟数据接收
  setInterval(() => {
    onDataReceivedEmitter.fire({ value: Math.random() });
  }, 1000);

  return {
    onDataReceived: onDataReceivedEmitter.event  // 导出 event 而非 emitter
  };
}
```

调用方：

```typescript
const api = await extensionA?.activate();

// 监听事件（返回 Disposable）
const disposable = api?.onDataReceived((data) => {
  console.log('Received data:', data);
});

context.subscriptions.push(disposable!);
```

---

## 4. 通信方式对比

| 特性 | 命令方式 | Extension API | 命令回调 | 函数回调 | EventEmitter | VS Code Event |
|------|---------|--------------|---------|---------|--------------|---------------|
| **类型安全** | ❌ | ✅ | ❌ | ✅ | ⚠️ | ✅ |
| **性能** | 中 | 高 | 中 | 高 | 高 | 高 |
| **实现复杂度** | 低 | 中 | 低 | 中 | 中 | 高 |
| **IDE 支持** | ❌ | ✅ | ❌ | ✅ | ⚠️ | ✅ |
| **解耦程度** | 高 | 低 | 高 | 低 | 低 | 低 |
| **适用场景** | 简单调用 | 复杂 API | 事件通知 | 实时回调 | 多事件 | 标准事件 |

---

## 5. 最佳实践

### 5.1 选择合适的通信方式

```typescript
// ✅ 推荐：简单操作用命令
vscode.commands.executeCommand('workbench.action.files.save');

// ✅ 推荐：复杂 API 用 Extension API
const api = await extension.activate();
const result = await api.startTrace({ taskName: 'Task1', period: 100 });

// ✅ 推荐：事件通知用命令回调（解耦）
api.startTrace({ onStop: 'myExtension.onStopHandler' });

// ✅ 推荐：实时数据流用函数回调或 Event
const disposable = api.onDataReceived((data) => { /* ... */ });
```

### 5.2 错误处理

```typescript
// 检查扩展是否存在
const extension = vscode.extensions.getExtension('publisher.extensionA');
if (!extension) {
  vscode.window.showErrorMessage('Extension A is not installed');
  return;
}

// 激活可能失败
try {
  const api = await extension.activate();
  // 使用 api
} catch (error) {
  console.error('Failed to activate extension:', error);
}

// 命令可能不存在
try {
  await vscode.commands.executeCommand('unknown.command');
} catch (error) {
  console.error('Command failed:', error);
}
```

### 5.3 生命周期管理

```typescript
export function activate(context: vscode.ExtensionContext) {
  const extensionA = vscode.extensions.getExtension('publisher.extensionA');
  const api = await extensionA?.activate();

  // 注册回调
  const disposable = api?.onDataReceived((data) => {
    console.log(data);
  });

  // 确保在扩展停用时清理
  if (disposable) {
    context.subscriptions.push(disposable);
  }
}
```

### 5.4 版本兼容性

```typescript
// 检查扩展版本
const extension = vscode.extensions.getExtension('publisher.extensionA');
const version = extension?.packageJSON.version;

if (version && semver.gte(version, '2.0.0')) {
  // 使用新 API
  const api = await extension.activate();
  api.newMethod();
} else {
  // 使用旧命令
  vscode.commands.executeCommand('extensionA.oldCommand');
}
```

### 5.5 DevUni-Trace 项目实战示例

#### 场景：外部扩展调用 Trace 并监听停止事件

```typescript
// 外部扩展代码
export function activate(context: vscode.ExtensionContext) {
  // 1. 注册停止回调命令
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'myExtension.onTraceStop',
      (payload: { traceId: string; event: string; reason: string }) => {
        console.log(`Trace ${payload.traceId} stopped: ${payload.reason}`);
        // 处理停止事件，例如保存数据、清理资源等
      }
    )
  );

  // 2. 获取 DevUni-Trace API
  const traceExt = vscode.extensions.getExtension('devuni-trace');
  const traceAPI = await traceExt?.activate();

  // 3. 打开 Trace 窗口并配置回调
  const traceId = traceAPI?.openTraceViewer({
    name: 'My Custom Trace',
    taskList: [
      { taskName: 'Fast Task', period: 100 },
      { taskName: 'Slow Task', period: 1000 }
    ],
    channelList: [
      { name: 'Temperature' },
      { name: 'Pressure' }
    ],
    onStop: 'myExtension.onTraceStop'  // 指定停止回调
  });

  // 4. 推送外部数据
  setInterval(() => {
    traceAPI?.pushData(traceId, {
      'Temperature': [[Date.now(), Math.random() * 100]],
      'Pressure': [[Date.now(), Math.random() * 10]]
    });
  }, 100);
}
```

---

## 6. 总结

### 通信方式选择指南

1. **简单命令调用** → 使用 `vscode.commands.executeCommand`
2. **复杂 API 交互** → 使用 Extension API 导出
3. **事件通知（解耦）** → 使用命令回调
4. **实时数据流** → 使用函数回调或 VS Code Event
5. **多种事件类型** → 使用 EventEmitter

### 关键原则

- **类型安全优先**：尽可能使用 Extension API 获得类型检查
- **适度解耦**：命令方式更解耦，API 方式更高效
- **生命周期管理**：始终使用 `context.subscriptions` 管理资源
- **错误处理**：检查扩展存在性和激活状态
- **文档完善**：为导出的 API 提供清晰的类型定义和文档
