import {markEditorPath} from './extensions/editorPath';
import {installFatalCatch, showFatal} from './ui/fatalScreen';

const host = document.getElementById('root');
if (!host) {
    throw new Error('no #root to mount into');
}
markEditorPath();
/*
 * 起不来的时候要说清楚原因（WebGL 被浏览器停了、文件没下载完、内存不够），不能停在加载动画上：
 * 别人看到会以为是 Gandi 3 坏了。引擎在模块顶层就建渲染器，拿不到 WebGL 时 import './boot' 本身就抛，
 * 所以这里先装好拦截，再动态 import。见 ui/fatalScreen.ts。
 */
const booted = installFatalCatch();
import('./boot')
    .then(({boot}) => boot(host))
    .then(booted, error => showFatal(error));

// 「积木坑」（查找替换的积木输入控件）的自测板：只有地址里带 ?wellDemo=1 才装。
// 正式界面里不存在这块东西，见 search/replace/WellDemo.tsx。
if (new URLSearchParams(window.location.search).has('wellDemo')) {
    import('./search/replace/WellDemo').then(m => m.mountWellDemo());
}
