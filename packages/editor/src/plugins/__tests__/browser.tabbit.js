// Run through tabbit-cli nodejs against a task-owned local editor tab.
// Uses only a disposable in-memory plugin and restores the original panel layout.
await page.waitForSelector('.dock-root');
const result = await page.evaluate(async () => {
    const {installModule, uninstallPlugin} = await import('/src/plugins/loader.ts');
    const {contributedMenuItems} = await import('/src/plugins/contributions.ts');
    const {allCommands} = await import('/src/ui/keymap.ts');
    let context; let ticks = 0; let commandRuns = 0; let menuRuns = 0;
    const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    installModule({id: 'sdk.browser.test', name: 'SDK browser test', setup(ctx) {
        context = ctx;
        ctx.editor.lifecycle.interval(() => ticks++, 20);
        ctx.editor.commands.register({id: 'test', label: 'SDK command', shortcut: 'ctrl+alt+shift+9', run() { commandRuns++; }});
        ctx.editor.menus.register({id: 'test', scope: 'generic', provide: () => [{label: 'SDK menu', onClick: () => menuRuns++}]});
    }}, 'test:sdk', false);
    const api = context.editor;
    const saved = api.layout.getSnapshot();
    try {
        context.registerPanel('test', 'SDK Test', host => { host.textContent = 'SDK panel alive'; });
        const panel = api.panels.ownId('test'); api.panels.open(panel); await frame();
        const listed = api.panels.list().find(p => p.id === panel);
        const measure = api.panels.measure(panel);
        if (!listed?.open || listed.title !== 'SDK Test' || !measure || measure.width <= 0) throw new Error('Registered panel did not resolve/render/measure correctly');
        await api.commands.execute('plugin:sdk.browser.test/test');
        document.activeElement?.blur?.();
        window.dispatchEvent(new KeyboardEvent('keydown', {key: '9',ctrlKey:true,altKey:true,shiftKey:true,bubbles:true}));
        const commandListed = allCommands().some(c => c.id === 'plugin:sdk.browser.test/test');
        api.layout.tile();
        let pending; try { api.layout.tile(); } catch (error) { pending = error.code; }
        await frame();
        const tiled = api.layout.getSnapshot();
        let conflict; try { api.layout.apply(tiled.layout, {expectedRevision: saved.revision}); } catch (error) { conflict = error.code; }
        api.layout.setLocked(true); await frame();
        let locked; try { api.layout.tile(); } catch (error) { locked = error.code; }
        api.layout.setLocked(false); await frame();
        api.panels.close(panel); await frame(); api.layout.apply(saved.layout); await frame();
        const cachedMenu = contributedMenuItems({x:0,y:0,items:[]}).find(i => i.label === 'SDK menu');
        cachedMenu.onClick();
        uninstallPlugin('sdk.browser.test', false);
        cachedMenu.onClick();
        let disposed; try { api.panels.list(); } catch (error) { disposed = error.code; }
        let lateRegistration; try { context.registerPanel('late', 'Late', () => {}); } catch (error) { lateRegistration = error.code; }
        let lateEngine; try { context.engine.registerDebugRow({id:'late',label:'Late',sample:()=>0}); } catch (error) { lateEngine = error.code; }
        const oldTicks = ticks; await frame();
        const output = {apiVersion:api.apiVersion, domains:api.capabilities,listed,measure,commandListed,commandRuns,
            pending,conflict,locked,disposed,lateRegistration,lateEngine,menuRuns,intervalStopped:ticks===oldTicks,tiledRoot:tiled.layout.root.kind};
        for (const [name, expected] of Object.entries({commandRuns:2,menuRuns:1,pending:'LAYOUT_PENDING',conflict:'LAYOUT_CONFLICT',locked:'LAYOUT_LOCKED',
            disposed:'PLUGIN_DISPOSED',lateRegistration:'PLUGIN_DISPOSED',lateEngine:'PLUGIN_DISPOSED',intervalStopped:true})) {
            if (output[name] !== expected) throw new Error(`${name}: expected ${expected}, got ${output[name]}`);
        }
        return output;
    } finally { uninstallPlugin('sdk.browser.test', false); }
});
return result;
