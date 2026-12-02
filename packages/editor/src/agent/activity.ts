/**
 * CLI 在这个编辑器里做了什么：正在跑的请求、刚做完的、改到了哪些文件和角色。
 *
 * 只记从本机 CLI 进来的请求（localMcp 的 answer 前后各记一笔），编辑器自己调工具不算。
 * CLI 的写入是一次性整份写进去的，没有「边写边看」的过程，所以这里给界面的是三样：
 * 现在在干什么（顶栏）、这一轮做过什么（下拉里的列表）、刚被改的角色（角色栏里亮一下）。
 */

import {t} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type ActivityKind = 'look' | 'write' | 'run' | 'view' | 'turn' | 'other';

export interface ActivityEntry {
    id: number;
    method: string;
    kind: ActivityKind;
    /** 给人看的对象：「角色1 / main.js」这种，没有就是空串。 */
    subject: string;
    /** 写到的文件（虚拟路径），点过去用。 */
    paths: string[];
    /** 写到的角色 id，角色栏亮一下用。 */
    targets: string[];
    startedAt: number;
    endedAt: number | null;
    ok: boolean | null;
    error?: string;
    /** 第几轮（CLI 每开一轮 begin_turn 加一；隔了很久没动静也算新的一轮）。 */
    turn: number;
}

const KIND: Record<string, ActivityKind> = {
    read_file: 'look', list_files: 'look', search_files: 'look', find_files: 'look', get_overview: 'look',
    project_outline: 'look', preview_edit: 'look', check: 'look', read_state: 'look', read_logs: 'look',
    changes_since: 'look', list_turns: 'look', get_blocks_help: 'look', get_guide: 'look', list_extensions: 'look',
    write_file: 'write', write_files: 'write', edit_file: 'write', apply_patch: 'write', arrange: 'write',
    scene_edit: 'write', set_project_settings: 'write', add_extension: 'write', restore: 'write', undo_turn: 'write',
    run: 'run', run_test_suite: 'run', assert: 'run', runner_reload: 'run',
    view: 'view',
    begin_turn: 'turn'
};

/** 一轮之间隔这么久没有请求，就算新的一轮（CLI 不一定每次都 begin_turn）。 */
const TURN_GAP_MS = 3 * 60 * 1000;
const KEEP = 200;

let seq = 0;
let turn = 0;
let lastAt = 0;
const entries: ActivityEntry[] = [];
const listeners = new Set<() => void>();
let snapshot: {entries: ActivityEntry[]; running: ActivityEntry[]} = {entries: [], running: []};

const announce = (): void => {
    snapshot = {entries: [...entries], running: entries.filter(e => e.endedAt === null)};
    for (const fn of [...listeners]) fn();
};

export const onActivity = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
};
export const activitySnapshot = (): typeof snapshot => snapshot;

/** 虚拟路径 → 给人看的说法：「敌人 的积木」「敌人 的造型 跑步」「粒子效果 火花」。认不出的就是去掉标识的路径。 */
export const friendlyPath = (path: string): string => {
    const all = path.split('/').filter(Boolean);
    const parts = all.map((part, index) => {
        const tilde = part.lastIndexOf('~');
        const dot = part.lastIndexOf('.');
        // 只有最后一段（文件名）才有扩展名；目录段里 ~ 后面的标识自己可能带点
        const ext = index === all.length - 1 && dot > tilde ? part.slice(dot) : '';
        const name = tilde > 0 ? part.slice(0, tilde) + ext : part;
        try { return decodeURIComponent(name); } catch { return name; }
    });
    const stem = (file: string): string => file.replace(/\.(pixels\.txt|svg|png|wav|mp3|json|js|glsl|txt)$/i, '');
    if (parts[0] === '粒子效果') return parts[1] && parts[1] !== '模板.json' ? `${t('粒子效果')} ${parts[1]}` : t('粒子效果'); // @i18n-ignore virtual path
    if (parts[0] === '代码') return `${t('代码文件')} ${parts.slice(1).join('/')}`; // @i18n-ignore virtual path
    // /<场景>/<角色>/…
    const [, who, ...rest] = parts;
    if (!who) return parts.join(' / ');
    const owner = who === 'stage' ? t('舞台') : who;
    const file = rest[rest.length - 1] ?? '';
    if (!rest.length) return owner;
    if (file === 'sprite.json') return t('{who} 的属性', {who: owner});
    if (file === 'variables.json') return t('{who} 的变量', {who: owner});
    if (rest[0] === '造型') return t('{who} 的造型 {name}', {who: owner, name: stem(file)}); // @i18n-ignore virtual path
    if (rest[0] === '声音') return t('{who} 的声音 {name}', {who: owner, name: stem(file)}); // @i18n-ignore virtual path
    if (rest[0] === '装配') return t('{who} 的装配', {who: owner}); // @i18n-ignore virtual path
    if (file.endsWith('.js')) return rest.length > 1 ? t('{who} 的积木页 {name}', {who: owner, name: stem(file)}) : t('{who} 的积木', {who: owner});
    return `${owner} / ${rest.join(' / ')}`;
};

const refsOf = (args: Record<string, Any>): string[] => {
    if (Array.isArray(args.changes)) return args.changes.map((c: Any) => String(c?.ref ?? c?.path ?? '')).filter(Boolean);
    const ref = args.ref ?? args.path ?? args.prefix;
    return typeof ref === 'string' && ref ? [ref] : [];
};

/** CLI 的一个请求开始了。返回记录号，结束时交回来。 */
export const activityStart = (method: string, args: Record<string, Any> = {}): number => {
    const now = Date.now();
    const kind = KIND[method] ?? 'other';
    if (kind === 'turn' || (lastAt && now - lastAt > TURN_GAP_MS) || !turn) turn++;
    lastAt = now;
    const refs = refsOf(args);
    const entry: ActivityEntry = {id: ++seq, method, kind, subject: refs.length ? friendlyPath(refs[0]) : '',
        paths: [], targets: [], startedAt: now, endedAt: null, ok: null, turn};
    if (refs.length > 1) entry.subject = `${entry.subject} +${refs.length - 1}`;
    entries.push(entry);
    if (entries.length > KEEP) entries.splice(0, entries.length - KEEP);
    announce();
    return entry.id;
};

/** 写入的回执里带了写到哪些文件：记下来，角色栏据此亮一下。 */
export const activityTouched = (id: number, paths: string[], targets: string[]): void => {
    const entry = entries.find(e => e.id === id);
    if (!entry) return;
    entry.paths = [...new Set([...entry.paths, ...paths])];
    entry.targets = [...new Set([...entry.targets, ...targets])];
    if (paths.length && !entry.subject) entry.subject = friendlyPath(paths[0]);
    announce();
};

export const activityEnd = (id: number, ok: boolean, error?: string): void => {
    const entry = entries.find(e => e.id === id);
    if (!entry) return;
    entry.endedAt = Date.now();
    entry.ok = ok;
    if (error) entry.error = error;
    lastAt = entry.endedAt;
    announce();
};

/** 只在测试和设计稿里用：清空。 */
export const resetActivity = (): void => {
    entries.length = 0;
    turn = 0;
    lastAt = 0;
    announce();
};
