import React, {Fragment, useState} from 'react';
import {engine} from '@/vm/engine';
import {t, tm} from '@/i18n';

declare const __BUILD_DATE__: string;

/**
 * 设置里的「关于」页。
 *
 * 顶上是一块深色横幅：logo 是按深色底和辉光设计的，放在自己的底上，深浅主题、
 * 自定义主题下都是同一个样子，所以横幅里的颜色全部定死、不读主题变量。
 * 下面的链接和运行环境照常跟主题走。
 */

const LINKS = [
    {name: tm('使用文档'), href: 'https://gandi.kuke.ink/docs/'},
    {name: tm('更新日志'), href: 'https://gandi.kuke.ink/docs/changelog.html'},
    {name: tm('反馈中心'), href: 'https://gandi.kuke.ink/feedback/'},
    {name: tm('官网'), href: 'https://gandi.kuke.ink/'},
    {name: 'Turbo-IDE CLI', href: 'https://cli.kuke.ink/'}
];

// 主页和扩展库里两人的署名用的是同一份（extensions/catalogue.ts）
const MAKERS = [
    {name: 'kukemc', href: 'https://github.com/kukemc'},
    {name: 'witcat', href: 'https://github.com/little-starts'}
];

/** Turbo-IDE G3 Advanced Studio 引擎里我们自己做的那几套系统。 */
const SYSTEMS = [tm('物理引擎'), tm('粒子引擎'), tm('光照引擎'), tm('瓦片地图'), tm('场景')];

/** WebGL 版本 + 显卡名。读不到显卡名（扩展被禁、上下文丢了）就只剩版本。 */
const renderInfo = (): string => {
    const gl = engine.vm.runtime.renderer?.gl as WebGLRenderingContext | undefined;
    if (!gl) {
        return '';
    }
    const api = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ?
        'WebGL 2' : 'WebGL 1';
    let gpu = '';
    try {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '');
    } catch {
        // 读不到就不写
    }
    // ANGLE 报的是「ANGLE (厂商, 型号 接口…, 驱动)」，只要型号那一截
    const model = /ANGLE \([^,]+, ([^,(]+)/.exec(gpu)?.[1].trim() ?? gpu;
    return model ? `${api} · ${model}` : api;
};

interface UAData {
    brands?: {brand: string; version: string}[];
    platform?: string;
}

const browserInfo = (): string => {
    const data = (navigator as Navigator & {userAgentData?: UAData}).userAgentData;
    const brand = data?.brands?.find(b => !/not/i.test(b.brand) && b.brand !== 'Chromium') ??
        data?.brands?.find(b => b.brand === 'Chromium');
    if (brand) {
        const name = brand.brand.replace('Google ', '').replace('Microsoft ', '');
        return [`${name} ${brand.version}`, data?.platform].filter(Boolean).join(' · ');
    }
    // Firefox, Safari 没有 userAgentData
    const found = /(Firefox|Version)\/(\d+)/.exec(navigator.userAgent);
    if (!found) {
        return navigator.userAgent;
    }
    return `${found[1] === 'Version' ? 'Safari' : found[1]} ${found[2]}`;
};

const Row: React.FC<{label: string; hint?: string; value: React.ReactNode}> = ({label, hint, value}) => (
    <div className="settings-row">
        <div className="settings-label">
            {label}
            {hint ? <span className="settings-hint">{hint}</span> : null}
        </div>
        <div className="settings-control">
            <span className="settings-text">{value}</span>
        </div>
    </div>
);

const AboutPane: React.FC = () => {
    const [copied, setCopied] = useState(false);
    const stage = `${engine.stageWidth} × ${engine.stageHeight}`;
    const extensions = engine.vm.extensionManager?._loadedExtensions?.size ?? 0;
    const render = renderInfo();
    const browser = browserInfo();

    const copy = (): void => {
        const lines = [
            `Turbo-IDE G3 Advanced Studio${__BUILD_DATE__ ? ` (${__BUILD_DATE__})` : ''}`,
            `${t('舞台')}: ${stage}`,
            `${t('已加载的扩展')}: ${extensions}`,
            render ? `${t('渲染')}: ${render}` : '',
            `${t('浏览器')}: ${browser}`
        ].filter(Boolean);
        void navigator.clipboard.writeText(lines.join('\n')).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        }).catch(() => {
            // 浏览器不给写剪贴板（页面没焦点、权限被拒）时按钮保持原样
        });
    };

    return (
        <>
            <div className="about-banner">
                <svg className="about-mark" viewBox="0 0 128 128" fill="none" aria-hidden="true">
                    <defs>
                        <filter
                            id="gandi-about-glow"
                            filterUnits="userSpaceOnUse"
                            x="-32"
                            y="-32"
                            width="192"
                            height="192"
                            colorInterpolationFilters="sRGB"
                        >
                            <feGaussianBlur in="SourceGraphic" stdDeviation="6.5" result="w" />
                            <feComponentTransfer in="w" result="w2">
                                <feFuncA type="linear" slope="0.8" />
                            </feComponentTransfer>
                            <feGaussianBlur in="SourceGraphic" stdDeviation="1.8" result="t" />
                            <feComponentTransfer in="t" result="t2">
                                <feFuncA type="linear" slope="0.85" />
                            </feComponentTransfer>
                            <feMerge>
                                <feMergeNode in="w2" />
                                <feMergeNode in="t2" />
                                <feMergeNode in="SourceGraphic" />
                            </feMerge>
                        </filter>
                    </defs>
                    <g filter="url(#gandi-about-glow)">
                        <path d="M35.9 95.21A42 42 0 1 1 92.1 95.21" stroke="#FFE600" strokeWidth="10" strokeLinecap="round" />
                        <circle cx="64" cy="64" r="15.5" stroke="#12E8E0" strokeWidth="10" />
                    </g>
                </svg>
                <div className="about-word">Turbo-IDE G3 Advanced Studio</div>
                <div className="about-what">{t('一个像游戏引擎一样的 Scratch 编辑器')}</div>
                {__BUILD_DATE__ ? (
                    <div className="about-build">{t('构建于 {date}', {date: __BUILD_DATE__})}</div>
                ) : null}
            </div>

            <div className="about-links">
                {LINKS.map(link => (
                    <a key={link.href} className="about-link" href={link.href} target="_blank" rel="noopener noreferrer">
                        {t(link.name)}
                        <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                            <path d="M3.5 8.5l5-5M4.5 3.5h4v4" />
                        </svg>
                    </a>
                ))}
            </div>

            <div className="settings-group">{t('创作者')}</div>
            <div className="about-makers">
                <div className="about-names">
                    {MAKERS.map((maker, i) => (
                        <Fragment key={maker.name}>
                            {i > 0 && <span className="about-amp">&amp;</span>}
                            <a className="about-maker" href={maker.href} target="_blank" rel="noopener noreferrer"
                                title={t('{name} 的 GitHub 主页', {name: maker.name})}>
                                {maker.name}
                            </a>
                        </Fragment>
                    ))}
                </div>
                <p className="about-statement">
                    {t('Gandi 3.0 由 kukemc 和 witcat 独立开发。编辑器与运行时几乎重写了整个 Scratch，性能大幅提升，并自主研发了完整的 Gandi 3.0 引擎系统，使 Scratch 成为真正的游戏引擎。')}
                </p>
                <div className="about-systems">
                    {SYSTEMS.map(name => <span key={name} className="about-system">{t(name)}</span>)}
                </div>
            </div>

            <div className="about-group-head">
                <div className="settings-group">{t('运行环境')}</div>
                <button type="button" className="about-copy" onClick={copy}>
                    {copied ? t('已复制') : t('复制', {_: '剪贴板'})}
                </button>
            </div>
            <Row label={t('舞台')} hint={t('当前的绘制尺寸')} value={stage} />
            <Row label={t('已加载的扩展')} value={extensions} />
            {render ? <Row label={t('渲染')} value={render} /> : null}
            <Row label={t('浏览器')} value={browser} />

            <div className="about-credit">
                {t('基于 Scratch 的 scratch-vm、scratch-render 与 Blockly。字标字体 D-DIN，图标 Lucide。')}
            </div>
        </>
    );
};

export default AboutPane;