import React from 'react';
import type {Peer} from '@/collab/presence';
import {t} from '@/i18n';

/**
 * 角色列表里「谁在看哪一项」的头像。
 *
 * 协作里本来就有每个人的位置（`Peer.where`：角色、积木页、造型、声音、代码文件）。这里
 * 把它倒过来：每一项上有哪几个人。头像和行尾的按钮抢同一块地方，所以平时显示头像、
 * 鼠标移上去换成按钮、移开换回头像（样式在 sprites.css 的 `.has-pres`）。折叠起来的
 * 文件夹和角色，里面有人就显示半透明的头像，表示「他在里面」；实心的才是正好在这一项上。
 *
 * 文件夹是容器（舞台或角色）里合并后的那一种，里面混放什么都行，所以它的键只有一种：
 * `d:<容器>/<路径>`。
 */

/** 一项上的人：键是行的身份（角色 id、积木页 id、造型 id……），值是 clientId 列表。 */
export type PresenceMap = Map<string, number[]>;

/**
 * 这个人此刻在看角色（或舞台）里的哪个东西：积木页和代码文件看 `where`；造型 / 声音只有画板、声音编辑器
 * 真的在看它才算 —— where.costume 是当前选中的造型，每个人都有，不代表他在看它。焦点画面的种类说明他此刻在哪个
 * 编辑器里（paint / rig = 造型，wave / arrange / roll = 声音）。
 */
const watchedAsset = (peer: Peer): {kind: 'costume' | 'sound'; id: string} | null => {
    const where = peer.where;
    const focus = where?.focus ?? '';
    const kind: 'costume' | 'sound' | null = focus.startsWith('paint:') || focus.startsWith('rig:') ? 'costume' :
        /^(wave|arrange|roll):/.test(focus) ? 'sound' : null;
    const id = kind === 'costume' ? where?.costume : kind === 'sound' ? where?.sound : null;
    return kind && id ? {kind, id} : null;
};

/** 他有没有落在一个具体的行上（积木页、代码文件、造型、声音）：有的话头像画在那一行，容器行不重复。 */
export const isOnItem = (peer: Peer): boolean =>
    Boolean(peer.where?.page || peer.where?.file || watchedAsset(peer));

/** 最多画几个头像，多了的折成「+n」。 */
const MAX_SHOWN = 3;

const initialOf = (name: string): string => Array.from(name.trim())[0] ?? '?';

/**
 * 把所有人的位置折成「每一项上有谁」。
 *
 * 键的写法：
 *  - 角色 `t:<targetId>`；
 *  - 积木页 `f:<fileId>`；代码文件 `f:<fileId>`（id 不会重）；
 *  - 造型 `c:<costumeId>`、声音 `s:<soundId>`；
 *  - 文件夹 `d:<容器>/<路径>`（里面任何东西上有人就记在它自己的那一层上，上级靠前缀问）。
 * 折叠的文件夹里有没有人，由 `presenceOn(map, 容器/路径, true)` 在渲染时按路径前缀问。
 */
export const presenceOf = (
    peers: Peer[],
    /** 一个积木页在哪个文件夹里（没有文件夹就是空串）。 */
    targetFiles: (targetId: string, fileId: string) => string,
    /** 一个代码文件在哪个角色的哪个文件夹里；根目录的文件返回 null。 */
    codeFolderOf: (fileId: string) => {owner: string; folder: string} | null = () => null,
    /** 一个造型 / 声音所在的文件夹（如 武器/近战，在根上是空串）；找不到返回 null。 */
    assetFolderOf: (targetId: string, kind: 'costume' | 'sound', id: string) => string | null = () => null,
    /** 一个角色在舞台的哪个文件夹里（根上是空串）；舞台和找不到的返回 null。 */
    spriteFolderOf: (targetId: string) => {container: string; folder: string} | null = () => null
): PresenceMap => {
    const out: PresenceMap = new Map();
    const add = (key: string, clientId: number): void => {
        const list = out.get(key);
        if (!list) {
            out.set(key, [clientId]);
        } else if (!list.includes(clientId)) {
            list.push(clientId);
        }
    };
    for (const peer of peers) {
        const where = peer.where;
        const target = where?.target ?? peer.target;
        if (!target) {
            continue;
        }
        add(`t:${target}`, peer.clientId);
        // 角色在舞台级的文件夹里时，折起来的文件夹行也要知道里面有人。
        const spriteAt = spriteFolderOf(target);
        if (spriteAt && spriteAt.folder) {
            add(`d:${spriteAt.container}/${spriteAt.folder}`, peer.clientId);
        }
        if (where?.page) {
            add(`f:${where.page}`, peer.clientId);
            // 积木页在文件夹里时，文件夹行也要知道里面有人。
            const folder = targetFiles(target, where.page);
            if (folder) {
                add(`d:${target}/${folder}`, peer.clientId);
            }
        }
        if (where?.file) {
            add(`f:${where.file}`, peer.clientId);
            // 代码文件在文件夹里时，折起来的文件夹行也要知道里面有人。
            const at = codeFolderOf(where.file);
            if (at && at.folder) {
                add(`d:${at.owner}/${at.folder}`, peer.clientId);
            }
        }
        const watched = watchedAsset(peer);
        if (watched) {
            add(`${watched.kind === 'costume' ? 'c' : 's'}:${watched.id}`, peer.clientId);
            const folder = assetFolderOf(target, watched.kind, watched.id) ?? '';
            if (folder) {
                add(`d:${target}/${folder}`, peer.clientId);
            }
        }
    }
    return out;
};

/**
 * 这一行上有哪几个人。`folder` 为真时问的是文件夹（键是 `d:路径`，按前缀匹配），
 * 否则问的是 id。路径里带着角色 id，调用方负责拼好。
 */
export const presenceOn = (map: PresenceMap, key: string, folder: boolean): number[] => {
    if (!map.size) {
        return NONE;
    }
    if (!folder) {
        return map.get(`f:${key}`) ?? NONE;
    }
    const out: number[] = [];
    for (const [k, ids] of map) {
        if (k === `d:${key}` || k.startsWith(`d:${key}/`)) {
            for (const id of ids) {
                if (!out.includes(id)) {
                    out.push(id);
                }
            }
        }
    }
    return out.length ? out : NONE;
};

const NONE: number[] = [];

const Presence: React.FC<{
    peers: Peer[];
    ids: number[];
    /** 他们在这一项里面、不在这一项上：半透明。 */
    inside?: boolean;
}> = ({peers, ids, inside}) => {
    if (!ids.length) {
        return null;
    }
    const who = ids.map(id => peers.find(p => p.clientId === id)).filter((p): p is Peer => Boolean(p));
    if (!who.length) {
        return null;
    }
    const shown = who.length > MAX_SHOWN ? who.slice(0, MAX_SHOWN - 1) : who;
    const names = who.map(p => p.name).join('、');
    return (
        <span
            className={`sx-pres${inside ? ' is-inside' : ''}`}
            title={inside ? t('{names} 位于其中', {names}) : t('{names} 正在这里', {names})}
        >
            {shown.map(p => (
                <span key={p.clientId} className="sx-av" style={{background: p.colour}}>
                    {p.avatar
                        ? <img src={p.avatar} alt="" draggable={false} />
                        : initialOf(p.name)}
                </span>
            ))}
            {who.length > MAX_SHOWN ? (
                <span className="sx-av is-more">+{who.length - (MAX_SHOWN - 1)}</span>
            ) : null}
        </span>
    );
};

export default Presence;
