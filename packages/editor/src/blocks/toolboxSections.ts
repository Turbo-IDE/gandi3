/*
 * 积木栏里可折叠的那些小节叫什么（makeToolboxXml.js 的 section() 用）。
 *
 * 单独放在 .ts 里：i18n:extract 只扫 .ts / .tsx，写在 makeToolboxXml.js 里的 t() 进不了词表。
 */
import {t} from '@/i18n';

// 每次生成积木栏时现取，换了语言下一次刷新就对。
const names = {
    position: () => t('坐标', {_: '积木栏'}),
    rotation: () => t('旋转', {_: '积木栏'}),
    follow: () => t('跟随', {_: '积木栏'}),
    bubble: () => t('对话框', {_: '积木栏'}),
    video: () => t('视频', {_: '积木栏'}),
    size: () => t('大小', {_: '积木栏'}),
    stretch: () => t('拉伸', {_: '积木栏'}),
    effects: () => t('特效', {_: '积木栏'}),
    visibility: () => t('显示与图层', {_: '积木栏'}),
    backdropInfo: () => t('背景信息', {_: '积木栏'}),
    costumeInfo: () => t('造型信息', {_: '积木栏'}),
    playback: () => t('播放控制', {_: '积木栏'}),
    soundEffects: () => t('音效', {_: '积木栏'}),
    volume: () => t('音量', {_: '积木栏'}),
    soundInfo: () => t('声音信息', {_: '积木栏'}),
    soundTags: () => t('声音标签', {_: '积木栏'}),
    moreLoops: () => t('更多循环', {_: '积木栏'}),
    clones: () => t('克隆', {_: '积木栏'}),
    mouse: () => t('鼠标', {_: '积木栏'}),
    frameRate: () => t('帧率', {_: '积木栏'}),
    text: () => t('文字', {_: '积木栏'}),
    math: () => t('数学', {_: '积木栏'})
};

export type ToolboxSection = keyof typeof names;

/**
 * 一节的标题，已经翻译好。
 * @param key 哪一节。
 * @returns 标题。
 */
export const toolboxSectionName = (key: ToolboxSection): string => names[key]();
