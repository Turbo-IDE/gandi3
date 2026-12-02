import React from 'react';
import {catalog, templateText, type Template} from '@/quickadd/catalog';
import {matchQuery, tokenize} from '../match';
import {hasHan} from '../pinyin';
import BlockThumb from './hitThumb';
import {previewDom} from './replaceDraw';
import {applyBlockEdits, type ApplyMode} from './blockApply';
import {beforeXmlOf, checkPlan, findBlocks, type BlockHit} from './blockMatch';
import type {ReplaceScope} from './valueMatch';
import type {BlockWellValue} from './wellValue';
import type {ApplyOutcome, ResultRow} from './ReplacePanel';
import {t} from '@/i18n';

/**
 * 查找替换的积木那一半：把 `blockMatch` / `blockApply` 接成面板要的形状。
 *
 * 面板只有一套界面，值和积木两套引擎的差别收在这里和 `ReplacePanel` 里各自的适配函数中：
 * 两边都交出同一种结果行（`ResultRow`），所以列表、勾选、底栏只写一遍。
 *
 * 比值那一半多管三件事：
 *
 *  1. **形状不兼容就不让换**（堆叠块换成报告块之类）。原因贴在结果区顶上，替换按钮同时
 *     禁用并在旁边写明，而不是让人点下去之后发现作品散了。
 *  2. **会丢东西的逐条写在那一行右边**。新积木的槽比旧的少、肚子少一个、下半截接不上，
 *     每一条都写成「会丢掉：…」。丢掉的不往别处挪，挪出去就是一堆找不到的孤儿脚本。
 *  3. **自制积木拦下来**。换掉一个 `procedures_call` 的名字是改定义，不是替换。
 */

export interface BlockSearch {
    rows: ResultRow[];
    hits: BlockHit[];
    /** 命中了但没列出来的处数，这些不会被改。 */
    hidden: number;
    ms: number;
    /** 走过了多少个角色。 */
    targets: number;
    /** 这两块换不了时的原因；能换就是空串。 */
    error: string;
}

/** 这一行右边那句话：会丢掉什么、造块时哪些没能照办。 */
const noteOf = (hit: BlockHit): string => [
    hit.losses.length ? t('将丢失：{p}', {p: hit.losses.join('、')}) : '',
    ...hit.notes
].filter(Boolean).join('；');

const rowOf = (hit: BlockHit, withAfter: boolean): ResultRow => ({
    key: hit.key,
    targetId: hit.targetId,
    blockId: hit.blockId,
    fileId: hit.fileId,
    groupKey: `${hit.targetId}|${hit.fileId}`,
    groupLabel: [hit.sceneName, hit.targetName, hit.fileName].filter(Boolean).join(' · ') ||
        hit.targetName,
    skip: withAfter ? hit.skip : undefined,
    note: withAfter ? noteOf(hit) : '',
    before: () => previewDom(beforeXmlOf(hit)),
    after: withAfter && !hit.skip ? () => previewDom(hit.afterXml) : null,
    sig: withAfter ? hit.afterXml : ''
});

/**
 * 找一遍。
 *
 * 「换成」还空着时也要出结果，那时面板就是一个纯粹的查找工具。而 `findBlocks` 的契约是
 * 「算出每一处改完长什么样」，没有「换成」它一条都不给，所以这时借「找什么」自己当「换成」
 * 跑一遍，只取命中，把算出来的改后、会丢什么、不能换的原因全部丢掉：那些是拿假的「换成」
 * 算出来的，写在界面上会骗人。
 * @param find 「找什么」里放着的积木。
 * @param to 「换成」里放着的积木，可以是空的。
 * @param scope 找多大一片。
 * @return 结果行加统计。
 */
export const runBlockSearch = (
    find: BlockWellValue | null, to: BlockWellValue | null, scope: ReplaceScope
): BlockSearch => {
    if (!find) {
        return {rows: [], hits: [], hidden: 0, ms: 0, targets: 0, error: ''};
    }
    const error = to ? (checkPlan(find, to).error ?? '') : '';
    const got = findBlocks({find, to: to ?? find, scope});
    const withAfter = Boolean(to);
    if (!withAfter) {
        for (const hit of got.hits) {
            hit.skip = undefined;
            hit.losses = [];
            hit.notes = [];
            hit.afterXml = '';
        }
    }
    return {
        rows: got.hits.map(hit => rowOf(hit, withAfter)),
        hits: got.hits,
        hidden: got.hidden,
        ms: got.ms,
        targets: got.targets,
        error
    };
};

/**
 * 真的换下去。
 * @param hits 要换的那些。
 * @param host 记撤销的那个工作区，没有就传 null。
 * @param mode `'delete'` 是把这些积木删掉（C 形积木里的积木留下，报告块的槽恢复默认）。
 * @return 换掉了多少、跨了几个角色、几处没写进去。
 */
export const applyBlocks = (hits: BlockHit[], host: unknown, mode: ApplyMode = 'replace'): ApplyOutcome => {
    const report = applyBlockEdits(hits, host, mode);
    return {
        changed: report.changed,
        removed: report.removed,
        targets: report.targets,
        failed: report.failed,
        failures: report.failures.map(one => ({why: one.why, hit: one.hit}))
    };
};

/* --- 打字时的积木建议 ------------------------------------------------------- */

/**
 * 一条建议：用户打的那个词看着像这块积木的名字。
 */
export interface BlockSuggestion {
    key: string;
    /** 画这块积木、以及放进输入位用的 XML。 */
    xml: string;
    /** 积木上的字，写在 title 上。 */
    text: string;
}

/**
 * 拿积木上**写死的那些字**当它的名字。
 *
 * 槽里的默认值不算名字：打「10」是在找一个值，不该冒出一排「移动 (10) 步」。
 * @param tpl 一块积木的模板。
 * @return 名字，没有写死的字就是空串。
 */
const nameOf = (tpl: Template): string =>
    tpl.parts.map(part => ('lit' in part ? part.lit : '')).filter(Boolean).join(' ');

/** 一块积木的 XML 文本。清单里那份元素是共用的，每次现序列化一份出去。 */
const xmlOf = (tpl: Template): string => new XMLSerializer().serializeToString(tpl.xml);

/**
 * 按名字找积木。
 *
 * 用的是全局搜索那一套 `matchQuery`，所以拼音、缩写、汉字顺序模糊都认，两处的命中口径
 * 一致：用户在 `Ctrl` + `F` 里打「rg」能找到「如果」，在这里也应该能。
 *
 * 单个字母不给建议：`a` 能对上一大半积木，列出来全是噪音。单个汉字给 —— 「说」「等」
 * 本来就是一块积木的全名。
 * @param query 用户打进输入位的那串字。
 * @param max 最多给几条。
 * @return 按得分从高到低，同名的只留一条。
 */
export const suggestBlocks = (query: string, max = 5): BlockSuggestion[] => {
    const raw = query.trim();
    if (!raw || (raw.length < 2 && !hasHan(raw))) {
        return [];
    }
    const words = tokenize(raw);
    if (!words.length) {
        return [];
    }
    let list: Template[] = [];
    try {
        list = catalog();
    } catch {
        // 积木库还没加载好，这一轮就不给建议。
        return [];
    }
    const scored: Array<{tpl: Template; name: string; score: number}> = [];
    for (const tpl of list) {
        const name = nameOf(tpl);
        if (!name) {
            continue;
        }
        const hit = matchQuery(words, name);
        if (hit) {
            scored.push({tpl, name, score: hit.score});
        }
    }
    // 分一样时短的排前面：打「如果」，先给「如果 ◇ 那么」，再给「如果 ◇ 那么否则」。
    scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length);
    const out: BlockSuggestion[] = [];
    const seen = new Set<string>();
    for (const one of scored) {
        if (seen.has(one.tpl.key)) {
            continue;
        }
        seen.add(one.tpl.key);
        out.push({key: one.tpl.key, xml: xmlOf(one.tpl), text: templateText(one.tpl)});
        if (out.length >= max) {
            break;
        }
    }
    return out;
};

/** 一条建议画成一块可以点的真积木；`active` 是「格子里现在就是这块」。 */
export const SuggestBlock: React.FC<{
    item: BlockSuggestion;
    onPick: (xml: string) => void;
    active?: boolean;
}> = ({item, onPick, active = false}) => (
    <button
        type="button"
        className={`bw-tip${active ? ' is-on' : ''}`}
        title={active ? item.text : t('用「{text}」查找', {text: item.text})}
        onClick={() => onPick(item.xml)}
    >
        <BlockThumb id={`tip|${item.key}`} make={() => previewDom(item.xml)} maxH={96} />
    </button>
);
