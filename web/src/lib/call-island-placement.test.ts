import { describe, expect, it } from "vitest";
import { defaultIslandPosition, islandBounds, moveIslandAxis, parseFloatingPlacement, floatingPlacementKey, createIslandGeometry, islandMagnet, previewIslandPosition, restoreIslandPosition, defaultIncomingPosition } from "./call-island-placement";
const rect = (left: number, top: number, width: number, height: number) => ({left, top, width, height, right: left + width, bottom: top + height}) as DOMRect;
describe("RC9 active call island placement", () => {
  const b = islandBounds(rect(300, 10, 800, 700), rect(300, 10, 550, 630), 58, 640, 308, 42);
  it("uses the conversation column and excludes header, side panel and composer", () => {
    expect(b).toEqual({left:8,right:234,top:53,bottom:580});
    expect(defaultIslandPosition(b)).toEqual({x:121,y:53,edgeX:null,edgeY:"top"});
    expect(restoreIslandPosition(createIslandGeometry(b,b,308,42),{x:999,y:999,edgeX:null,edgeY:null})).toEqual({x:234,y:580,edgeX:null,edgeY:null});
  });
  it("snaps only within the reference 24px magnet and follows resized edges", () => {
    const g = createIslandGeometry(b,b,308,42);
    const p = previewIslandPosition(g,214,558,true);
    expect(p).toEqual({x:234,y:580,edgeX:"right",edgeY:"bottom",snapX:"right",snapY:"bottom"});
    const narrow = {...b,right:100,bottom:300};
    expect(restoreIslandPosition(createIslandGeometry(narrow,narrow,308,42),p)).toEqual({...p,x:100,y:300});
    expect(previewIslandPosition(g,100,200,true)).toEqual({x:100,y:200,edgeX:null,edgeY:null});
    expect(previewIslandPosition(g,210,556,true)).toEqual({x:210,y:556,edgeX:null,edgeY:null});
  });
  it("keeps bounds ordered when space is constrained", () => {
    expect(islandBounds(rect(0,0,180,90),rect(0,0,180,90),52,65,308,42)).toEqual({left:8,right:8,top:57,bottom:57});
  });
});

describe("persisted floating placement",()=>{
  it("accepts finite coordinates and normalizes edge values",()=>{
    expect(parseFloatingPlacement({x:100,y:200,edgeX:"right",edgeY:"unexpected",token:"not copied"})).toEqual({x:100,y:200,edgeX:"right",edgeY:null});
    for(const bad of [null,[],{x:NaN,y:0},{x:0,y:Infinity},{x:100001,y:0},{x:"10",y:20}]) expect(parseFloatingPlacement(bad)).toBeNull();
  });
  it("separates account and surface keys",()=>{
    expect(floatingPlacementKey("alice","island")).not.toBe(floatingPlacementKey("alice","pip"));
    expect(floatingPlacementKey("alice","incoming")).not.toBe(floatingPlacementKey("alice","island"));
    expect(floatingPlacementKey("alice","island")).not.toBe(floatingPlacementKey("bob","island"));
  });
});

describe("RC9 semantic island magnets",()=>{
  const domain={left:8,right:692,top:58,bottom:550},primary={left:8,right:392,top:58,bottom:392};
  const composer={left:0,right:500,top:450,bottom:600};
  const panel={left:500,right:800,top:58,bottom:300};
  const g=createIslandGeometry(domain,primary,100,50,composer,panel);
  it("uses the reference attraction curve and strict 24px cutoff",()=>{
    expect(islandMagnet(76,{right:100})).toEqual({target:76,preview:76,key:undefined});
    expect(islandMagnet(88,{right:100})).toEqual({target:100,preview:89.56,key:"right"});
    expect(islandMagnet(100,{right:100}).preview).toBe(100);
  });
  it("supports real composer-side and panel-left targets, including the free lower reserve",()=>{
    const beside=previewIslandPosition(g,512,485,true);
    expect(beside).toMatchObject({x:508,y:485,snapX:"composer-right"});
    const next=previewIslandPosition(g,380,150,true);
    expect(next).toMatchObject({x:392,y:150,snapX:"panel-left"});
    const bottom=previewIslandPosition(g,250,385,true);
    expect(bottom).toMatchObject({x:250,y:392,snapY:"composer"});
    expect(previewIslandPosition(g,650,540,true)).toMatchObject({x:650,y:550,snapY:"bottom"});
  });
  it("exposes the composer-left and header targets when space exists",()=>{
    const leftComposer={left:300,right:800,top:450,bottom:600};
    const mirrored=createIslandGeometry(domain,primary,100,50,leftComposer);
    expect(previewIslandPosition(mirrored,180,485,true)).toMatchObject({x:192,y:485,snapX:"composer-left"});
    expect(previewIslandPosition(mirrored,180,70,true)).toMatchObject({x:180,y:58,snapY:"header"});
  });
  it("projects all drag and release samples outside occupied controls",()=>{
    for(let x=-10;x<820;x+=17)for(let y=0;y<650;y+=19)for(const release of [false,true]){
      const p=previewIslandPosition(g,x,y,release);
      expect(p.x).toBeGreaterThanOrEqual(domain.left);
      expect(p.x).toBeLessThanOrEqual(domain.right);
      expect(p.y).toBeGreaterThanOrEqual(domain.top);
      expect(p.y).toBeLessThanOrEqual(domain.bottom);
      for(const o of [composer,panel]){
        expect(p.x+100+8<=o.left+.01||p.x>=o.right+8-.01||p.y+50+8<=o.top+.01||p.y>=o.bottom+8-.01).toBe(true);
      }
    }
  });
  it("restores semantic targets after a geometry change without rewriting saved intent",()=>{
    const p=previewIslandPosition(g,512,485,true);
    const resized=createIslandGeometry(domain,primary,100,50,{...composer,right:560},panel);
    expect(restoreIslandPosition(resized,p)).toMatchObject({x:568,snapX:"composer-right"});
    expect(p.x).toBe(508);
    expect(parseFloatingPlacement(p)).toEqual(p);
    expect(parseFloatingPlacement({...p,snapX:"unknown"})).not.toHaveProperty("snapX");
    expect(restoreIslandPosition(g,p)).toEqual(p);
  });
});

describe("independent incoming placement",()=>{
  const b={left:8,right:492,top:58,bottom:400};
  it("chooses opposite edge and never changes committed intent during collision avoidance",()=>{
    const active={left:200,right:450,top:390,bottom:440};
    const g=createIslandGeometry(b,b,200,100,undefined,undefined,[active]);
    expect(defaultIncomingPosition(g,true)).toMatchObject({x:250,y:58});
    const p={x:250,y:400,edgeX:null,edgeY:"bottom" as const};
    expect(restoreIslandPosition(g,p).y).toBe(282);
    expect(p.y).toBe(400);
    expect(restoreIslandPosition(createIslandGeometry(b,b,200,100),p).y).toBe(400);
  });
  it("avoids active island and PiP rectangles on drag/release where space exists",()=>{
    const obstacles=[{left:220,right:500,top:60,bottom:110},{left:300,right:600,top:260,bottom:480}];
    const g=createIslandGeometry(b,b,200,100,undefined,undefined,obstacles);
    for(let x=0;x<650;x+=23)for(let y=0;y<550;y+=31)for(const release of [false,true]){
      const p=previewIslandPosition(g,x,y,release);
      for(const o of obstacles) expect(p.x+208<=o.left+.01||p.x>=o.right+8-.01||p.y+108<=o.top+.01||p.y>=o.bottom+8-.01).toBe(true);
    }
  });
});

describe("keyboard placement intent",()=>{
  const wide={left:8,right:800,top:58,bottom:600};
  const small={left:8,right:180,top:58,bottom:250};
  const g=createIslandGeometry(small,small,100,50);
  const original={x:650,y:420,edgeX:null,edgeY:null} as const;
  it("preserves an unsnapped untouched axis while the viewport is constrained",()=>{
    const painted=restoreIslandPosition(g,original);
    const vertical=moveIslandAxis(g,original,painted,"y",-1,false);
    expect(vertical).toEqual({...original,y:234});
    expect(restoreIslandPosition(createIslandGeometry(wide,wide,100,50),vertical).x).toBe(650);
    const horizontal=moveIslandAxis(g,original,painted,"x",-1,false);
    expect(horizontal).toEqual({...original,x:164});
  });
  it("retains semantic and legacy affinities on the untouched axis only",()=>{
    const saved={...original,edgeX:"right" as const,snapX:"right" as const,snapY:"composer" as const};
    const painted=restoreIslandPosition(g,saved);
    const next=moveIslandAxis(g,saved,painted,"y",-1,true);
    expect(next).toMatchObject({x:650,edgeX:"right",snapX:"right",edgeY:"top",y:58});
    expect(next).not.toHaveProperty("snapY");
  });
});

describe("keyboard navigation across occupied regions",()=>{
  const domain={left:8,right:700,top:58,bottom:600};
  const obstacle={left:300,right:500,top:200,bottom:300};
  const g=createIslandGeometry(domain,domain,200,100,undefined,undefined,[obstacle]);
  const above={x:300,y:92,edgeX:null,edgeY:null} as const;
  const below={...above,y:308};
  it("moves past the obstacle in either vertical direction, retaining the untouched axis",()=>{
    expect(moveIslandAxis(g,above,above,"y",1,false)).toEqual(below);
    expect(moveIslandAxis(g,below,below,"y",-1,false)).toEqual(above);
    expect(moveIslandAxis(g,below,below,"y",1,false)).toEqual({...below,y:324});
  });
  it("moves past the obstacle in either horizontal direction",()=>{
    const left={x:92,y:200,edgeX:null,edgeY:null} as const;
    const right={...left,x:508};
    expect(moveIslandAxis(g,left,left,"x",1,false)).toEqual(right);
    expect(moveIslandAxis(g,right,right,"x",-1,false)).toEqual(left);
  });
  it("chooses the nearest legal interval and stops at the actual boundary",()=>{
    const second={left:300,right:500,top:450,bottom:500};
    const multi=createIslandGeometry(domain,domain,200,100,undefined,undefined,[obstacle,second]);
    expect(moveIslandAxis(multi,above,above,"y",1,false)).toEqual(below);
    const blocked={...domain,bottom:250};
    const limited=createIslandGeometry(blocked,blocked,200,100,undefined,undefined,[obstacle]);
    expect(moveIslandAxis(limited,above,above,"y",1,false)).toEqual(above);
  });
  it("keeps the unmodified saved coordinate and affinity when constrained",()=>{
    const saved={...above,x:900,edgeX:"right" as const,snapX:"right" as const};
    const narrow={...domain,right:300};
    const constrained=createIslandGeometry(narrow,narrow,200,100,undefined,undefined,[obstacle]);
    expect(restoreIslandPosition(constrained,saved)).toMatchObject({x:300,y:92});
    const result=moveIslandAxis(constrained,saved,above,"y",1,false);
    expect(result).toEqual({...saved,y:308});
    expect(restoreIslandPosition(constrained,result)).toMatchObject({x:300,y:308});
  });
});
