// 作品内运行：所有素材和剧本生成均由 run_sandbox_js 执行。
// input.phase: assets | rig | scripts | audio；input.sceneDir 为 VFS 场景目录。
const rect = (x,y,w,h,c) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;
const svg = (w,h,body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
const hero = ['....KKKK....','...KHHHHK...','...KSSSSK...','....KSSK....','...KCCCCK...','..KCCCCCCK..','..KCCCCCCK..','...KCCCCK...','...KBBBBK...','...KB..BK...','...KK..KK...','............'];
const pixels = '# scale 2; rotation center 6,10\npalette:\n K = #121a29\n H = #382f38\n S = #e5bfa0\n C = #71989b\n B = #25374a\n---\n'+hero.join('\n');
const cast = {
    林: {x:-170,y:-95,rotationStyle:"don't rotate",costumes:[{name:'站立',pixels}]},
    车站: {x:0,y:0,costumes:[{name:'雨夜',svg:svg(480,360,
        rect(0,0,480,360,'#172535')+rect(12,20,456,295,'#34424c')+
        Array.from({length:12},(_,i)=>rect(12,i*24+25,456,1,'#46515a')).join('')+
        rect(0,316,480,44,'#152130')+rect(0,330,480,3,'#657174')+rect(0,350,480,3,'#657174')+
        rect(20,35,155,140,'#485451')+rect(305,35,155,140,'#3c5058')+
        rect(35,45,120,18,'#6a817b')+rect(325,45,110,18,'#617982')+
        rect(26,300,428,4,'#b3a46e'))}]},
    长椅:{x:-120,y:25,costumes:[{name:'围巾',svg:svg(70,24,rect(0,0,70,19,'#936e55')+rect(4,20,5,4,'#222936')+rect(61,20,5,4,'#222936')+rect(20,2,28,12,'#b17d7d'))}]},
    录音机:{x:-140,y:105,costumes:[{name:'旧录音机',svg:svg(32,24,rect(0,0,32,24,'#232e35')+rect(4,4,16,10,'#8fada0')+rect(23,5,5,5,'#cfb88b'))}]},
    工具柜:{x:140,y:100,costumes:[{name:'保险丝',svg:svg(40,38,rect(0,0,40,38,'#6b6860')+rect(4,5,32,12,'#323d47')+rect(4,21,32,12,'#323d47')+rect(18,9,4,3,'#d2be87'))}]},
    信号灯:{x:195,y:-85,costumes:[{name:'熄灭',svg:svg(22,50,rect(8,15,6,35,'#777e7c')+rect(0,0,22,24,'#222d3a')+rect(5,5,12,14,'#776443'))},
        {name:'亮起',svg:svg(22,50,rect(8,15,6,35,'#777e7c')+rect(0,0,22,24,'#222d3a')+rect(5,5,12,14,'#ffe6a3'))}]},
    北墙:{x:0,y:165,costumes:[{name:'墙',svg:svg(480,12,rect(0,0,480,12,'#202d38'))}]},
    南墙:{x:0,y:-132,costumes:[{name:'墙',svg:svg(480,10,rect(0,0,480,10,'#65716e'))}]},
    西墙:{x:-232,y:15,costumes:[{name:'墙',svg:svg(12,294,rect(0,0,12,294,'#202d38'))}]},
    东墙:{x:232,y:15,costumes:[{name:'墙',svg:svg(12,294,rect(0,0,12,294,'#202d38'))}]},
    雨:{x:0,y:170,costumes:[{name:'发射器',svg:svg(1,1,'')}]}
};
const shared='const 阶段 = stage.variable("阶段", 0);\nconst 对话 = stage.variable("对话", 0);\nconst 文本 = stage.variable("文本", 1);\nconst 提示音 = broadcast("提示音");\n';
const memories=[
    ['长椅',0,['林：围巾还在这里。','母亲总说，最后一班车最怕有人迟到。','那年我没有回来。她却每天替我留一盏灯。','候车室里，好像还有她的声音。']],
    ['录音机',1,['录音：小林，站要停用了。','录音：不是每一次告别，都来得及当面说。','录音：如果你回来，替我看看东边的信号灯。','林：我记得，保险丝放在工具柜里。']],
    ['工具柜',2,['林：维修手册里夹着一枚新的保险丝。','手记：灯坏了就修。人走远了，就等。','手记：但别一直等。你也要有自己的下一站。','林：这一次，我来点灯。']],
    ['信号灯',3,['林：灯亮了。','我终于知道，她留下的不是一个必须回来的地方。','是一个无论走多远，都能想起的方向。','天快亮了。谢谢你等过我。\n—— 最后一盏灯 ——']]
];
const xmlText=s=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;');
const allLines=memories.flatMap(m=>m[2]);
const wrap=line=>line.split('\n').flatMap(part=>Array.from(part).reduce((rows,ch,index)=>{if(index%25===0)rows.push('');rows[rows.length-1]+=ch;return rows;},[]));
cast.对白={x:0,y:-140,costumes:allLines.map((line,i)=>({name:'句'+(i+1),svg:svg(454,60,
    rect(0,0,454,60,'#152331')+rect(0,0,3,60,'#d6b981')+
    '<text x="16" y="24" font-size="13" font-family="sans-serif" fill="#f2eadc">'+
    wrap(line).map((part,j)=>'<tspan x="16" dy="'+(j?18:0)+'">'+xmlText(part)+'</tspan>').join('')+
    '</text><text x="360" y="53" font-size="10" fill="#b4c1c6">E · 继续</text>')}))};
const objectives=['寻找长椅上留下的围巾','到西北候车室听录音','到东北工具柜取保险丝','到东南站台点亮信号灯','灯已亮起。下一站，也要好好走。'];
cast.指引={x:0,y:144,costumes:objectives.map((text,i)=>({name:'目标'+i,svg:svg(440,30,rect(0,0,440,30,'#172632')+'<text x="10" y="12" font-size="10" fill="#ebd9ab">最后一盏灯 · '+text+'</text><text x="10" y="25" font-size="9" fill="#c1ced2">方向键移动 · 靠近物品按 E · 对话时按 E 继续</text>')}))};
const pages = {};
pages.指引=shared+'@at(0,0)\nwhen.flagclicked(()=>{ control.forever(()=>{ looks.switchcostumeto(operator.add(阶段,1)); looks.gotofrontback("front"); }); });';
pages.对白=shared+'@at(0,0)\nwhen.flagclicked(()=>{ control.forever(()=>{ control.if_else(operator.equals(对话,1),()=>{ looks.show(); looks.switchcostumeto(文本); looks.gotofrontback("front"); },()=>{ looks.hide(); }); }); });';
pages.林=shared+'@at(0,0)\nwhen.flagclicked(() => { data.set(阶段,0); data.set(对话,0); WitCatPhysics.bodyOn("on"); WitCatPhysics.teleport("self",-170,-95,"clear"); WitCatPhysics.platformerSet("self","maxSpeed",90); looks.gotofrontback("front"); control.forever(() => { control.if_else(operator.equals(对话,0), () => { WitCatPhysics.topdownMove("self",operator.subtract(sensing.keypressed("right arrow"),sensing.keypressed("left arrow")),operator.subtract(sensing.keypressed("up arrow"),sensing.keypressed("down arrow"))); }, () => { WitCatPhysics.topdownMove("self",0,0); }); }); });';
for(const [name,phase,lines] of memories){
    pages[name]=shared+'@at(0,0)\nwhen.keypressed("e",()=>{ control.if(operator.and(operator.equals(阶段,'+phase+'),operator.and(operator.equals(对话,0),operator.lt(sensing.distanceto("林"),65))),()=>{ data.set(对话,1); '+
        lines.map((line,i)=>'data.set(文本,'+(phase*4+i+1)+'); event.broadcast(提示音); control.wait_until(operator.not(sensing.keypressed("e"))); control.wait_until(sensing.keypressed("e"));').join('\n')+
        ' looks.say(""); data.change(阶段,1); data.set(对话,0); }); });';
}
pages.信号灯+='\n@at(0,500)\nwhen.flagclicked(()=>{ WitCatLighting.freeClear(); WitCatLighting.ambient("#7c9abb",65); looks.switchcostumeto("熄灭"); control.wait_until(operator.equals(阶段,4)); looks.switchcostumeto("亮起"); WitCatLighting.freeCreate(195,-85,"最后一盏灯","#ffe3a3",2,180); WitCatLighting.ambient("#a0adc4",80); });';
pages.车站=shared+'@at(0,0)\nwhen.flagclicked(()=>{ looks.gotofrontback("back"); sound.setvolumeto(45); control.forever(()=>{ sound.playuntildone("夜归"); }); });\n@at(500,0)\nwhen.broadcastreceived(提示音,()=>{ sound.play("灯音"); });';

async function main({vfs,tools,input,log}) {
    const files=await vfs.list('');
    if(input.phase==='assets') {
        // 新作品自带的吉祥物不是游戏角色，必须隐藏，不能遮住地图。
        for (const file of files.filter(f=>f.kind==='sprite'&&!f.path.includes('/stage/'))) {
            const current=await vfs.read(file.id);
            const props=JSON.parse(current.content);
            await vfs.write(file.id,JSON.stringify({...props,visible:false}));
        }
        for(const [name,spec] of Object.entries(cast)) await vfs.write(input.sceneDir+'/'+name+'/sprite.json',JSON.stringify(spec),{baseRev:null});
        return {sprites:Object.keys(cast)};
    }
    const spriteFile=name=>files.find(f=>f.kind==='sprite'&&f.path.includes('/'+name+'~'));
    const rig=(name,section)=>files.find(f=>f.kind==='rig'&&f.path.startsWith(spriteFile(name).path.replace('sprite.json','装配/@角色/'))&&f.path.endsWith('/'+section)&&!f.path.includes('/造型/'));
    if(input.phase==='rig') {
        for(const [name,w,h] of [['林',16,12],['长椅',70,24],['录音机',32,24],['工具柜',40,38],['北墙',480,12],['南墙',480,10],['西墙',12,294],['东墙',12,294]]) {
            await vfs.write(rig(name,'物理.json').id,JSON.stringify({on:true,type:name==='林'?'character':'static',friction:0}));
            await vfs.write(rig(name,'碰撞体.json').id,JSON.stringify([{source:'box',width:w,height:h}]));
        }
        await vfs.write(files.find(f=>f.path.endsWith('/场景设置/物理世界.json')).id,JSON.stringify({view:'topdown',gravityY:0,boundary:'none'}));
        await vfs.write(files.find(f=>f.path.endsWith('/场景设置/光照.json')).id,JSON.stringify({view:'top',ambient:'#7c9abb',ambientIntensity:65,bloom:20}));
        await vfs.write(rig('林','光源.json').id,JSON.stringify([{type:'point',colour:'#ffd7a0',radius:100,intensity:1.3,shadows:true}]));
        await vfs.write(rig('录音机','光源.json').id,JSON.stringify([{colour:'#ffdca0',radius:95,intensity:1}]));
        await vfs.write(rig('雨','粒子.json').id,JSON.stringify([{asset:'rain',rate:35,sizeScale:0.5,rotate:false}]));
        await vfs.write(rig('录音机','粒子.json').id,JSON.stringify([{asset:'dust',rate:3,sizeScale:0.4,rotate:false}]));
        for(const name of ['对白','指引']) await vfs.write(rig(name,'材质.json').id,JSON.stringify({receive:0,cast:'none',shadow:'none'}));
        return {configured:true};
    }
    if(input.phase==='scripts') {
        for(const [name,content] of Object.entries(pages)) {
            const prefix=spriteFile(name).path.replace('sprite.json','');
            const page=files.find(f=>f.kind==='blocks'&&f.path.startsWith(prefix));
            const checked=await tools.call('check',{ref:page.id,content});
            if(!checked.valid) throw new Error(name+': '+JSON.stringify(checked));
            await vfs.write(page.id,content);
        }
        return {pages:Object.keys(pages)};
    }
    if(input.phase==='audio') {
        const melody=[69,72,76,74,72,69,67,64,65,69,72,71,67,64,69,69];
        const score={bpm:72,tempoMap:[],meter:[{bar:0,num:4,den:4}],key:[{bar:0,tonic:9,mode:'minor'}],swing:0,loop:null,
            tracks:[{id:'piano',name:'最后一盏灯',instrument:{type:'gm',program:0},volume:0.55,pan:0,mute:false,solo:false,effects:[],colour:0,
                regions:[{id:'theme',at:0,length:32,notes:melody.map((pitch,i)=>({id:'n'+i,start:i*2,length:1.5,pitch,velocity:i%4===0?72:56}))}]}]};
        const prefix=spriteFile('车站').path.replace('sprite.json','声音/');
        await vfs.write(prefix+'夜归.score.json',JSON.stringify(score),{baseRev:null});
        const chime=JSON.parse(JSON.stringify(score)); chime.bpm=120; chime.tracks[0].instrument.program=10;
        chime.tracks[0].regions=[{id:'chime',at:0,length:2,notes:[{id:'c',start:0,length:0.4,pitch:81,velocity:70},{id:'e',start:0.35,length:1,pitch:88,velocity:55}]}];
        await vfs.write(prefix+'灯音.score.json',JSON.stringify(chime),{baseRev:null});
        return {audio:2};
    }
    throw new Error('unknown phase');
}
