export interface JsonSchema {
    type?: string;
    properties?: Record<string, JsonSchema>;
    required?: readonly string[];
    additionalProperties?: boolean | JsonSchema;
    items?: JsonSchema;
    anyOf?: readonly JsonSchema[];
    enum?: readonly unknown[];
    minLength?: number; maxLength?: number;
    minimum?: number; maximum?: number; exclusiveMinimum?: number;
    minItems?: number; maxItems?: number;
}
export interface ToolDescriptor {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: JsonSchema;
    readonly effects: readonly string[];
    readonly binding: 'none' | 'session';
    readonly approval: readonly string[];
    readonly revision: string | null;
}
export const toolDescriptors: readonly ToolDescriptor[];
export const toolContract: Readonly<Record<string, ToolDescriptor>>;
export function validateToolArgs<T>(name: string, args: T): T;
export function requiresBinding(name: string, args?: Record<string, unknown>): boolean;
export function isReadonlyTool(name: string, args?: Record<string, unknown>): boolean;
export function timeoutFor(name: string, args?: Record<string, unknown>): number;
export const MAX_TIMEOUT_MS: number;
export function clampTimeout(ms: number): number;
export function isProjectGeneration(value: unknown): value is string | number;
export const contractVersion: number;
export const contractFingerprint: string;
// Invalid calls throw Error with code E_ARGS/E_TOOL, message and optional path.
