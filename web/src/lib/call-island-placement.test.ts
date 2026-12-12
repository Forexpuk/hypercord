import { describe, expect, it } from "vitest";
import { defaultIslandPosition, islandBounds, settleIslandPosition, parseFloatingPlacement, floatingPlacementKey } from "./call-island-placement";
const rect = (left: number, top: number, width: number, height: number) => ({left, top, width, height, right: left + width, bottom: top + height}) as DOMRect;
describe("RC9 active call island placement", () => {
  const b = islandBounds(rect(300, 10, 800, 700), rect(300, 10, 550, 630), 58, 640, 308, 42);
  it("uses the conversation column and excludes header, side panel and composer", () => {
    expect(b).toEqual({left:8,right:234,top:53,bottom:580});
    expect(defaultIslandPosition(b)).toEqual({x:121,y:53,edgeX:null,edgeY:"top"});
    expect(settleIslandPosition(b,{x:999,y:999,edgeX:null,edgeY:null})).toEqual({x:234,y:580,edgeX:null,edgeY:null});
  });
  it("snaps only within the reference 24px magnet and follows resized edges", () => {
    const p = settleIslandPosition(b,{x:214,y:558,edgeX:null,edgeY:null},true);
    expect(p).toEqual({x:234,y:580,edgeX:"right",edgeY:"bottom"});
    expect(settleIslandPosition({...b,right:100,bottom:300},p)).toEqual({x:100,y:300,edgeX:"right",edgeY:"bottom"});
    expect(settleIslandPosition(b,{x:100,y:200,edgeX:null,edgeY:null},true)).toEqual({x:100,y:200,edgeX:null,edgeY:null});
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
    expect(floatingPlacementKey("alice","island")).not.toBe(floatingPlacementKey("bob","island"));
  });
});
