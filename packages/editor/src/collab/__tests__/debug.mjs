export default async ({pair, sprite1, settle, createScript}) => {
    const p = await pair();
    const t = sprite1(p.vmA);
    const y = p.docA.getMap('targets').get(t.id);
    const tb = p.vmB.runtime.getTargetById(t.id);
    createScript(p.vmA, t, '<block type="event_whenflagclicked" id="hat1" x="10" y="20"></block>');
    console.log('vmA blocks', Object.keys(t.blocks._blocks));
    await settle(60);
    console.log('docA blocks', JSON.stringify(y.get('blocks').toJSON()));
    console.log('docB blocks', JSON.stringify(p.docB.getMap('targets').get(t.id).get('blocks').toJSON()));
    console.log('vmB blocks', Object.keys(tb.blocks._blocks));
};
