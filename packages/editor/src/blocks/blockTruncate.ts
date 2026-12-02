/**
 * 积木长文本截断的两项设置：开不开、超过多宽开始截。
 *
 * 截断本身在积木库里（gandi-blocks/core/field.js 的 truncateToWidth），按渲染宽度
 * 截、只截显示。这里只是把设置翻译成 `Blockly.Field.TRUNCATE_ENABLED` 和
 * `Blockly.Field.MAX_DISPLAY_WIDTH`，变了的时候清掉宽度缓存、把每个工作区重排一遍
 * —— 已经画出来的积木不会自己跟着变。
 */

import {
    BLOCK_TRUNCATE_WIDTH_MAX, BLOCK_TRUNCATE_WIDTH_MIN, getSettings, onSettingsChanged, Settings
} from '@/settings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

export const clampTruncateWidth = (value: number): number =>
    Math.round(Math.max(BLOCK_TRUNCATE_WIDTH_MIN, Math.min(BLOCK_TRUNCATE_WIDTH_MAX, value)));

let applied: {on: boolean; width: number} | null = null;

const apply = (settings: Settings): void => {
    const Blockly = blockly();
    const field = Blockly?.Field;
    if (!field) {
        return;
    }
    const on = settings.blockTruncateLongText !== false;
    const width = clampTruncateWidth(Number(settings.blockTruncateWidth) || 0);
    // 第一次拿积木库自己的当前值作比较：设置是默认值时什么都不用重排。
    applied ??= {on: field.TRUNCATE_ENABLED !== false, width: Number(field.MAX_DISPLAY_WIDTH)};
    if (applied.on === on && applied.width === width) {
        return;
    }
    applied = {on, width};
    field.TRUNCATE_ENABLED = on;
    field.MAX_DISPLAY_WIDTH = width;
    field.clearTextWidthCache?.();
    for (const ws of (Blockly.Workspace?.getAll?.() ?? []) as Any[]) {
        if (ws && typeof ws.rerenderAll === 'function' && ws.rendered) {
            try {
                ws.rerenderAll();
            } catch (err) {
                console.warn('[blocks] 截断设置变更后重排失败', err);
            }
        }
    }
};

let installed = false;

/** 装上设置监听并应用一次当前设置。可以重复调用。 */
export const installBlockTruncate = (): void => {
    apply(getSettings());
    if (installed) {
        return;
    }
    installed = true;
    onSettingsChanged(apply);
};
