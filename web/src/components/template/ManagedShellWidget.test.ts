import {describe,it,expect} from "vitest";
import {widgetFacts} from "./ManagedShellWidget";
const snapshot={lastMessageAt:100,connected:true,latencyMs:20,loadHigh:false,clientVersion:"v2.3.0",serverVersion:"v2.4.0"};
describe("Managed Shell fact normalization",()=>{
  it("uses bounded existing host data with version and idle semantics",()=>{
    expect(widgetFacts(snapshot,701)).toEqual({connected:true,latencyMs:20,idleSeconds:601,loadHigh:false,
      hasServerVersion:true,updateAvailable:true});
    expect(widgetFacts({...snapshot,lastMessageAt:0,latencyMs:NaN,serverVersion:""},701)).toEqual({
      connected:true,latencyMs:0,idleSeconds:0,loadHigh:false,hasServerVersion:false,updateAvailable:false});
    expect(widgetFacts({...snapshot,lastMessageAt:800,latencyMs:1e12,serverVersion:"2.3.0"},701)).toMatchObject({
      latencyMs:1e9,idleSeconds:0,updateAvailable:false});
  });
});
