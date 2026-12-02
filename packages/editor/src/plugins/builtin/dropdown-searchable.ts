import {definePlugin} from '../types';
import {t, tm} from '@/i18n';

/**
 * 下拉可搜索：菜单能搜，积木的输入框也能搜。
 *
 * 两件事分开：
 *
 * 1. 下拉菜单搜索 —— 点开积木上的下拉，顶上多一个输入框，打字筛选菜单项。积木库里
 *    已经实现好了（field_dropdown.js 认 Blockly.showDropdownSearchableDropdowns），
 *    插件只要把开关翻上去。
 * 2. 积木输入框搜索 —— 在积木的输入框里打字时，给出变量和有返回值的积木做候选。
 *    这一路除了 showDropdownSearchableDataType，还要工作区的
 *    `config.useInputDropdown` 为真（field_textinput.js:2766 两个条件是 && 的）。
 *    gandi3 注入工作区时没传这个 config，所以光翻全局开关那一路是死的 —— 得把每个
 *    工作区的 config 也补上。
 *
 * 补 config 这件事要对「以后新开的工作区」也生效：gandi3 能随时开新的积木页，
 * 只补眼下这几个的话，新开的又没有了。所以补一次之后还盯着，有新的就补。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export default definePlugin({
    id: 'dropdown-searchable',
    core: true,
    name: tm('下拉可搜索'),
    description: tm('下拉菜单支持输入筛选，积木输入框支持搜索变量和积木'),
    credits: [tm('Gandi 2.0 的同名插件')],
    setup(ctx) {
        const blockly = ctx.blockly as Any;
        if (!blockly) {
            console.warn('[dropdown-searchable] 页面上没有 Blockly');
            return;
        }

        /** 所有正经工作区（不含积木栏的 flyout）。 */
        const allWorkspaces = (): Any[] => {
            const db = blockly.Workspace?.WorkspaceDB_ ?? {};
            const out: Any[] = [];
            for (const key of Object.keys(db)) {
                const ws = db[key];
                /*
                 * 跳过当表单控件用的小工作区（现在是「制作新的积木」里那块声明积木）。
                 * 那儿的字段改的是积木自己的名字，不是一个能放报告积木的值槽，弹一张
                 * 「鼠标的x坐标」清单没有意义。它们自己在注入时挂上这个标记。
                 */
                if (!ws.isFlyout && !ws.gandiFormWorkspace_) {
                    out.push(ws);
                }
            }
            return out;
        };

        /*
         * 记下每个工作区原来的 useInputDropdown，卸载时还回去。
         *
         * 用 WeakMap 是因为工作区会被销毁 —— 拿 Map 的话那些死掉的工作区会一直被
         * 我们攥着，内存放不掉。
         */
        const before = new WeakMap<object, unknown>();
        /** 被我们装过 getToolbox 的工作区，卸载时要还回去。 */
        const patched = new WeakMap<object, unknown>();

        /**
         * 积木栏那个工作区 —— 候选块的来源。
         *
         * 库里取候选走的是
         * `this.workspace_.getToolbox().flyout_.getWorkspace().getTopBlocks()`。
         * 2.0 里积木栏贴着工作区，那一句自然拿得到；gandi3 把积木栏拆成了独立面板，
         * 积木工作区上根本没有 toolbox，于是候选是空的 —— 用户看到的就是「下拉弹出
         * 来了，但一条都没有」。
         */
        const paletteWorkspace = (): Any => {
            const db = blockly.Workspace?.WorkspaceDB_ ?? {};
            for (const key of Object.keys(db)) {
                const ws = db[key];
                if (!ws.isFlyout && ws.getToolbox?.()?.flyout_) {
                    return ws;
                }
            }
            return null;
        };

        const applyInputDropdown = (on: boolean): void => {
            const palette = on ? paletteWorkspace() : null;
            for (const ws of allWorkspaces()) {
                if (!ws.config) {
                    ws.config = {};
                }
                if (!before.has(ws)) {
                    before.set(ws, ws.config.useInputDropdown);
                }
                ws.config.useInputDropdown = on;
                /*
                 * 把没有 toolbox 的工作区指到积木栏那一个。
                 *
                 * 只补 config 不够 —— 那只让下拉肯弹出来，弹出来之后它还要去问
                 * getToolbox()。所以给这些工作区装一个 getToolbox，返回积木栏的。
                 * 候选本来就该是「积木栏里现在有什么」，指过去在语义上也对得上。
                 */
                if (on && palette && ws !== palette && !ws.getToolbox?.()) {
                    if (!patched.has(ws)) {
                        patched.set(ws, ws.getToolbox);
                    }
                    ws.getToolbox = () => palette.getToolbox();
                } else if (!on && patched.has(ws)) {
                    ws.getToolbox = patched.get(ws) as Any;
                    patched.delete(ws);
                }
            }
        };

        /** 候选积木画多高，跟一行字差不多。 */
        const ROW_HEIGHT = 22;

        /*
         * 候选图片：既量不出尺寸，画出来还是空的。
         *
         * 库里 getBlockSvgImage 用 `svgGroup.children[0].getBBox()` 定尺寸，然后把
         * 这个尺寸写进 svg 的 width/height/viewBox，再打成 blob 当图片用。
         *
         * gandi3 的积木栏做了虚拟化：没滚到的块整个从 DOM 里摘出去（实测
         * `document.contains(svgGroup)` 是 false），而 getBBox 对脱离文档的元素一律
         * 返回 0。于是那张 svg 的根标签是 `width="1" height="0" viewBox="-1 0 1 0"`
         * —— 里面 path 和 text 都在，但被压成 1x0，什么也看不见。
         *
         * 所以光改返回值的宽高不够（那只是让 <img> 撑开一块地方，图还是空的），得把
         * svg 内部的尺寸也改掉。做法是把 blob 拉回来、改根标签、重新打一个。
         *
         * 顺带缩到一行字高：原样是 40 多像素一条，十几条就把面板撑得老长。viewBox
         * 保持块的原始尺寸、只把 width/height 按比例缩小，画面不会变形。
         */
        const utils = blockly.utils as Any;
        const origGetImage = utils?.getBlockSvgImage;
        if (typeof origGetImage === 'function') {
            utils.getBlockSvgImage = function (block: Any, key: Any) {
                const got = origGetImage.call(this, block, key);
                const w = block?.width;
                const h = block?.height;
                if (!got?.url || !w || !h) {
                    return got;
                }
                const scale = ROW_HEIGHT / h;
                const fixed = {
                    ...got,
                    width: Math.round(w * scale),
                    height: ROW_HEIGHT,
                    /*
                     * 把改好的 svg 重新打成 blob。
                     *
                     * 这一步是异步的，而调用方拿到结果就立刻 new Image(url) 了 ——
                     * 所以先把 url 换成一个占位不行。改成同步重建：blob 的内容我们
                     * 自己拼，不去 fetch 原来那个。
                     */
                    url: got.url
                };
                /*
                 * 原来那个 blob 的内容拿不到（fetch 是异步的），但它是由 svgGroup 的
                 * outerHTML 拼出来的 —— 我们照同样的方式再拼一遍，尺寸用对的。
                 */
                const svgGroup = block.svgGroup_;
                if (svgGroup) {
                    const NS = 'http://www.w3.org/2000/svg';
                    const inner = svgGroup.outerHTML.replace(/&nbsp;/g, ' ')
                        // 块在 flyout 里有自己的位移，画到图里要摆正。
                        .replace(/transform="translate\([^)]*\)"/, 'transform=""');
                    // 候选图是离屏 svg，读不到页面的样式表：字体取主题的积木字体令牌，
                    // 和工作区里的积木一致（以前写死 Helvetica，主题改了字体这里不跟）。
                    const blocksFont = getComputedStyle(document.documentElement)
                        .getPropertyValue('--g-blocks-font').trim()
                        .replace(/[<>&]/g, '') || '"Helvetica Neue",Helvetica,sans-serif';
                    const style = '<style type="text/css">' +
                        `.blocklyText{fill:#fff;font-family:${blocksFont};` +
                        'font-size:12pt;font-weight:500;}' +
                        '.blocklyEditableText .blocklyText{fill:#000;}' +
                        '.blocklyDropdownText.blocklyText{fill:#fff;}' +
                        '</style>';
                    /*
                     * 命名空间要跟库里一样声明全：下拉箭头、图标是 <image xlink:href>，
                     * 少了 xmlns:xlink，整张 svg 是不合法的 XML，<img> 直接裂图（带下拉的
                     * 积木，如「到 鼠标指针 的距离」「绝对值」，候选里只剩一个裂图标）。
                     */
                    let svgText = `<svg xmlns="${NS}" xmlns:html="http://www.w3.org/1999/xhtml" ` +
                        `xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" ` +
                        `width="${fixed.width}" height="${fixed.height}" ` +
                        `viewBox="0 0 ${w} ${h}">${style}${inner}</svg>`;
                    // 图标路径换成内嵌的 data URI：blob 里的 <img> 不会去加载外部地址。
                    for (const [pattern, data] of (utils.BLOCKS_ICONS ?? []) as Any[]) {
                        svgText = svgText.replace(pattern, `"${data}"`);
                    }
                    fixed.url = URL.createObjectURL(
                        new Blob([svgText], {type: 'image/svg+xml;charset=utf-8'}));
                }
                if (utils.CACHED_BLOCK_SVG_DATA) {
                    utils.CACHED_BLOCK_SVG_DATA[key] = fixed;
                }
                return fixed;
            };
        }

        /*
         * 两样都默认开。
         *
         * 插件本身已经是「装上就生效」了，里面的开关再默认关着，等于装了个寂寞：
         * 人还得进设置里再开一次才知道它能干嘛。不要的人关掉，关掉会记住。
         */
        let inputs = ctx.settings.get('input', true);
        let dropdowns = ctx.settings.get('dropdown', true);
        blockly.showDropdownSearchableDropdowns = dropdowns;
        blockly.showDropdownSearchableDataType = inputs;
        applyInputDropdown(inputs);

        /*
         * 盯着新开的工作区。
         *
         * gandi3 随时能开新的积木页（换个角色、开一个新的积木页），那些工作区是插件
         * 装上之后才建的，config 上自然没有我们补的那一条。定时补一次最省事 ——
         * 工作区的建立没有公开事件，猴补丁 inject 又太重了。
         */
        const timer = window.setInterval(() => {
            if (inputs) {
                applyInputDropdown(true);
            }
        }, 2000);

        const reg = ctx.registerSettings(t('下拉可搜索'), [
            {
                key: 'dropdown',
                label: t('下拉菜单可搜索'),
                type: 'switch',
                value: dropdowns,
                hint: t('展开积木上的下拉菜单后，顶部将显示输入框，可输入文字筛选'),
                onChange: v => {
                    dropdowns = Boolean(v);
                    blockly.showDropdownSearchableDropdowns = dropdowns;
                }
            },
            {
                key: 'input',
                label: t('积木输入框可搜索'),
                type: 'switch',
                value: inputs,
                hint: t('在积木输入框中输入时，提供变量和返回值积木作为候选'),
                onChange: v => {
                    inputs = Boolean(v);
                    blockly.showDropdownSearchableDataType = inputs;
                    applyInputDropdown(inputs);
                }
            }
        ]);

        return () => {
            reg.dispose();
            window.clearInterval(timer);
            blockly.showDropdownSearchableDropdowns = false;
            blockly.showDropdownSearchableDataType = false;
            if (typeof origGetImage === 'function') {
                utils.getBlockSvgImage = origGetImage;
                /*
                 * 把缓存清掉。
                 *
                 * 里面存着我们改过尺寸的那些条目，留着的话下次（哪怕没装插件）
                 * 还会拿到我们的数字。
                 */
                if (utils.CACHED_BLOCK_SVG_DATA) {
                    for (const key of Object.keys(utils.CACHED_BLOCK_SVG_DATA)) {
                        delete utils.CACHED_BLOCK_SVG_DATA[key];
                    }
                }
            }
            // 把改过的都还回去，别给宿主留下我们的痕迹。
            for (const ws of allWorkspaces()) {
                if (before.has(ws) && ws.config) {
                    ws.config.useInputDropdown = before.get(ws);
                }
                if (patched.has(ws)) {
                    ws.getToolbox = patched.get(ws) as Any;
                    patched.delete(ws);
                }
            }
        };
    }
});
