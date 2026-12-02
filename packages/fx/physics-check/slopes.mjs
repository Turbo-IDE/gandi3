// 角色移动矩阵：坡度 × 形状 × 方向 × 物理频率。违反不变量的都打出来
import {PhysicsWorld} from '@gandi-engine/physics/src/world.js';
import {normalizeWorld, normalizeBody, UNIT_SCALE as SC} from '@gandi-engine/physics/src/config.js';
import {Characters} from '@gandi-engine/physics/src/characters.js';
const T=32;
const box=(l,b,r,t)=>[[l,b],[r,b],[r,t],[l,t]];
// 小山：平地 -> n 格上坡 -> 平台 -> n 格下坡 -> 平地，每格一个多边形（和瓦片地图一样）
const hill=(rise,n=3)=>{
  const s=[{id:'g',type:'polygon',vertices:box(-1000,-64,1400,0)}];let id=0;
  for(let i=0;i<n;i++){const l=i*T,a=i*T*rise,b=(i+1)*T*rise;
    s.push({id:'u'+id++,type:'polygon',vertices:[[l,a],[l+T,a],[l+T,b]]});
    if(a>0)s.push({id:'u'+id++,type:'polygon',vertices:box(l,0,l+T,a)});}
  const top=n*T*rise,px=n*T;
  s.push({id:'p',type:'polygon',vertices:box(px,0,px+2*T,top)});
  const dx=px+2*T;
  for(let i=0;i<n;i++){const l=dx+i*T,a=top-i*T*rise,b=top-(i+1)*T*rise;
    s.push({id:'d'+id++,type:'polygon',vertices:[[l,a],[l,b],[l+T,b]]});
    if(b>0)s.push({id:'d'+id++,type:'polygon',vertices:box(l,0,l+T,b)});}
  return {shapes:s,top,xEnd:dx+n*T};
};
// 视频里的楔子：上坡后右侧垂直掉下去
const wedge=(rise,n=3)=>{const s=[{id:'g',type:'polygon',vertices:box(-1000,-64,1400,0)}];let id=0;
  for(let i=0;i<n;i++){const l=i*T,a=i*T*rise,b=(i+1)*T*rise;
    s.push({id:'u'+id++,type:'polygon',vertices:[[l,a],[l+T,a],[l+T,b]]});
    if(a>0)s.push({id:'u'+id++,type:'polygon',vertices:box(l,0,l+T,a)});}
  return {shapes:s,top:n*T*rise,xEnd:n*T};};
const SHAPES={rect:{id:'m',type:'rectangle',width:24,height:32},capsule:{id:'m',type:'capsule',width:24,height:32},circle:{id:'m',type:'circle',width:24,height:24}};
const setup=(terrain,shape,x,y,hz)=>{
  const world=new PhysicsWorld(normalizeWorld({id:'default',hz}));world.setStageSize(480,360);
  const ch=new Characters({objects:new Map([['hero',{}],['map',{}]])});
  world.createBody(normalizeBody({id:'map',type:'static',shapes:terrain.shapes}),{});
  const body=world.createBody(normalizeBody({id:'hero',type:'character',x,y,shapes:[SHAPES[shape]]}),{});
  world.beforeStep=dt=>ch.step(world,dt);
  return {world,ch,body};
};
const problems=[];let runs=0;
const walk=(name,terrain,shape,dir,hz)=>{
  runs++;
  const start=dir>0?-100:terrain.xEnd+100;
  const {world,ch,body}=setup(terrain,shape,start,20,hz);
  const dt=1/hz;const tag=`${name}/${shape}/${dir>0?'右':'左'}/${hz}Hz`;
  const fail=m=>problems.push(tag+': '+m);
  for(let i=0;i<hz/2;i++){ch.input('hero',0,0,false);world.advance(dt,{single:true});}
  let maxV=0,maxVy=0,stalls=0,reversals=0,lastVy=0,airOnSlope=0,prevX=body.native.getPosition().x*SC;
  const trace=[];const goal=dir>0?terrain.xEnd+40:-40;let reached=false;let firstStall=null,firstAir=null;
  let moving=false;
  for(let i=0;i<hz*4&&!reached;i++){
    ch.input('hero',dir,0,false);
    const a=body.native.getPosition(),ax=a.x*SC,ay=a.y*SC;
    world.advance(dt,{single:true});
    const p=body.native.getPosition(),x=p.x*SC,y=p.y*SC,vx=(x-ax)/dt,vy=(y-ay)/dt;
    trace.push([x,y,vx,vy,ch.value('hero','grounded')?1:0]);
    if(i<hz*0.3)continue;
    maxV=Math.max(maxV,Math.abs(vx));maxVy=Math.max(maxVy,Math.abs(vy));
    const inHill=x>-20&&x<terrain.xEnd+20;
    if(inHill&&Math.abs(vx)<60){stalls++;firstStall??=x;}
    if(inHill&&vy*lastVy<0&&Math.abs(vy)>30&&Math.abs(lastVy)>30)reversals++;
    lastVy=vy;
    if(inHill&&!ch.value('hero','grounded')&&name.startsWith('hill')){airOnSlope++;firstAir??=x;}
    if(dir>0?x>goal:x<goal)reached=true;
  }
  const f=Math.max(1,hz/60);
  if(!reached)fail(`走不过去，停在 x=${trace.at(-1)[0].toFixed(1)} y=${trace.at(-1)[1].toFixed(1)}`);
  if(maxV>240*1.1)fail(`水平超速 ${maxV.toFixed(0)}`);
  if(maxVy>480)fail(`竖直尖峰 ${maxVy.toFixed(0)}`);
  if(stalls>2*f)fail(`卡顿 ${stalls} 步，首次 x=${firstStall?.toFixed(1)}`);
  if(reversals>1)fail(`上下抖 ${reversals} 次`);
  if(airOnSlope>4*f)fail(`离地 ${airOnSlope} 步，首次 x=${firstAir?.toFixed(1)}`);
  return trace;
};
// 停在坡上：不该滑、不该抖
const stand=(rise,shape,hz)=>{runs++;
  const t=hill(rise);const {world,ch,body}=setup(t,shape,-60,20,hz);const dt=1/hz;
  let i=0;for(;i<hz*4;i++){ch.input('hero',1,0,false);world.advance(dt,{single:true});if(body.native.getPosition().x*SC>40)break;}
  for(let k=0;k<hz*0.5;k++){ch.input('hero',0,0,false);world.advance(dt,{single:true});}
  const p0=body.native.getPosition();const x0=p0.x*SC,y0=p0.y*SC;let dev=0,air=0;
  for(let k=0;k<hz;k++){ch.input('hero',0,0,false);world.advance(dt,{single:true});const p=body.native.getPosition();dev=Math.max(dev,Math.hypot(p.x*SC-x0,p.y*SC-y0));if(!ch.value('hero','grounded'))air++;}
  if(dev>0.5||air)problems.push(`站坡/${rise}/${shape}/${hz}Hz: 漂移 ${dev.toFixed(2)} 离地 ${air} 步`);
};
// 在坡上起跳：高度应接近 jumpHeight，能落回来，落地后继续跳
const jump=(rise,shape,hz)=>{runs++;
  const t=hill(rise);const {world,ch,body}=setup(t,shape,-60,20,hz);const dt=1/hz;
  for(let i=0;i<hz*4;i++){ch.input('hero',1,0,false);world.advance(dt,{single:true});if(body.native.getPosition().x*SC>40)break;}
  const y0=body.native.getPosition().y*SC;let top=y0;
  for(let k=0;k<hz*2;k++){ch.input('hero',1,0,k<hz*0.8);world.advance(dt,{single:true});top=Math.max(top,body.native.getPosition().y*SC);}
  const h=top-y0;if(h<90||h>190)problems.push(`坡上跳/${rise}/${shape}/${hz}Hz: 跳高 ${h.toFixed(0)}`);
};
for(const hz of [30,60,120])for(const shape of Object.keys(SHAPES)){
  for(const rise of [0.25,0.5,1]){for(const dir of [1,-1])walk('hill'+rise,hill(rise),shape,dir,hz);walk('wedge'+rise,wedge(rise),shape,1,hz);
    stand(rise,shape,hz);jump(rise,shape,hz);}
}
console.log(`跑了 ${runs} 项，问题 ${problems.length}`);for(const p of problems)console.log(p);
process.exit(problems.length?1:0);
