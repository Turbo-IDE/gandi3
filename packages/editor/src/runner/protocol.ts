/**
 * 编辑器 ⇄ 后台舞台（runner.html，同源 iframe）之间的消息。设计见 docs/collaboration/ai-mcp-design.md §8.2。
 *
 * 只接受这几条固定指令，每条一个回复。作品以 sb3 字节整份传进去（可转移对象，不复制）。
 */
import type {RunOptions, StateQuery, LogQuery} from '@/agent/runner';
import type {SceneRuntimeArgs} from '@/agent/sceneRuntime';

/** Live project settings, transported without writing a configuration comment to the host project. */
export interface RunnerProjectOptions {
    framerate: number;
    stageWidth: number;
    stageHeight: number;
}

export type RunnerRequest =
    | {op: 'load'; sb3: ArrayBuffer; options?: RunnerProjectOptions}
    | {op: 'logs'; query: LogQuery}
    | {op: 'run'; options: RunOptions}
    | {op: 'state'; query: StateQuery}
    | {op: 'assert'; checks: string[]}
    | {op: 'screenshot'; width: number; height: number; format?: 'png' | 'jpeg'; scene?: string}
    | {op: 'scene'; args: SceneRuntimeArgs}
    | {op: 'stop'};

export interface RunnerMessage {
    /** 用来认出是 runner 协议的消息（页面上别的 postMessage 不理） */
    gandiRunner: 1;
    id: number;
    request: RunnerRequest;
}

export interface RunnerReply {
    gandiRunner: 1;
    id: number;
    ok: boolean;
    result?: unknown;
    error?: {code: string; message: string; details?: unknown};
}

export interface RunnerProgress {
    gandiRunner: 1;
    id: number;
    progress: {op: RunnerRequest['op']; phase: string; pendingSkins?: number};
}

/** runner 启动好了（能收指令了） */
export interface RunnerReady {
    gandiRunner: 1;
    ready: true;
}
