import React, {useEffect, useRef, useState} from 'react';
import {
    FIXED_KEYS, MOUSE_ACTIONS, allCommands, asMeta, comboFor, comboOf, isFactoryCombo, isMac, type Command,
    mouseComboOf, readable, readableMouse, resetAllCombos, resetCombo, setCombo, useKeymap
} from './keymap';
import {t} from '@/i18n';

/**
 * 设置里的「快捷键」那一页。
 *
 * 每一行一个命令，右边是当前键位。点一下开始录：接下来按的那组键就是新键位。
 * 录制时按 Esc 放弃，按 Backspace 清空（清空 = 这个命令没有快捷键）。
 *
 * 录键必须自己接管键盘：这时候按下的 Ctrl+→ 是「要设成什么」，不是「切布局」。
 * 所以录制期间在捕获阶段拦掉所有 keydown，全局那套（installKeymap）就轮不到。
 */

/** 这台机器是 Mac 吗。只影响这一页怎么画，见下面 shown。 */
const MAC = isMac();

/**
 * 这一行该画成什么。
 *
 * Mac 上 Ctrl 那个位置的键是 Cmd，出厂键位却一律写着 `ctrl+` —— 照直画出来，页面
 * 上写的「Ctrl + F」在那台机器上根本不是人会去按的键。派发时 Cmd 当 Ctrl 用（见
 * ui/keymap 的 asCtrl），所以画成 Cmd 不是撒谎，是把实话说清楚。
 *
 * **只换出厂的那些。** 用户自己录成 `ctrl+` 的，说明他要的就是 Ctrl（Mac 上录键按
 * 的是哪颗，存的就是哪颗），照他录的画。
 * @param id 命令 id
 * @param combo 它现在绑的组合
 * @return 要画的组合
 */
const shown = (id: string, combo: string): string =>
    (MAC && isFactoryCombo(id) ? (asMeta(combo) || combo) : combo);

const Row: React.FC<{
    id: string;
    label: string;
    combo: string;
    /** 组合键「按住」的那一个（F3 + B 的 F3）；按钮上写在前面，录的只是后按的那个 */
    hold?: string;
    recording: boolean;
    onRecord: () => void;
}> = ({id, label, combo, hold, recording, onRecord}) => (
    <div className="settings-row">
        <div className="settings-row-label">
            {label}
            <div className="settings-row-hint">
                {recording ? (hold ? t('请按下与 {key} 组合的键；Esc 取消，退格键清空', {key: readable(hold)}) :
                    t('请按下组合键；Esc 取消，退格键清空')) : ' '}
            </div>
        </div>
        <div className="keymap-actions">
            <button
                type="button"
                className={`keymap-combo${recording ? ' is-recording' : ''}`}
                onClick={onRecord}
                title={t('点击后按下新的组合键')}
            >{recording ? t('按键…') : hold && combo ? `${readable(hold)} + ${readable(combo)}` : readable(shown(id, combo))}</button>
            <button
                type="button"
                className="settings-button is-quiet"
                onClick={() => resetCombo(id)}
                title={t('恢复默认快捷键')}
            >{t('默认')}</button>
        </div>
    </div>
);

/**
 * 一条鼠标手势。
 *
 * 录法和键盘那套一样：点一下开始录，接下来按的那个鼠标键就是新的。差别在于按的是
 * 鼠标 —— 所以录的时候整页都不接受点击（捕获阶段拦掉），不然「点一下开始录」的下
 * 一下就会落到别的按钮上。
 */
const MouseRow: React.FC<{
    id: string;
    label: string;
    hint?: string;
    combo: string;
    double: boolean;
    recording: boolean;
    onRecord: () => void;
}> = ({id, label, hint, combo, double, recording, onRecord}) => (
    <div className="settings-row">
        <div className="settings-row-label">
            {label}
            <div className="settings-row-hint">
                {recording ? t('请按下要使用的鼠标键；Esc 取消，退格键关闭') : (hint ?? ' ')}
            </div>
        </div>
        <div className="keymap-actions">
            <button
                type="button"
                className={`keymap-combo${recording ? ' is-recording' : ''}`}
                onClick={onRecord}
                title={t('点击后按下要使用的鼠标键')}
            >{recording ? t('按键…') : readableMouse(combo, double)}</button>
            <button
                type="button"
                className="settings-button is-quiet"
                onClick={() => resetCombo(id)}
                title={t('恢复默认快捷键')}
            >{t('默认')}</button>
        </div>
    </div>
);

/**
 * 一条改不了的键位。
 *
 * 长得跟能改的那种几乎一样，只是键位那块不是按钮 —— 没有可点的东西，就不该画成
 * 可以点的样子。
 */
const FixedRow: React.FC<{keys: string; label: string}> = ({keys, label}) => (
    <div className="settings-row">
        <div className="settings-row-label">{label}</div>
        <div className="keymap-actions">
            <span className="keymap-combo is-fixed">{keys}</span>
        </div>
    </div>
);

const KeymapSettings: React.FC = () => {
    const map = useKeymap();
    const [recording, setRecording] = useState<string | null>(null);
    /*
     * 正在录哪一个，给监听器读。
     *
     * 监听只装一次（不能每次改都拆了重装，否则按下的那一刻可能正好没人听），
     * 所以它得从 ref 里拿最新的值，而不是闭包里那个。
     */
    const target = useRef<string | null>(null);
    target.current = recording;

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            const id = target.current;
            if (!id) {
                return;
            }
            // 录制期间这一下归我们，别让它顺带触发了别的命令。
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') {
                setRecording(null);
                return;
            }
            if (e.key === 'Backspace') {
                setCombo(id, '');
                setRecording(null);
                return;
            }
            const combo = comboOf(e);
            // 只按住修饰键时 comboOf 给空串 —— 那是还没按完，继续等。
            if (!combo) {
                return;
            }
            setCombo(id, combo);
            setRecording(null);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, []);

    /*
     * 录鼠标。
     *
     * 和录键盘共用 `recording`，靠 id 前缀分辨。按下就算数（不是 click）：中键和右键
     * 的 click 要么不发要么带出菜单，按下这一刻拦住最干净。
     */
    useEffect(() => {
        const onDown = (e: MouseEvent): void => {
            const id = target.current;
            if (!id || !id.startsWith('mouse.')) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            const combo = mouseComboOf(e);
            if (!combo) {
                return;
            }
            setCombo(id, combo);
            setRecording(null);
        };
        // 录的时候右键不弹系统菜单，不然录「右键」永远录不成。
        const noMenu = (e: Event): void => {
            if (target.current?.startsWith('mouse.')) {
                e.preventDefault();
            }
        };
        window.addEventListener('mousedown', onDown, true);
        window.addEventListener('contextmenu', noMenu, true);
        return () => {
            window.removeEventListener('mousedown', onDown, true);
            window.removeEventListener('contextmenu', noMenu, true);
        };
    }, []);

    /*
     * 按分组排，同组的挨在一起。
     *
     * 用 allCommands 而不是 COMMANDS：装配工具是扩展装上才有的，由 engine/keys 补进
     * 来；表变了会 announce，useKeymap 跟着重画，这里每次重画都重新拼。
     */
    const groups: Array<{title: string; items: Command[]}> = [];
    for (const c of allCommands()) {
        const found = groups.find(g => g.title === c.group);
        if (found) {
            found.items.push(c);
        } else {
            groups.push({title: c.group, items: [c]});
        }
    }

    /*
     * 改不了的那些按同样的分组排在下面。
     *
     * 放在「恢复出厂键位」之后而不是之前：上半页是你能动的，下半页是给你查的，
     * 中间那条恢复按钮正好是分界。
     */
    const fixedGroups: Array<{title: string; items: typeof FIXED_KEYS}> = [];
    for (const k of FIXED_KEYS) {
        const found = fixedGroups.find(g => g.title === k.group);
        if (found) {
            found.items.push(k);
        } else {
            fixedGroups.push({title: k.group, items: [k]});
        }
    }

    return (
        <>
            {groups.map(g => (
                <React.Fragment key={g.title}>
                    {/* 分组名和条目名都在 keymap.ts 的常量表里（tm 标记过），在这里翻。 */}
                    <div className="settings-group">{t(g.title)}</div>
                    {g.items.map(c => (
                        <Row
                            key={c.id}
                            id={c.id}
                            label={t(c.label)}
                            combo={map[c.id] ?? comboFor(c.id)}
                            hold={c.chord ? (map[c.chord] ?? comboFor(c.chord)) : undefined}
                            recording={recording === c.id}
                            onRecord={() => setRecording(c.id)}
                        />
                    ))}
                </React.Fragment>
            ))}
            <div className="settings-group">{t('鼠标')}</div>
            {MOUSE_ACTIONS.map(m => (
                <MouseRow
                    key={m.id}
                    id={m.id}
                    label={t(m.label)}
                    hint={m.hint ? t(m.hint) : m.hint}
                    double={!!m.double}
                    combo={map[m.id] ?? comboFor(m.id)}
                    recording={recording === m.id}
                    onRecord={() => setRecording(m.id)}
                />
            ))}
            <div className="settings-group">{t('全部')}</div>
            <div className="settings-row">
                <div className="settings-row-label">
                    {t('恢复默认快捷键')}
                    <div className="settings-row-hint">{t('将以上所有快捷键恢复为默认')}</div>
                </div>
                <button
                    type="button"
                    className="settings-button is-quiet"
                    onClick={() => resetAllCombos()}
                >{t('恢复')}</button>
            </div>
            {fixedGroups.map(g => (
                <React.Fragment key={g.title}>
                    <div className="settings-group">{t(g.title)}</div>
                    {g.items.map(k => (
                        <FixedRow
                            key={g.title + k.keys + k.label}
                            // 框选和拖单块在 Mac 上按的是 Cmd，不是 Ctrl。见 FIXED_KEYS.macKeys。
                            keys={(MAC && k.macKeys) || k.keys}
                            label={t(k.label)}
                        />
                    ))}
                </React.Fragment>
            ))}
        </>
    );
};

export default KeymapSettings;
