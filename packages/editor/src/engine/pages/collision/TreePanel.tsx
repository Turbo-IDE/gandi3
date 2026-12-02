import React from 'react';
import CostumeTree from '../../CostumeTree';
import * as objects from '../../objects';
import {t} from '@/i18n';

/**
 * 碰撞页的左栏：就是造型那一页的文件管理器，外加每一行「这一层有几件碰撞箱」。
 *
 * 和造型页共用同一个 `CostumeTree`，不另写一棵 —— 作者在造型页已经建好的文件夹，
 * 在这儿必须是同一棵树、同一套右键菜单（新建 / 改名 / 移到 / 复制 / 删除）。以前这里
 * 自己画了一棵「只有默认一组」的假树，和造型页对不上，那是用户点名的问题。
 *
 * 文件夹就是分组：点一行选中这一组，之后画的碰撞箱属于整组；点一张造型选中那一张，
 * 画的属于那一张。两层**相加**生效。
 */

export interface Scope {
    kind: 'group' | 'costume';
    /** group：文件夹路径（根是空串）；costume：造型全名。 */
    id: string;
}

interface Props {
    targetId: string;
    costumes: ReadonlyArray<{index: number; name: string; folder?: string; url: string | null}>;
    /** 当前看的那张造型（全名）。 */
    costume: string;
    scope: Scope;
    onPick: (scope: Scope) => void;
    /** 一层有几件碰撞箱：'folder' 问的是这一组的，'costume' 问的是这一张自己加的。 */
    count: (ref: {kind: 'folder' | 'costume'; name: string}) => number;
}

const Left: React.FC<Props> = ({targetId, costumes, costume, scope, onPick, count}) => {
    const marks = objects.marksOf(targetId);
    const selected = costumes.findIndex(c => c.name === costume);

    const badge = (ref: {kind: 'folder' | 'costume'; name: string}): React.ReactNode => {
        const n = count(ref);
        if (!n) {
            return null;
        }
        return <span className="cbox-tree-badge" title={t('{n} 件碰撞箱', {n})}>{n}</span>;
    };

    return (
        <>
            <CostumeTree
                targetId={targetId}
                costumes={costumes as never}
                selected={selected}
                onSelect={index => {
                    const c = costumes[index] ?? costumes.find(x => x.index === index);
                    if (c) {
                        onPick({kind: 'costume', id: c.name});
                    }
                }}
                marks={marks}
                onMark={(folder, on) => objects.markFolder(targetId, folder, on)}
                badge={badge}
                selectedFolder={scope.kind === 'group' ? scope.id : null}
                onSelectFolder={folder => onPick({kind: 'group', id: folder})}
                rootLabel={t('根目录')}
                /* 碰撞箱挂在文件夹上、各级相加，不需要先「设为物体」——那颗按钮只跟刚体这类
                   一份的设置有关，在这一页是噪音 */
                showMark={false}
            />
        </>
    );
};

export default Left;
