"use client";
import {useCallback,useLayoutEffect,useRef} from "react";
import type {WidgetActivationHost} from "@/modules/widget-activation";

// User consent applies to the committed account/session and permission
// snapshot only. A scope transition retires even an in-flight activation.
export function useSignedWidgetHost(accountId:string,token:string,allowed:boolean,
  openOwnModule:WidgetActivationHost["openOwnModule"]) {
  const scope=useRef<{accountId:string;token:string;allowed:boolean}|null>(null);
  const subscribers=useRef(new Set<()=>void>());
  const open=useRef(openOwnModule);
  useLayoutEffect(()=>{open.current=openOwnModule;},[openOwnModule]);
  useLayoutEffect(()=>{
    const current={accountId,token,allowed};
    scope.current=current;
    const invalidate=()=>{
      for(const listener of [...subscribers.current]) {
        try{listener();}catch{console.error("Signed widget host notification failed");}
      }
    };
    const storageChanged=(event:StorageEvent)=>{
      if(event.key===null||event.key==="hc_local_client_plugins_v1:"+accountId) {
        // A completed external write must not retain old UI approval.
        scope.current=null;
        invalidate();
        // Existing handles captured the prior scope; a fresh explicit review
        // may be attempted, subject to the registry snapshot checks.
        scope.current={accountId,token,allowed};
      }
    };
    window.addEventListener("storage",storageChanged);
    return ()=>{
      scope.current=null;
      window.removeEventListener("storage",storageChanged);
      invalidate();
      subscribers.current.clear();
    };
  },[accountId,token,allowed]);
  return useCallback(():WidgetActivationHost=>{
    const current=scope.current;
    const isAllowed=()=>Boolean(current?.allowed&&scope.current===current);
    return {
      isAllowed,
      subscribe(listener){
        if(!isAllowed())return ()=>{};
        subscribers.current.add(listener);
        return ()=>{subscribers.current.delete(listener);};
      },
      openOwnModule(mod,bindingId){if(isAllowed())open.current(mod,bindingId);},
    };
  },[]);
}
