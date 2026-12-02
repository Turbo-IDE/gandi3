const str = v => ({type: 'string', defaultValue: v}),
    menu = name => ({type: 'string', menu: name});
const block = (opcode, text, args, reporter = false) => ({
    opcode,
    text,
    arguments: args,
    blockType: reporter ? 'reporter' : 'command',
    ...(reporter ? {disableMonitor: true} : {})
});
export const EMPTY_PHYSICS_SCRIPT =
    'const parameters = [{key:"speed",label:"速度",type:"number",default:30,min:-1000,max:1000}];\n\n// 绑定刚体时设置速度；世界或液体可改用 ctx.body(ID) / ctx.liquid(ID)。\nfunction onBeforeStep(body, ctx) {\n    if (body.vx !== undefined) body.vx = ctx.params.speed;\n}';
export const physicsScriptBlocks = [
    {blockType: 'label', text: '物理脚本'},
    block('definePhysicsScript', '定义物理脚本 ID [ID] 名称 [NAME] 代码 [CODE]', {
        ID: str('script1'),
        NAME: str('运动脚本'),
        CODE: str(EMPTY_PHYSICS_SCRIPT)
    }),
    block('removePhysicsScript', '删除物理脚本 [MODULE]', {MODULE: menu('physicsScriptModules')}),
    block('bindWorldScript', '将物理脚本 [MODULE] 绑定到世界 [WORLD]', {
        MODULE: menu('physicsScriptModules'),
        WORLD: menu('worlds')
    }),
    block('bindBodyScript', '将物理脚本 [MODULE] 绑定到 [OBJECT]', {
        MODULE: menu('physicsScriptModules'),
        OBJECT: menu('objects')
    }),
    block('bindLiquidScript', '将物理脚本 [MODULE] 绑定到液体 [LIQUID]', {
        MODULE: menu('physicsScriptModules'),
        LIQUID: menu('liquids')
    }),
    block(
        'bodyPhysicsScriptBinding',
        '[OBJECT] 的物理脚本绑定',
        {OBJECT: {...menu('objects'), defaultValue: 'self'}},
        true
    ),
    block('unbindPhysicsScript', '移除物理脚本绑定 [BINDING]', {BINDING: menu('physicsScriptBindings')}),
    block('setPhysicsScriptParameter', '设置物理脚本绑定 [BINDING] 的参数 [PROPERTY] 为 [VALUE]', {
        BINDING: menu('physicsScriptBindings'),
        PROPERTY: menu('physicsScriptParameters'),
        VALUE: str('30')
    }),
    block('setPhysicsScriptEnabled', '设置物理脚本绑定 [BINDING] [ENABLED]', {
        BINDING: menu('physicsScriptBindings'),
        ENABLED: menu('booleans')
    }),
    block('physicsScriptStatus', '物理脚本绑定 [BINDING] 的状态 JSON', {BINDING: menu('physicsScriptBindings')}, true),
    block(
        'submitPhysicsCommand',
        '向世界 [WORLD] 提交结构命令 JSON [JSON]',
        {WORLD: menu('worlds'), JSON: str('{"op":"body.create","id":"box","config":{"x":0,"y":100}}')},
        true
    ),
    block('physicsCommandStatus', '物理结构命令 [COMMAND] 的状态 JSON', {COMMAND: str('')}, true),
    block('cancelPhysicsCommand', '取消物理结构命令 [COMMAND]', {COMMAND: str('')})
];
export const physicsScriptMenus = {
    physicsScriptModules: {acceptReporters: true, items: 'physicsScriptModuleMenu'},
    physicsScriptBindings: {acceptReporters: true, items: 'physicsScriptBindingMenu'},
    physicsScriptParameters: {acceptReporters: true, items: 'physicsScriptParameterMenu'}
};
const fallback = (items, text) => (items.length ? items : [{value: '@none', text}]);
export const physicsScriptMethods = {
    physicsScriptModuleMenu() {
        return fallback(
            [...this.controller.scripts.modules.values()].map(e => ({value: e.module.id, text: e.module.name})),
            '暂无物理脚本'
        );
    },
    physicsScriptBindingMenu() {
        return fallback(
            [...this.controller.scripts.bindings.values()].map(b => ({
                value: b.id,
                text: `${this.controller.scripts.modules.get(b.moduleId).module.name} · ${b.kind === 'world' ? b.world.config.name : b.subject?.config?.name || b.target}`
            })),
            '暂无脚本绑定'
        );
    },
    physicsScriptParameterMenu() {
        const params = new Map();
        for (const e of this.controller.scripts.modules.values())
            for (const d of e.module.parameters)
                if (!params.has(d.key)) params.set(d.key, {value: d.key, text: d.label});
        return fallback([...params.values()], '代码尚未声明参数');
    },
    definePhysicsScript(a) {
        return this.safe(() => this.controller.scripts.define({id: a.ID, name: a.NAME, code: a.CODE}));
    },
    removePhysicsScript(a) {
        return this.safe(() => this.controller.scripts.remove(a.MODULE));
    },
    bindWorldScript(a) {
        return this.safe(() => this.controller.scripts.bind({kind: 'world', world: a.WORLD, moduleId: a.MODULE}));
    },
    bindBodyScript(a, u) {
        return this.safe(() => {
            const e = this.controller.body(a.OBJECT, u?.target);
            return this.controller.scripts.bind({kind: 'body', world: e.world.id, target: e.id, moduleId: a.MODULE});
        });
    },
    bodyPhysicsScriptBinding(a, u) {
        return this.safe(() => {
            const e = this.controller.body(a.OBJECT, u?.target),
                b = this.controller.scripts.find('body', e.world, e.id);
            return b && b.subject === e.record ? b.id : '';
        });
    },
    bindLiquidScript(a) {
        return this.safe(() => {
            const ref = this.liquid(a.LIQUID);
            return this.controller.scripts.bind({kind: 'liquid', world: ref.world, target: ref.id, moduleId: a.MODULE});
        });
    },
    unbindPhysicsScript(a) {
        return this.safe(() => this.controller.scripts.unbind(a.BINDING));
    },
    setPhysicsScriptParameter(a) {
        return this.safe(() => {
            const b = this.controller.scripts.require(a.BINDING),
                d = this.controller.scripts.modules.get(b.moduleId).module.parameters.find(d => d.key === a.PROPERTY);
            let v = a.VALUE;
            if (d?.type === 'number' && v !== '') v = Number(v);
            if (d?.type === 'boolean' && ['true', 'false', true, false].includes(v)) v = v === true || v === 'true';
            return this.controller.scripts.setParameter(a.BINDING, a.PROPERTY, v);
        });
    },
    setPhysicsScriptEnabled(a) {
        return this.safe(() => {
            if (!['true', 'false', true, false].includes(a.ENABLED)) throw Error('脚本开关无效');
            this.controller.scripts.setEnabled(a.BINDING, a.ENABLED === true || a.ENABLED === 'true');
        });
    },
    physicsScriptStatus(a) {
        return this.safe(() =>
            JSON.stringify(this.controller.scripts.status(this.controller.scripts.require(a.BINDING)))
        );
    },
    submitPhysicsCommand(a) {
        return this.safe(() => {
            if (typeof a.JSON !== 'string' || a.JSON.length > 65536) throw Error('结构命令 JSON 最多 65536 字符');
            return this.controller.commands.enqueue(a.WORLD, JSON.parse(a.JSON));
        });
    },
    physicsCommandStatus(a) {
        return JSON.stringify(this.controller.commands.status(String(a.COMMAND)));
    },
    cancelPhysicsCommand(a) {
        return this.controller.commands.cancel(String(a.COMMAND));
    }
};
