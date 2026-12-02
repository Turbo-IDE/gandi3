/*
 * Gandi 3 插件示例：积木统计。
 *
 * 讲解见文档站「插件开发」（docs/features/plugin-dev.md）。装法：设置 › 插件 › 装一个插件，
 * 填这个文件的地址，或者「选择文件…」选它。
 *
 * 一个插件就是一个挂在 window 上的对象 {id, name, setup}。编辑器用 <script> 加载这个文件，
 * 找到新挂上来的那个对象，调一次 setup；卸载时调 setup 返回的函数。
 */
(function () {
    // 编辑器只认这个对象的形状，全局变量叫什么都行，别和别人撞名就好
    window.GandiPluginBlockStats = {
        id: 'example.block-stats',
        name: '积木统计',
        description: '统计每个角色有多少积木、多少段脚本',
        credits: ['Gandi 3 示例'],

        setup(ctx) {
            const {vm} = ctx;
            // 面板可能还没打开，也可能被关掉；画面只在这里记着
            let draw = null;

            const countOf = target => {
                const blocks = Object.values(target.blocks._blocks);
                return {
                    name: target.isStage ? '舞台' : target.sprite.name,
                    blocks: blocks.filter(b => !b.shadow).length,
                    scripts: blocks.filter(b => b.topLevel && !b.shadow).length
                };
            };

            const rows = () => {
                const onlyCurrent = ctx.settings.get('onlyCurrent', false);
                const targets = vm.runtime.targets.filter(t => t.isOriginal);
                const shown = onlyCurrent ? targets.filter(t => t === vm.editingTarget) : targets;
                return shown.map(countOf);
            };

            // 设置项：出现在 设置 › 插件选项。值由编辑器存，ctx.settings.get 读得到
            ctx.registerSettings('积木统计', [{
                key: 'onlyCurrent',
                label: '只统计当前角色',
                hint: '关掉时列出作品里所有角色',
                type: 'switch',
                value: false,
                onChange: () => draw?.(true)
            }]);

            // 面板：拿到一个空容器，往里画什么都行，不需要 React
            ctx.registerPanel('main', '积木统计', host => {
                host.style.cssText = 'padding:12px;overflow:auto;height:100%;color:var(--g-text);font-size:13px';
                let last = '';
                draw = force => {
                    const list = rows();
                    // targetsUpdate 在作品运行时每帧都来：内容没变就别重画
                    const key = JSON.stringify(list);
                    if (key === last && !force) return;
                    last = key;
                    host.replaceChildren();
                    for (const row of list) {
                        const line = document.createElement('div');
                        line.style.cssText = 'display:flex;gap:8px;padding:6px 0;border-bottom:1px solid var(--g-line)';
                        const name = document.createElement('b');
                        name.style.flex = '1';
                        name.textContent = row.name;
                        const info = document.createElement('span');
                        info.style.color = 'var(--g-text-dim)';
                        info.textContent = `${row.blocks} 块 · ${row.scripts} 段脚本`;
                        line.append(name, info);
                        host.append(line);
                    }
                };
                const refresh = () => draw?.(false);
                vm.on('PROJECT_CHANGED', refresh);
                vm.on('targetsUpdate', refresh);
                draw(true);
                // 面板关掉时调这个：自己挂的监听自己摘
                return () => {
                    vm.off('PROJECT_CHANGED', refresh);
                    vm.off('targetsUpdate', refresh);
                    draw = null;
                };
            });

            // 顶栏入口：画在顶栏那排开关的最后。icon 是一段 SVG
            ctx.registerEntry({
                id: 'open',
                label: '积木统计',
                icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" ' +
                    'stroke-width="2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
                onClick: () => ctx.openPanel('main', true)
            });

            // 上面注册的入口、设置项、面板，卸载时编辑器会自己收掉；
            // 这里只需要收拾 setup 里自己做的、编辑器不知道的事（这个例子没有）
            return () => {};
        }
    };
})();
