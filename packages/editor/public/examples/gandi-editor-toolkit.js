/* Gandi 3 Editor SDK 1.0 example. Install this ordinary script via Settings > Plugins. */
(function () {
    window.GandiEditorToolkit = {
        id: 'example.editor-toolkit',
        name: 'Editor Toolkit / 编辑器工具箱',
        description: 'SDK 示例：面板清单、自动平铺、布局还原、搜索、诊断与舞台覆盖层。',
        setup(ctx) {
            const api = ctx.editor;
            if (!api || api.apiVersion.split('.')[0] !== '1') throw new Error('Editor SDK 1.x required');
            let saved = null;
            const run = fn => {
                try { Promise.resolve(fn()).catch(error => api.notifications.error(error.message)); }
                catch (error) { api.notifications.error(error.message); }
            };
            api.commands.register({id: 'tile', label: '平铺所有面板', shortcut: 'ctrl+alt+shift+t', run() {
                saved = api.layout.getSnapshot();
                api.layout.tile({mode: 'dock'});
            }});
            api.commands.register({id: 'restore', label: '还原面板布局', run() {
                if (!saved) return;
                // Open panels are preserved by apply(); close newly opened panels explicitly first.
                api.layout.apply(saved.layout);
            }});
            ctx.registerPanel('main', '编辑器工具箱', host => {
                host.style.cssText = 'padding:12px;overflow:auto;height:100%;box-sizing:border-box;color:var(--g-text);';
                const title = document.createElement('h3'); title.textContent = `Editor SDK ${api.apiVersion}`;
                host.append(title);
                const button = (label, action) => {
                    const el = document.createElement('button'); el.textContent = label;
                    el.style.cssText = 'margin:4px;padding:6px 10px;cursor:pointer;';
                    el.onclick = () => run(action); host.append(el);
                };
                button('停靠平铺', () => api.commands.execute('plugin:example.editor-toolkit/tile'));
                button('浮窗平铺', () => { saved = api.layout.getSnapshot(); api.layout.tile({mode:'float'}); });
                button('还原布局', () => api.commands.execute('plugin:example.editor-toolkit/restore'));
                button('静态检查', () => api.notifications.info(JSON.stringify(api.diagnostics.lint()).slice(0,300)));
                button('舞台标记（2秒）', () => {
                    const overlay = api.stage.addOverlay({name:'toolkit-demo'});
                    overlay.element.style.cssText = 'display:grid;place-items:center;color:#fff;pointer-events:none;font-size:24px;text-shadow:0 1px 4px #000';
                    overlay.element.textContent = 'Plugin overlay';
                    api.lifecycle.timeout(() => overlay.dispose(), 2000);
                });
                const input = document.createElement('input'); input.placeholder = '搜索积木、角色、文件';
                input.onchange = () => {
                    const hit = api.search.query(input.value)[0];
                    if (hit) run(() => api.search.reveal(hit.hit));
                };
                host.append(input);
                const list = document.createElement('pre'); list.style.whiteSpace = 'pre-wrap'; host.append(list);
                const update = () => { list.textContent = api.panels.list().filter(p=>p.open).map(p=>`${p.title}\n  ${p.id}${p.floatingWindowId?' [float]':''}`).join('\n'); };
                const sub = api.layout.subscribe(update); update();
                return () => sub.dispose();
            });
            ctx.registerEntry({id:'open',label:'编辑器工具箱',icon:'▦',onClick:()=>ctx.openPanel('main',true)});
        }
    };
})();
