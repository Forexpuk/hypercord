"use client";

import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {useCoreMessages} from "@/lib/localization/core-message-context";
import {formatCoreMessage} from "@/lib/localization/core-messages";
import {loadEmojiCatalog,searchEmoji,type EmojiEntry} from "@/lib/emoji/catalog";
import {StudioDialog} from "./TemplateDialogs";
import {TIcon} from "./TemplateIcons";

const HEIGHT=36,OVERSCAN=2;

function EmojiContent({reaction,selected,onSelect,onClose}:{
  reaction:boolean; selected?:ReadonlySet<string>; onSelect:(emoji:string)=>void; onClose:()=>void;
}){
  const t=useCoreMessages();
  const [catalog,setCatalog]=useState<readonly EmojiEntry[]|null>(null);
  const [error,setError]=useState(false),[attempt,setAttempt]=useState(0);
  const [query,setQuery]=useState(""),[scroll,setScroll]=useState(0),[height,setHeight]=useState(260);
  const [active,setActive]=useState(0),[columns,setColumns]=useState(7);
  const pitch=reaction?40:38,origin=reaction?9:0;
  const columnsRef=useRef(7),pendingScroll=useRef<number|null>(null);
  const input=useRef<HTMLInputElement>(null),body=useRef<HTMLDivElement>(null),grid=useRef<HTMLDivElement>(null);
  const pendingFocus=useRef<number|null>(null);
  const items=useMemo(()=>searchEmoji(catalog??[],query,reaction),[catalog,query,reaction]);
  useEffect(()=>{
    let alive=true;
    setError(false);
    void loadEmojiCatalog().then(value=>{if(alive)setCatalog(value);},()=>{if(alive)setError(true);});
    return ()=>{alive=false;};
  },[attempt]);
  useLayoutEffect(()=>{
    const el=body.current;
    if(!el)return;
    const update=()=>{
      if(el.clientHeight<=0)return;
      setHeight(el.clientHeight);
      const css=getComputedStyle(el);
      const width=el.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);
      const next=reaction?Math.max(1,Math.floor((width+4)/40)):7;
      const prev=columnsRef.current;
      if(next===prev)return;
      const focused=grid.current?.contains(document.activeElement)?Number((document.activeElement as HTMLElement).dataset.emojiIndex):-1;
      const anchor=focused>=0?focused:Math.floor(Math.max(0,el.scrollTop-origin)/pitch)*prev;
      const top=anchor===0&&el.scrollTop<=origin?0:origin+Math.floor(anchor/next)*pitch;
      columnsRef.current=next;pendingScroll.current=top;
      if(focused>=0){pendingFocus.current=focused;setActive(focused);}
      setColumns(next);setScroll(top);
    };
    update();
    const observer=typeof ResizeObserver==="undefined"?null:new ResizeObserver(update);
    observer?.observe(el);
    window.addEventListener("resize",update);
    return ()=>{observer?.disconnect();window.removeEventListener("resize",update);};
  },[reaction,pitch,origin]);
  const rows=Math.ceil(items.length/columns);
  const firstRow=Math.min(rows,Math.max(0,Math.floor(Math.max(0,scroll-origin)/pitch)-OVERSCAN));
  const lastRow=Math.min(rows,Math.ceil(Math.max(0,scroll+height-origin)/pitch)+OVERSCAN);
  const first=firstRow*columns,last=Math.min(items.length,lastRow*columns);
  const focusable=active>=first&&active<last?active:first;
  useLayoutEffect(()=>{
    if(pendingScroll.current!==null&&body.current){
      body.current.scrollTop=pendingScroll.current;
      pendingScroll.current=null;
      setScroll(body.current.scrollTop);
    }
    const i=pendingFocus.current;
    if(i!==null&&i>=first&&i<last){
      pendingFocus.current=null;
      grid.current?.querySelector<HTMLButtonElement>(`[data-emoji-index="${i}"]`)?.focus({preventScroll:true});
    }
  },[first,last,active,columns]);
  // Moving the viewport with a wheel must not leave focus on a removed row.
  const focusIndex=(requested:number)=>{
    if(!items.length||!body.current)return;
    const i=Math.max(0,Math.min(items.length-1,requested));
    const el=body.current,y=origin+Math.floor(i/columns)*pitch;
    if(y<el.scrollTop)el.scrollTop=y;
    else if(y+HEIGHT>el.scrollTop+el.clientHeight)el.scrollTop=y+HEIGHT-el.clientHeight;
    pendingFocus.current=i;
    setActive(i);setScroll(el.scrollTop);
    const target=grid.current?.querySelector<HTMLButtonElement>(`[data-emoji-index="${i}"]`);
    if(target){pendingFocus.current=null;target.focus({preventScroll:true});}
  };
  const id=reaction?"reaction-emoji-query":"emoji-query";
  return <section className="modal">
    <header className="modal-head">
      <div className="modal-heading"><div>
        <h3 id={reaction?"reaction-emoji-title":"emoji-title"}>{t(reaction?"workspace.context.reactions":"workspace.composer.emoji")}</h3>
        {reaction&&<p>{t("dialogs.emoji.reactionDescription")}</p>}
      </div></div>
      <button type="button" className="x" aria-label={t("dialogs.gif.dismiss")} onClick={onClose}><TIcon id="studio-x"/></button>
    </header>
    <label className="pattern picker-search"><TIcon id="search"/>
      <input id={id} ref={input} type="search" value={query} aria-label={t("dialogs.emoji.search")} placeholder={t("dialogs.emoji.search")}
        onChange={event=>{
          setQuery(event.target.value);setActive(0);setScroll(0);pendingFocus.current=null;
          if(body.current)body.current.scrollTop=0;
        }}
        onKeyDown={event=>{if(event.key==="ArrowDown"&&items.length&&!event.nativeEvent.isComposing){event.preventDefault();focusIndex(focusable);}}}/>
    </label>
    <div className="modal-body emoji-viewport" ref={body} aria-busy={!catalog&&!error}
      onScroll={event=>{
        const el=event.currentTarget,next=el.scrollTop;
        const lo=Math.max(0,Math.floor(Math.max(0,next-origin)/pitch)-OVERSCAN)*columns;
        const hi=(Math.ceil(Math.max(0,next+el.clientHeight-origin)/pitch)+OVERSCAN)*columns;
        const focused=grid.current?.contains(document.activeElement)?Number((document.activeElement as HTMLElement).dataset.emojiIndex):-1;
        if(focused>=0&&(focused<lo||focused>=hi))input.current?.focus({preventScroll:true});
        setScroll(next);
      }}>
      {error?<div className="picker-empty" role="alert">{t("dialogs.emoji.error")} <button type="button" className="secondary" onClick={()=>setAttempt(n=>n+1)}>{t("dialogs.emoji.retry")}</button></div>:
        !catalog?<p className="picker-empty" role="status">{t("dialogs.gif.loading")}</p>:
        !items.length?<p className="picker-empty" role="status">{t("dialogs.emoji.empty")}</p>:
        <div ref={grid} id={reaction?"reaction-grid":"emoji-grid"} className={reaction?"picker-grid reaction-grid":"picker-grid"} role="group"
          aria-label={t(reaction?"workspace.context.reactions":"workspace.composer.emoji")}
          data-total={items.length} style={{gridTemplateColumns:`repeat(${columns},minmax(0,1fr))`,paddingBlockStart:firstRow*pitch,paddingBlockEnd:(rows-lastRow)*pitch}}
          onKeyDown={event=>{
            if(event.nativeEvent.isComposing)return;
            const i=Number((event.target as HTMLElement).dataset.emojiIndex);
            if(!Number.isInteger(i))return;
            const delta:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns,
              PageUp:-columns*Math.max(1,Math.floor(height/pitch)),PageDown:columns*Math.max(1,Math.floor(height/pitch))};
            if(event.key!=="Home"&&event.key!=="End"&&delta[event.key]===undefined)return;
            event.preventDefault();
            focusIndex(event.key==="Home"?0:event.key==="End"?items.length-1:i+delta[event.key]);
          }}>
          {items.slice(first,last).map((e,offset)=>{
            const i=first+offset;
            return <button key={e.emoji} type="button" data-emoji-index={i} tabIndex={i===focusable?0:-1}
              title={e.name} aria-label={e.name} aria-pressed={reaction?Boolean(selected?.has(e.emoji)):undefined}
              onFocus={()=>setActive(i)} onClick={()=>onSelect(e.emoji)}>{e.emoji}</button>;
          })}
        </div>}
    </div>
    {reaction&&<footer className="modal-foot">
      <p role="status" id="reaction-count">{catalog?formatCoreMessage(t,"dialogs.emoji.count",{count:items.length}):""}</p>
      <div className="actions"><button type="button" className="secondary" onClick={onClose}>{t("dialogs.gif.dismiss")}</button></div>
    </footer>}
  </section>;
}

export function TemplateEmojiDialog({open,reaction=false,selected,onSelect,onClose,restoreFocus}:{
  open:boolean;reaction?:boolean;selected?:ReadonlySet<string>;onSelect:(emoji:string)=>void;onClose:()=>void;restoreFocus:()=>void;
}){
  return <StudioDialog id={reaction?"reaction-emoji-dialog":"emoji-dialog"} open={open} onClose={onClose}
    picker anchorId={reaction?undefined:"emoji-button"} initialFocus={reaction?"#reaction-emoji-query":"#emoji-query"}
    labelledBy={reaction?"reaction-emoji-title":"emoji-title"} restoreFocus={restoreFocus}>
    <EmojiContent reaction={reaction} selected={selected} onSelect={onSelect} onClose={onClose}/>
  </StudioDialog>;
}
