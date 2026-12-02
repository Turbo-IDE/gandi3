import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import BlockWell from './BlockWell';
import {captureGroups, listXmlSlots, type BlockWellValue} from './wellValue';
import './wellDemo.css';
import {t} from '@/i18n';

/**
 * 「积木坑」的自测页 —— 只给开发看，正式界面里不存在。
 *
 * 怎么打开：编辑器地址后面加 `?wellDemo=1`（`http://localhost:5199/?wellDemo=1`）。装在
 * `main.tsx` 里，一个条件动态 import，正式构建会整段摇掉。
 *
 * 页面是浮在编辑器右上角的一张板子（不是整屏覆盖）：四条填入路径里有两条要用底下真的
 * 编辑器 —— 吸管要点工作区里的积木，拖要从积木栏拖过来 —— 所以底下那一层必须够得着。
 *
 * 两个坑：左边是「找什么」（三档轮换），右边是「换成什么」（引用左边记住的编号）。下面
 * 实时印出各自的 `BlockWellValue`，那就是给下游（match.ts / apply.ts）的契约本身。
 */

const Dump: React.FC<{value: BlockWellValue | null}> = ({value}) => {
    if (!value) {
        return <pre className="wd-dump">{'null'}</pre>;
    }
    const slots = listXmlSlots(value.xml);
    return (
        <pre className="wd-dump">
            {`xml:\n${value.xml}\n\nslots(表里有的):\n${JSON.stringify(value.slots, null, 2)}` +
                '\n\n这段 XML 里一共有的槽(字段槽带 #，输入槽是整格):\n' +
                slots.map(s => `[${s.kind}] ${s.key} = ${s.text}`).join('\n')}
        </pre>
    );
};

const WellDemo: React.FC = () => {
    const [find, setFind] = useState<BlockWellValue | null>(null);
    const [repl, setRepl] = useState<BlockWellValue | null>(null);
    const [open, setOpen] = useState(true);

    if (!open) {
        return (
            <button type="button" className="wd-tab" onClick={() => setOpen(true)}>{t('积木坑')}</button>
        );
    }
    return (
        <div className="wd">
            <div className="wd-head">
                <b>{t('积木坑 · 自测')}</b>
                <button type="button" onClick={() => setOpen(false)}>{t('收起')}</button>
            </div>
            <div className="wd-body">
                <BlockWell
                    label={t('找什么（点击槽可切换：指定值 → 任意 → 任意①）')}
                    side="find"
                    value={find}
                    onChange={setFind}
                />
                <Dump value={find} />
                <BlockWell
                    label={t('换成什么（点击槽可切换：固定值 → 引用①② → 留空）')}
                    side="replace"
                    refGroups={captureGroups(find)}
                    value={repl}
                    onChange={setRepl}
                />
                <Dump value={repl} />
            </div>
        </div>
    );
};

let mounted = false;

/** 把自测板挂到 body 上。重复调用无害。 */
export const mountWellDemo = (): void => {
    if (mounted) {
        return;
    }
    mounted = true;
    const host = document.createElement('div');
    host.className = 'wd-host';
    document.body.appendChild(host);
    createRoot(host).render(<WellDemo />);
};

export default WellDemo;
