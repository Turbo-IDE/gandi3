import React, {useEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {onThemeApplied} from '@/theme';
import {xtermTheme} from '@/themes/editors';
import {getTerminalEntries, pushTerminalEvent, subscribeTerminal, type TerminalEvent} from './terminalStore';
import './terminal.css';
import {t} from '@/i18n';

/**
 * 预加载 xterm 那几百 KB 的分块。
 *
 * 终端是按需加载的，慢网络下第一次打开要等它下完。App 空闲时先偷偷把它下下来
 * 缓存住，真打开时就秒开 —— 下载本身不阻塞首屏。
 */
export const preloadTerminal = (): void => {
    void import('@xterm/xterm');
    void import('@xterm/addon-fit');
};

/**
 * 终端。
 *
 * 照 2024 版 Gandi 3.0 的 `containers/terminal.jsx` 移过来的，命令、颜色和提示
 * 符都对齐 —— 扩展作者写 `console.log` 之后是在这里看到的，输出长什么样属于接
 * 口的一部分。
 *
 * 它接管 `runtime.logSystem` 的六个口子。VM 里的日志本来只往浏览器控制台去，
 * 而调一个扩展的人多半不会开 devtools；接过来之后，扩展的输出和作品在同一个窗
 * 口里，出错时还会自己弹出来。
 *
 * xterm 有几百 KB，跟 Monaco 一样按需加载。
 */

const GREEN = '\x1b[0;92m';
const RED = '\x1b[38;5;196m';
const YELLOW = '\x1b[0;93m';
const BLUE = '\x1b[38;5;21m';
const MAGENTA = '\x1b[38;5;213m';
const CYAN = '\x1b[38;5;51m';
const WHITE = '\x1b[0;97m';
/** 变量和列表在 `??` 里的标记色。 */
const LIST = '\x1b[38;5;208m';
const VAR = '\x1b[38;5;226m';

/** 4 = 全关，1 = info 及以上，2 = warn 及以上，3 = 只看 error。 */
const DEFAULT_LEVEL = 1;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * xterm 配色。
 *
 * 终端一直是深色的，不跟界面明暗走 —— 终端本来就是深底浅字，浅色模式下白底配
 * 那套给深色调的绿字会低对比又猎奇。背景透明，交给外面那层半透明深色容器。
 */
/* 配色从主题令牌来（themes/editors），主题一变就再取一次。 */
const termTheme = (): Any => xtermTheme();

const TerminalPanel: React.FC = () => {
    const host = useRef<HTMLDivElement>(null);
    const term = useRef<Any>(null);
    const fit = useRef<Any>(null);
    const level = useRef(DEFAULT_LEVEL);
    /** 当前这一行输入。 */
    const line = useRef('');
    // xterm 有几百 KB，按需加载；慢网络下载得等，先给个「加载中」别留白。
    const [ready, setReady] = useState(false);

    useEffect(() => {
        let dead = false;
        let detach: (() => void) | null = null;
        let stopTheme: (() => void) | null = null;

        (async () => {
            const [{Terminal}, {FitAddon}, {Unicode11Addon}] = await Promise.all([
                import('@xterm/xterm'),
                import('@xterm/addon-fit'),
                import('@xterm/addon-unicode11'),
                import('@xterm/xterm/css/xterm.css')
            ]);
            if (dead || !host.current) {
                return;
            }
            const terminal = new Terminal({
                cursorBlink: true,
                convertEol: true,
                fontSize: 13,
                lineHeight: 1.25,
                letterSpacing: 0.3,
                fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace',
                // 背景透明，让外面那层半透明毛玻璃透出来。
                allowTransparency: true,
                // unicode 字宽插件走的是 xterm 的提案接口，不开会直接抛错。
                allowProposedApi: true,
                theme: termTheme()
            });
            // 默认按 Unicode 6 算字宽，emoji 只占 1 格却画成 2 格，会压住后面的字。
            terminal.loadAddon(new Unicode11Addon());
            terminal.unicode.activeVersion = '11';
            const addon = new FitAddon();
            terminal.loadAddon(addon);
            terminal.open(host.current);
            addon.fit();
            term.current = terminal;
            // 主题一变就换配色，不重建终端（里面的历史输出还在）。
            stopTheme = onThemeApplied(() => {
                terminal.options.theme = termTheme();
            });
            fit.current = addon;
            setReady(true);

            const write = (text: string): void => terminal.write(text);
            const prompt = (): void => write('> ');

            /*
             * 一条日志要先把当前这一行提示符擦掉再写。
             *
             * 不擦的话，正在输入的 `> ab` 会和日志混在同一行上 —— `\x1b[1K` 清
             * 掉行首到光标，`\x1b[3D` 把光标退回行首。这两个序列和上游用的是同
             * 一对。
             */
            const say = (colour: string, parts: unknown[], withPrompt: boolean): void => {
                if (withPrompt) {
                    write(`\x1b[1K\x1b[3D${colour}• ${parts.join(' ')} ${GREEN}\r\n`);
                    prompt();
                } else {
                    write(`${colour}• ${parts.join(' ')} ${GREEN}\r\n`);
                }
            };

            const colorMap: Record<string, string> = {
                green: GREEN, yellow: YELLOW, red: RED, blue: BLUE,
                magenta: MAGENTA, cyan: CYAN, white: WHITE
            };

            const applyEvent = (ev: TerminalEvent, live: boolean): void => {
                if (ev.type === 'clear') {
                    terminal.clear();
                    return;
                }
                if (ev.type === 'color') {
                    write(colorMap[ev.key] ?? ev.key);
                    return;
                }
                if (ev.type === 'log' && level.current <= 1) {
                    say('', ev.parts, live);
                } else if (ev.type === 'info' && level.current <= 1) {
                    say(GREEN, ev.parts, live);
                } else if (ev.type === 'warn' && level.current <= 2) {
                    say(YELLOW, ev.parts, live);
                } else if (ev.type === 'error' && level.current <= 3) {
                    say(RED, ev.parts, live);
                }
            };

            detach = subscribeTerminal(ev => applyEvent(ev, true));

            /* 命令 -------------------------------------------------------- */

            const variables = (): Any =>
                (engine.vm.runtime as Any)._stageTarget?.variables ?? {};

            const printVariable = (v: Any): void => {
                const tag = v.type === 'list' ? `${LIST}L${GREEN}` : `${VAR}V${GREEN}`;
                terminal.writeln(`[${tag}] ${v.name}\t= ${CYAN}${v.value}${GREEN}`);
            };

            const run = (cmd: string): void => {
                if (cmd === '') {
                    return;
                }
                if (cmd === 'help' || cmd === 'h') {
                    terminal.writeln(t('•  用法: <命令>'));
                    terminal.writeln('•  ');
                    terminal.writeln(t('•  help	显示此帮助（可简写为 h）'));
                    terminal.writeln(t('•  clear	清屏（可简写为 c）'));
                    terminal.writeln(t('•  ? <名字>	模糊查找变量或列表'));
                    terminal.writeln(t('•  ??	列出全部变量和列表'));
                    terminal.writeln(t('•  e <命令>	向作品发送命令事件'));
                    terminal.writeln(t('•  trace none|info|warning|error	设置显示级别'));
                    return;
                }
                if (cmd === 'clear' || cmd === 'c') {
                    pushTerminalEvent({type: 'clear'});
                    return;
                }
                const trace = /^(?:trace|t) (none|n|info|i|warning|w|error|e)$/.exec(cmd);
                if (trace) {
                    const want = trace[1][0];
                    level.current = want === 'n' ? 4 : want === 'i' ? 1 : want === 'w' ? 2 : 3;
                    const name = {4: t('关闭'), 1: 'info', 2: 'warning', 3: 'error'}[level.current];
                    terminal.writeln(t('•  显示级别	: {name}', {name}));
                    return;
                }
                if (cmd.startsWith('??')) {
                    const all = variables();
                    const keys = Object.keys(all);
                    if (keys.length === 0) {
                        terminal.writeln(t('•  此作品尚无全局变量'));
                        return;
                    }
                    keys.forEach(id => printVariable(all[id]));
                    return;
                }
                if (cmd.startsWith('?')) {
                    const match = /^\? (.+)$/.exec(cmd);
                    if (!match) {
                        terminal.writeln(t('•  用法: ? <名字>	例如变量名为 a 时，输入 "? a"'));
                        return;
                    }
                    const all = variables();
                    const hit = Object.keys(all).filter(id => all[id].name.includes(match[1]));
                    if (hit.length === 0) {
                        terminal.writeln(t('•  不存在名为 {p} 的变量', {p: match[1]}));
                        terminal.writeln(t('•  输入 ?? 列出全部'));
                        return;
                    }
                    hit.forEach(id => printVariable(all[id]));
                    return;
                }
                if (cmd.startsWith('e ')) {
                    // 作品里可以用一个帽子积木接住它，扩展调试常用。
                    (engine.vm.runtime as Any).startHatsWithParams?.(
                        'GandiTerminal_dispatchEventFromTerminal',
                        {parameters: {command: cmd.slice(2)}}
                    );
                    return;
                }
                terminal.writeln(t('•  未知命令: {cmd}', {cmd}));
                terminal.writeln(t('•  输入 \'help\' 查看可用命令'));
            };

            terminal.onData((data: string) => {
                const code = data.charCodeAt(0);
                if (data === '\r') {
                    write('\r\n');
                    run(line.current.trim());
                    line.current = '';
                    prompt();
                    return;
                }
                if (code === 127) {
                    // 退格：只有还有字可退的时候才动光标，否则会把提示符啃掉。
                    if (line.current.length > 0) {
                        line.current = line.current.slice(0, -1);
                        write('\b \b');
                    }
                    return;
                }
                if (code < 32) {
                    return;
                }
                line.current += data;
                write(data);
            });

            terminal.writeln(t('{GREEN}Gandi 终端{WHITE}', {GREEN, WHITE}));
            terminal.writeln(t('{GREEN}作品和扩展的输出将显示在此处。输入 help 查看命令。{WHITE}', {GREEN, WHITE}));
            terminal.writeln('');
            // 回放打开前的历史日志（#674）
            for (const entry of getTerminalEntries()) {
                applyEvent(entry, false);
            }
            prompt();
        })();

        return () => {
            dead = true;
            detach?.();
            stopTheme?.();
            term.current?.dispose?.();
            term.current = null;
        };
        // 主题单独处理，别为了换个配色把整个终端连同历史一起拆了重建。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 面板大小变了要重排字符网格，不然右边会有一条永远用不上的空白。
    useEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        const observer = new ResizeObserver(() => fit.current?.fit?.());
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    return (
        <div className="term-win">
            <div className="term" ref={host} />
            {!ready ? (
                <div className="term-loading">
                    <span className="term-spinner" />
                    {t('正在加载终端…')}
                </div>
            ) : null}
        </div>
    );
};

export default TerminalPanel;
