/**
 * 造型轮廓：把不透明像素的边界描成一圈一圈的点（含孔洞和不相连的小块）。
 *
 * 从 physics/src/geometry.js 原样搬过来的那几个函数 —— 只有「按轮廓生成碰撞体」用得上，
 * 而那件事现在是内置的。planck / earcut 那一半没有跟着搬：把轮廓分解成凸块是仿真那边的事。
 */

const signedArea=loop=>loop.reduce((sum,p,i)=>{const q=loop[(i+1)%loop.length];return sum+p[0]*q[1]-q[0]*p[1];},0)/2;
const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
export const inPolygon=(point,loop)=>{
    let inside=false;const [x,y]=point;
    for(let i=0,j=loop.length-1;i<loop.length;j=i++){
        const a=loop[i],b=loop[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;
    }return inside;
};
function cleanLoop(points){
    const out=[];for(const p of points){if(!Array.isArray(p)||p.length<2||!p.every(Number.isFinite))throw Error('碰撞顶点必须是有限坐标');
        if(!out.length||p[0]!==out.at(-1)[0]||p[1]!==out.at(-1)[1])out.push([p[0],p[1]]);}
    if(out.length>1&&out[0][0]===out.at(-1)[0]&&out[0][1]===out.at(-1)[1])out.pop();
    let changed=true;while(changed&&out.length>3){changed=false;for(let i=0;i<out.length;i++)if(Math.abs(cross(out[(i+out.length-1)%out.length],out[i],out[(i+1)%out.length]))<1e-10){out.splice(i,1);changed=true;break;}}
    if(out.length<3||Math.abs(signedArea(out))<1e-8)throw Error('碰撞多边形没有有效面积');return out;
}
const segmentDistance=(p,a,b)=>{const dx=b[0]-a[0],dy=b[1]-a[1],t=Math.min(1,Math.max(0,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/(dx*dx+dy*dy||1)));return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);};
const simplifyOpen=(points,tolerance)=>{
    let max=0,at=0;for(let i=1;i<points.length-1;i++){const d=segmentDistance(points[i],points[0],points.at(-1));if(d>max){max=d;at=i;}}
    return max>tolerance?[...simplifyOpen(points.slice(0,at+1),tolerance).slice(0,-1),...simplifyOpen(points.slice(at),tolerance)]:[points[0],points.at(-1)];
};
function simplifyLoop(points,tolerance=0){
    const clean=cleanLoop(points);if(!tolerance||clean.length<=4)return clean;const mid=clean.length>>1;
    const reduced=[...simplifyOpen(clean.slice(0,mid+1),tolerance).slice(0,-1),...simplifyOpen([...clean.slice(mid),clean[0]],tolerance).slice(0,-1)];
    if(reduced.length<3||Math.sign(signedArea(reduced))!==Math.sign(signedArea(clean)))return clean;return reduced;
}

// Exact pixel boundaries, including holes and disconnected islands. At a
// diagonal corner, turn right to keep touching islands as separate contours.
export function alphaContours({data,width,height},threshold=.1,precision=0){
    const solid=(x,y)=>x>=0&&y>=0&&x<width&&y<height&&data[(y*width+x)*4+3]>threshold*255;
    const edges=[],starts=new Map(),key=(x,y)=>y*(width+1)+x;
    const add=(x,y,dx,dy,dir)=>{const e={x,y,tx:x+dx,ty:y+dy,dir,used:false};edges.push(e);const k=key(x,y);if(!starts.has(k))starts.set(k,[]);starts.get(k).push(e);};
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(solid(x,y)){
        if(!solid(x,y-1))add(x,y,1,0,0);if(!solid(x+1,y))add(x+1,y,0,1,1);
        if(!solid(x,y+1))add(x+1,y+1,-1,0,2);if(!solid(x-1,y))add(x,y+1,0,-1,3);
    }
    const loops=[];for(const first of edges){if(first.used)continue;let e=first;const points=[];
        while(e&&!e.used){e.used=true;points.push([e.x,e.y]);if(e.tx===first.x&&e.ty===first.y)break;
            const options=(starts.get(key(e.tx,e.ty))||[]).filter(x=>!x.used),previous=e.dir,priority=[1,0,3,2];
            e=options.sort((a,b)=>priority.indexOf((a.dir-previous+4)%4)-priority.indexOf((b.dir-previous+4)%4))[0];}
        if(!e)throw Error('造型轮廓没有闭合');if(points.length>=3)loops.push(simplifyLoop(points,precision));
    }
    const groups=loops.filter(l=>signedArea(l)>0).map(outer=>({outer,holes:[]}));
    for(const hole of loops.filter(l=>signedArea(l)<0)){
        const parent=groups.filter(g=>inPolygon(hole[0],g.outer)).sort((a,b)=>Math.abs(signedArea(a.outer))-Math.abs(signedArea(b.outer)))[0];
        if(!parent)throw Error('无法匹配造型孔洞');parent.holes.push(hole);
    }return groups;
}
