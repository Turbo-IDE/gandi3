import React, {useMemo, useState} from 'react';
import {engine} from '@/vm/engine';
import {foldRows} from '@/vm/folders';
import {baseName, parentOf} from '@/vm/tree';
import {t} from '@/i18n';
import './interpolation-config.css';

/**
 * 补帧的按角色配置。
 *
 * 「这一整个文件夹的 UI 角色都别补」本该是一次配置，不该是每个角色挂一段
 * 「当绿旗被点击」。这块面板就是那次配置。
 *
 * 作用域是就近覆盖：角色自己设了就用它的，没设就往上找它所在的文件夹，都没有就是自动。
 * 角色的「文件夹」是它自己的 folder 字段（路径用 / 分隔，见 vm/tree.ts），所以文件夹按路径存、
 * 角色按自己身上的字段存 —— 改个名不该让配置断掉。
 */

type Mode = 'auto' | 'on' | 'off';

const MODES: Mode[] = ['auto', 'on', 'off'];

const label = (mode: Mode): string => (
    mode === 'auto' ? t('自动') : mode === 'on' ? t('开') : t('关')
);

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const runtime = (): Any => engine.vm?.runtime;

/** 只看角色，不看舞台和克隆体。 */
const sprites = (): Any[] => (runtime()?.targets ?? [])
    .filter((target: Any) => !target.isStage && target.isOriginal);

/** 这个文件夹此刻配的是什么；没配过是 null。 */
const folderMode = (folder: string): Mode | null => {
    const folders = runtime()?.interpolationFolders ?? {};
    const value = folders[folder];
    return MODES.indexOf(value) >= 0 ? value : null;
};

/** 角色最终落在哪一档，以及这一档是从哪来的。 */
const resolve = (target: Any): {mode: Mode; from: string | null} => {
    const own = target.interpolationSetting;
    if (MODES.indexOf(own) >= 0) {
        return {mode: own, from: null};
    }
    // 多层文件夹取最近的一层
    for (let path: string = target.sprite?.folder ?? ''; path; path = parentOf(path)) {
        const mode = folderMode(path);
        if (mode) {
            return {mode, from: path};
        }
    }
    return {mode: 'auto', from: null};
};

/** 改完立刻生效，并写进作品文件。 */
const commit = (): void => {
    const rt = runtime();
    rt?.applyInterpolationConfig?.();
    rt?.storeProjectOptions?.();
    engine.vm?.emitTargetsUpdate?.(false);
};

const setFolder = (folder: string, mode: Mode | null): void => {
    const rt = runtime();
    if (!rt) {
        return;
    }
    const folders = Object.assign({}, rt.interpolationFolders);
    if (mode === null) {
        delete folders[folder];
    } else {
        folders[folder] = mode;
    }
    rt.interpolationFolders = folders;
    commit();
};

const setTarget = (target: Any, mode: Mode | null): void => {
    target.interpolationSetting = mode;
    commit();
};

const Segmented: React.FC<{
    value: Mode;
    inherited: boolean;
    onPick: (mode: Mode) => void;
    onClear?: () => void;
}> = ({value, inherited, onPick, onClear}) => (
    <span className={`ic-seg${inherited ? ' is-inherited' : ''}`}>
        {MODES.map(mode => (
            <button
                key={mode}
                type="button"
                className={mode === value ? 'is-on' : ''}
                aria-pressed={mode === value}
                onClick={() => {
                    // 再点一下当前这一档，就交回给上级
                    if (mode === value && !inherited && onClear) {
                        onClear();
                    } else {
                        onPick(mode);
                    }
                }}
            >{label(mode)}</button>
        ))}
    </span>
);

const InterpolationConfig: React.FC = () => {
    const [, bump] = useState(0);
    const rows = useMemo(() => {
        const list = sprites();
        // 全部文件夹都展开：这是一张配置表，不是资源树，折起来只会让人找不到
        const open = new Set<string>();
        for (const target of list) {
            const folder: string = target.sprite?.folder ?? '';
            if (folder) {
                open.add(folder);
            }
        }
        return foldRows(list.map((target: Any) => ({
            folder: (target.sprite?.folder ?? '') as string,
            target
        })), open);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bump]);

    const redraw = (): void => bump(n => n + 1);

    if (rows.length === 0) {
        return <div className="ic-empty">{t('作品里还没有角色')}</div>;
    }

    return (
        <div className="ic">
            {rows.map((row, index) => {
                if (row.kind === 'folder') {
                    const folder = row.folder ?? '';
                    const mode = folderMode(folder);
                    return (
                        <div className="ic-row is-folder" key={`f:${folder}:${index}`}>
                            <span className="ic-name">{baseName(folder)}</span>
                            <span className="ic-count">{t('{n} 个角色', {n: row.count ?? 0})}</span>
                            <Segmented
                                value={mode ?? 'auto'}
                                inherited={mode === null}
                                onPick={next => {
                                    setFolder(folder, next);
                                    redraw();
                                }}
                                onClear={() => {
                                    setFolder(folder, null);
                                    redraw();
                                }}
                            />
                        </div>
                    );
                }
                const target = (row.target as Any).target;
                const {mode, from} = resolve(target);
                const own = MODES.indexOf(target.interpolationSetting) >= 0;
                return (
                    <div className={`ic-row${row.folder ? ' is-nested' : ''}`} key={target.id}>
                        <span className="ic-name">
                            {target.sprite?.name ?? ''}
                        </span>
                        {!own && from ? (
                            <span className="ic-from">{t('来自 {name}', {name: baseName(from)})}</span>
                        ) : null}
                        <Segmented
                            value={mode}
                            inherited={!own}
                            onPick={next => {
                                setTarget(target, next);
                                redraw();
                            }}
                            onClear={() => {
                                setTarget(target, null);
                                redraw();
                            }}
                        />
                    </div>
                );
            })}
            {rows.some(row => row.kind === 'folder') ? (
                <p className="ic-hint">{t('由文件夹设定，其中的角色沿用该设置。再次点击角色已选中的档位，可恢复为沿用文件夹设置')}</p>
            ) : null}
        </div>
    );
};

export default InterpolationConfig;
