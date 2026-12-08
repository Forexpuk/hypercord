"use client";
import React,{useEffect,useState} from "react";
import type {ModuleWidgetSnapshot} from "@/modules/contracts";
import type {WidgetPresentationView} from "@/modules/widget-presentation-session";
import type {PresentationFacts} from "@/modules/widget-presentation";
import {ManagedWidgetPresentation} from "@/modules/ManagedWidgetPresentation";
import {normalizeVersionStr,isServerVersionNewer} from "@/module-sdk/version-display";

const bounded=(value:number)=>Number.isFinite(value)?Math.min(1_000_000_000,Math.max(0,value)):0;
export function widgetFacts(snapshot:ModuleWidgetSnapshot,now:number):PresentationFacts {
  return {
    connected:snapshot.connected,
    latencyMs:bounded(snapshot.latencyMs),
    idleSeconds:snapshot.lastMessageAt>0?bounded(now-snapshot.lastMessageAt):0,
    loadHigh:snapshot.loadHigh,
    hasServerVersion:Boolean(normalizeVersionStr(snapshot.serverVersion)),
    updateAvailable:isServerVersionNewer(snapshot.serverVersion,snapshot.clientVersion),
  };
}
export function ManagedShellWidget({session,label,moduleId,snapshot,mobile=false}:{
  session:WidgetPresentationView;label:string;moduleId:string;snapshot:ModuleWidgetSnapshot;mobile?:boolean;
}){
  const [now,setNow]=useState(()=>Math.floor(Date.now()/1000));
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Math.floor(Date.now()/1000)),5000);
    return ()=>clearInterval(timer);
  },[]);
  return <ManagedWidgetPresentation session={session} label={label} facts={widgetFacts(snapshot,now)}
    moduleId={moduleId} mobile={mobile}/>;
}
