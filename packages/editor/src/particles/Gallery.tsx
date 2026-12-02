import React, {useEffect, useRef} from 'react';
import {LuPlus} from 'react-icons/lu';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {PickCard, PickCards} from '@/ui/PickCards';
import type {Api} from './api';
import type {Any, Effect} from './model';
import {takeStartTab} from './store';
import {EffectThumb, Live} from './thumbs';
import {t} from '@/i18n';

/**
 * 第一屏：还没打开哪个效果时。三排同一种卡片 —— 我的效果（点开接着改）、新建（空白排第一，后面是模板）、
 * 拆开看看（每个演示一种玩法：子粒子、代码、着色器）。图是引擎现画的，鼠标停上去真的放起来。
 *
 * 模板和示例点一下就是新建一份：出来的是作品里的普通效果，随便改。
 */
export const Gallery: React.FC<{
    api: Api;
    controller: Any;
    onOpen: (id: string) => void;
    /** from 为空 = 空白。 */
    onCreate: (from: string) => void;
    menu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
    onDuplicate: (id: string) => void;
    onDelete: (effect: Effect) => void;
}> = ({api, controller, onOpen, onCreate, menu, onDuplicate, onDelete}) => {
    const mine = api.mine();
    const templates = api.builtin();
    const examples = api.examples();
    const shelf = useRef<HTMLElement>(null);
    // 第一次装上扩展那张小卡的「拆开看看」：落在示例那一排
    useEffect(() => {
        if (takeStartTab() === 'examples') {
            shelf.current?.scrollIntoView({block: 'start'});
        }
    }, []);
    const card = (a: Effect, onClick: () => void, own: boolean): React.ReactElement => (
        <PickCard key={a.id} name={a.name} title={a.description || undefined} tag={a.example ? a.tags : undefined} data={{effect: a.id}} onClick={onClick}
            live={() => <Live controller={controller} effect={a} />}
            onContextMenu={own ? ev => {
                ev.preventDefault();
                menu({x: ev.clientX, y: ev.clientY}, [
                    {label: t('打开'), onClick: () => onOpen(a.id)},
                    {label: t('复制'), onClick: () => onDuplicate(a.id)},
                    {label: t('删除'), dangerous: true, border: true, onClick: () => onDelete(a)}
                ]);
            } : undefined}>
            <EffectThumb api={api} effect={a} size={208} />
        </PickCard>
    );
    return (
        <div className="ped-gallery" data-gallery="">
            {mine.length ? (
                <section data-shelf="mine">
                    <h3>{t('我的效果')}</h3>
                    <PickCards fill size={104}>{mine.map(a => card(a, () => onOpen(a.id), true))}</PickCards>
                </section>
            ) : null}
            <section data-shelf="new">
                <h3>{t('新建')}</h3>
                <PickCards fill size={104}>
                    <PickCard name={t('空白')} blank data={{effect: ''}} onClick={() => onCreate('')}><LuPlus size={26} /></PickCard>
                    {templates.map(a => card(a, () => onCreate(a.id), false))}
                </PickCards>
            </section>
            {examples.length ? (
                <section data-shelf="examples" ref={shelf}>
                    <h3>{t('示例')}</h3>
                    <PickCards fill size={104}>{examples.map(a => card(a, () => onCreate(a.id), false))}</PickCards>
                </section>
            ) : null}
        </div>
    );
};
