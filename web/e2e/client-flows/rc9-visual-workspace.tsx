import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { ADMIN_SESSION, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { useTypingIndicator } from "../../src/hooks/useTypingIndicator";
import type { ChatMessage, Member } from "../../src/lib/chat-types";
import type { Channel, VoiceParticipant } from "../../src/lib/app-types";

export async function mountRC9VisualWorkspace(withPins = false) {
  const host = document.createElement("section"), style = document.createElement("style");
  host.id = "rc9-visual-workspace";
  host.style.cssText = "position:fixed;inset:0;overflow:hidden";
  const css = await fetch("/signed-widget-test-theme.css");
  if (!css.ok) throw Error("Missing actual stylesheet");
  style.textContent = await css.text();
  document.head.appendChild(style); document.body.appendChild(host);
  localStorage.setItem("hc_template_ui_prefs_v2", JSON.stringify({layout:"team"}));
  const names = ["forex","nexxrt","tester","atlas_01","sable_01","vector_01","echofox_01","brass_01","rune_01","pixel_02","cedar_02","kestrel_02","flux_02","nova_03","north_03"];
  const members: Member[] = names.map((name,i)=>({
    user_id:i===0?ADMIN_SESSION.userId:"visual-"+i,username:name,display_name:name,
    role:i===0?"admin":"member",identity_pubkey:"fixture",online:i<11,
    status_text:"",status_color:"#22c55e",online_device_ids:i<11?["visual-"+i]:[],
  }));
  const channels: Channel[] = [
    ...["общий","TO DO","Важное","Actual Build","Обновления интерфейса и заметки к следующему релизу"].map((name,i)=>({channel_id:i===0?"general":"channel-"+i,name,kind:"text" as const})),
    ...["Гостиная","Рабочая","Тихая"].map((name,i)=>({channel_id:"voice-"+i,name,kind:"voice" as const})),
    ...["visual-1","visual-2"].map((id,i)=>({channel_id:"dm-"+i,name:"dm",kind:"dm" as const,allowed_users:[ADMIN_SESSION.userId,id]})),
  ];
  const sample = ["Проверил новую ленту на свежей сборке. Первый проход без ошибок.","Кто ещё может посмотреть выгрузку логов на узком окне?","По задаче про контраст текста добавил замечание в список.","На мобильном навигацию ещё не проверял.","Предлагаю проверить приглашения до обсуждения релиза.","Сверил карточку файла с прошлой версией. По поведению без изменений."];
  const messages: ChatMessage[] = Array.from({length:42},(_,i)=>({
    message_id:"visual-message-"+i,channel_id:"general",sender_user_id:members[3+Math.floor(i/2)%12].user_id,
    sender_device_id:"visual",seq:i+1,key_epoch:1,created_at:1700000000+i*30,
    text:sample[i%sample.length],delivery_status:"sent" as const,
    ...(withPins && i%3===0 ? {pinned:true}:{}),
  }));
  const dmMessages: ChatMessage[] = [0,1].map(i=>({...messages[0],message_id:"visual-dm-"+i,channel_id:"dm-"+i,sender_user_id:"visual-"+(i+1),text:i===0?"Чек-лист.txt":"Отчёт прогона.txt"}));
  const voicePeople: VoiceParticipant[] = [members[1],members[2],members[0],...members.slice(3,8)].map((m,i)=>({
    user_id:m.user_id,device_id:"visual-device-"+i,muted:i===1,deafened:i===1,speaking:i===0,
    cam_on:false,screen_on:i===1,joined_at:i,
  }));
  const props = makeWorkspaceProps({session:{...ADMIN_SESSION,username:"forex"},members,channels,cachedMessages:[...messages,...dmMessages],soundpadEnabled:true});
  const root = createRoot(host);
  let dispatchTyping: (channel: string, user: string, active: boolean) => void = () => {};
  let select: (channel: string) => void = () => {};
  let setVoiceCount: (count: number) => void = () => {};
  let acknowledgePin: (id: string, pinned: boolean) => void = () => {};
  const actions: string[] = [];
  function Fixture() {
    const [active,setActive]=useState("general");
    const [visibleMessages,setVisibleMessages]=useState(messages);
    acknowledgePin=(id,pinned)=>setVisibleMessages(old=>old.map(m=>m.message_id===id?{...m,pinned}:m));
    const typing = useTypingIndicator();
    const [voiceCount, updateVoiceCount] = useState(8);
    setVoiceCount = updateVoiceCount;
    dispatchTyping = typing.handleIncomingTyping;
    select = setActive;
    return <CoreMessageProvider value={createCoreMessageLookup("ru",{ru:LEGACY_RUSSIAN})}>
      <TemplateWorkspace {...props} activeChannelId={active} messages={active==="general"?visibleMessages:dmMessages.filter(m=>m.channel_id===active)}
        onPinMessage={(id,pinned)=>actions.push("pin:"+id+":"+pinned)}
        typingUserIds={typing.getActiveTypingUserIds(active,ADMIN_SESSION.userId)}
        voiceRooms={{"voice-0":voicePeople.slice(0,voiceCount)}}
        onJoinVoiceChannel={id=>actions.push("join:"+id)}
        onStartP2PCall={(id,video)=>actions.push("call:"+id+":"+video)}
        onSelectChannel={id=>{actions.push("select:"+id);setActive(id);}}
        onOpenOrCreateDM={async id=>{actions.push("create:"+id);}}/>
    </CoreMessageProvider>;
  }
  root.render(<Fixture/>);
  return { typing: (channel: string, user: string, active: boolean) => dispatchTyping(channel,user,active),
    select: (channel: string) => select(channel), voiceCount: (count:number)=>setVoiceCount(count), acknowledgePin: (id:string,pinned:boolean)=>acknowledgePin(id,pinned), actions };
}
