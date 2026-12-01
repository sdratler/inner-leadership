// Local API v5. Only the verified receiving account and exact keyword DMs may enter Fishing.
const BEEPER = 'http://127.0.0.1:23373';
const BRIDGE = 'https://life-skills.bneineviimacademy.org/api/individual-trips/sms-bridge';
const stops = new Set(['STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT','REVOKE','OPT OUT','OPTOUT']);
const keywords = new Set(['FISHING','START','HELP',...stops]);
const e164 = /^\+[1-9]\d{7,14}$/;
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
const requireValue = (valid, label) => {if (!valid) throw new Error(label);};
const word = text => text.trim().toUpperCase();
const iso = ms => new Date(ms).toISOString();
const seconds = 1000;

export function validateConfig(config) {
  requireValue(typeof config?.accountId==='string' && /^[\x21-\x7e]{1,180}$/.test(config.accountId) && e164.test(config.line) &&
    ['google-messages','google-voice-manual'].includes(config.mode) &&
    Number.isFinite(Date.parse(config.startAt)) && iso(Date.parse(config.startAt)) === config.startAt, 'INVALID_WORKER_CONFIGURATION');
  return {accountId:config.accountId, line:config.line, mode:config.mode, startAt:config.startAt};
}

export function smsMode(account) {
  const type = String(account?.bridge?.type || '').toLowerCase().replace(/[^a-z0-9]/g,'');
  if (type==='gmessages' || type==='googlemessages') return 'google-messages';
  if (type==='gvoice' || type==='googlevoice') return 'google-voice-manual';
  return null;
}

export function verifyLine(config, accounts) {
  const account = accounts.find(item => item.accountID === config.accountId);
  requireValue(account?.status === 'connected' && smsMode(account)===config.mode &&
    account.user?.phoneNumber === config.line && isId(account.user.id), 'VERIFIED_SMS_LINE_UNAVAILABLE');
  return account;
}

export async function getAccounts(bearer) {
  return json(BEEPER+'/v1/accounts',{headers:{authorization:'Bearer '+bearer}});
}

async function json(url, options) {
  const response = await fetch(url,{...options, redirect:'error', signal:AbortSignal.timeout(25*seconds)});
  requireValue(response.ok, 'HTTP_'+response.status);
  return response.json();
}

export function provider(config, bearer) {
  const headers = {authorization:'Bearer '+bearer};
  let ownId;
  function directPeer(chat, chatId) {
    if (!ownId || !chat || chat.id!==chatId || chat.accountID!==config.accountId || chat.type!=='single' ||
        chat.merge || chat.mergedIntoChatID) return null;
    const participants=chat.participants;
    if(participants?.hasMore!==false || !Array.isArray(participants.items)) return null;
    const peers=participants.items.filter(person=>person.id!==ownId && !person.isSelf && person.phoneNumber!==config.line);
    if(peers.length!==1 || !isId(peers[0].id) || peers[0].isNetworkBot || peers[0].isPending ||
        !e164.test(peers[0].phoneNumber)) return null;
    return peers[0];
  }
  return {
    async accounts() {
      const accounts=await getAccounts(bearer);
      ownId=verifyLine(config,accounts).user.id;
      return accounts;
    },
    async messages({query,chatId,from,until,eligibleHelp}) {
      requireValue((query && keywords.has(query)) || isId(chatId), 'UNSCOPED_MESSAGE_QUERY');
      requireValue(query!=='HELP' || (eligibleHelp instanceof Map && eligibleHelp.size>0),'UNSCOPED_HELP_QUERY');
      const params = new URLSearchParams({accountIDs:config.accountId, chatType:'single', sender:'others',
        dateAfter:iso(from-1), dateBefore:iso(until+1), excludeLowPriority:'false', includeMuted:'true', limit:'20'});
      if (query) params.set('query',query);
      if (chatId) params.set('chatIDs',chatId);
      const records = [], cursors = new Set();
      for (;;) {
        const page = await json(BEEPER+'/v1/messages/search?'+params,{headers});
        requireValue(Array.isArray(page.items) && typeof page.hasMore === 'boolean' && page.chats && typeof page.chats === 'object','INVALID_BEEPER_PAGE');
        for (const message of page.items) {
          requireValue(message.accountID === config.accountId && (!chatId || message.chatID === chatId), 'BEEPER_SCOPE_MISMATCH');
          const time=Date.parse(message.timestamp);
          requireValue(Number.isFinite(time) && time >= from && time <= until, 'BEEPER_DATE_SCOPE_MISMATCH');
          if(query==='HELP' && !(time>=eligibleHelp.get(message.chatID))) continue;
          if (query && (typeof message.text!=='string' || word(message.text)!==query)) continue;
          if (!isId(message.id) || !isId(message.chatID) || (message.type && message.type!=='TEXT') ||
              message.attachments?.length || message.isSender || message.isHidden || message.isDeleted ||
              message.editedTimestamp || typeof message.text!=='string') continue;
          const peer=directPeer(page.chats[message.chatID],message.chatID);
          if (!peer || peer.id!==message.senderID) continue;
          if (!message.text.trim() || message.text.length>4096) continue;
          records.push({accountId:config.accountId,chatId:message.chatID,eventId:message.id,phone:peer.phoneNumber,
            text:message.text,occurredAt:iso(time),sortKey:message.sortKey});
        }
        if (!page.hasMore) return records;
        requireValue(isId(page.oldestCursor) && !cursors.has(page.oldestCursor) && cursors.size < 4096,'BEEPER_CURSOR_STALLED');
        cursors.add(page.oldestCursor);params.set('direction','before');params.set('cursor',page.oldestCursor);
      }
    },
    async send(chatId,text,phone) {
      requireValue(config.mode==='google-messages' && isId(chatId) && typeof text==='string' && text.length>0 && e164.test(phone), 'UNVERIFIED_SEND');
      const endpoint=BEEPER+'/v1/chats/'+encodeURIComponent(chatId);
      const chat=await json(endpoint+'?maxParticipantCount=3',{headers});
      const peer=directPeer(chat,chatId);
      requireValue(peer?.phoneNumber===phone,'CHAT_BINDING_CHANGED');
      requireValue(!chat.isReadOnly && !peer.cannotMessage,'BEEPER_SEND_UNAVAILABLE');
      const sent=await json(endpoint+'/messages',{
        method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({text})});
      requireValue(sent.chatID===chatId && isId(sent.pendingMessageID),'BEEPER_SEND_UNCONFIRMED');
    }
  };
}

export function bridge(config, bearer) {
  requireValue(/^[A-Za-z0-9_-]{43}$/.test(bearer),'INVALID_BRIDGE_CREDENTIAL');
  return async(action,fields={})=>{
    const result=await json(BRIDGE,{method:'POST',headers:{authorization:'Bearer '+bearer,'content-type':'application/json',
      'x-fishing-sms-account':config.accountId,'x-fishing-sms-line':config.line,'x-fishing-sms-mode':config.mode},
      body:JSON.stringify({action,...fields})});
    requireValue(result.ok===true && Object.hasOwn(result,'data'),'INVALID_FISHING_RESPONSE');
    return result.data;
  };
}

export function initialState(config) {
  return {binding:validateConfig(config),checkpoint:config.startAt,known:[],seen:[],pending:[],finishes:[]};
}

function providerOrder(a,b) {
  if (/^\d+$/.test(a.sortKey) && /^\d+$/.test(b.sortKey)) {
    const x=BigInt(a.sortKey), y=BigInt(b.sortKey);
    if(x!==y) return x<y?-1:1;
  }
  return 0;
}

function sortEvents(a,b) {
  const order = Date.parse(a.occurredAt)-Date.parse(b.occurredAt) || providerOrder(a,b);
  if (order) return order;
  const priority = event => stops.has(word(event.text)) ? 2 : Number(word(event.text)==='HELP');
  const byPriority = priority(a)-priority(b);
  if (byPriority) return byPriority;
  return a.eventId.localeCompare(b.eventId);
}

function inboundPayload({accountId,chatId,eventId,phone,text,occurredAt}) {
  return {accountId,chatId,eventId,phone,text,occurredAt};
}

async function activeChats(post,config) {
  const chats=new Set(), cursors=new Set();
  let cursor;
  for (;;) {
    const page=await post('active',cursor?{cursor}:{});
    requireValue(Array.isArray(page.items),'INVALID_ACTIVE_PAGE');
    for(const item of page.items){
      requireValue(item.accountId===config.accountId && isId(item.chatId),'ACTIVE_SCOPE_MISMATCH');
      chats.add(item.chatId);
    }
    if(page.nextCursor===null) return chats;
    requireValue(isId(page.nextCursor)&&!cursors.has(page.nextCursor)&&cursors.size<4096,'ACTIVE_CURSOR_STALLED');
    cursor=page.nextCursor;cursors.add(cursor);
  }
}

// The high-water mark advances only after every matching page and CRM ingest succeeds.
// Replies are reserved only after all STOPs in that poll have been applied.
export async function poll({config,beeper,post,state,save,now=Date.now()}) {
  config=validateConfig(config);
  requireValue(JSON.stringify(state.binding)===JSON.stringify(config),'WORKER_BINDING_CHANGED');
  verifyLine(config,await beeper.accounts());
  const from=Math.max(Date.parse(config.startAt),Date.parse(state.checkpoint)-120*seconds);
  requireValue(Number.isFinite(from) && Number.isFinite(now) && now>=Date.parse(state.checkpoint),'WORKER_CLOCK_INVALID');
  const active=await activeChats(post,config);
  const known=new Map(state.known.map(item=>[item.chatId,item]));
  const seen = new Set(state.seen.map(item=>JSON.stringify([item.chatId,item.eventId])));
  const byChat=new Map();
  const add=event=>{const items=byChat.get(event.chatId)??new Map();items.set(event.eventId,event);byChat.set(event.chatId,items);};
  const helpSince=new Map(state.known.map(peer=>[peer.chatId,Date.parse(peer.firstAt)]));
  // Query only literal opt-in/out keywords on the selected account. Ignore unmatched conversations locally.
  for(const query of ['FISHING','START',...stops]){
    for(const event of await beeper.messages({query,from,until:now})){
      if(word(event.text)!==query) continue;
      add(event);
      if(query==='FISHING' && !known.has(event.chatId)){
        helpSince.set(event.chatId,Math.min(helpSince.get(event.chatId)??Infinity,Date.parse(event.occurredAt)));
      }
    }
  }
  // One keyword search covers enrolled families, including completed inquiries.
  // Discard unmatched chats and dates as each provider page arrives. Never open their histories.
  if(helpSince.size){
    for(const event of await beeper.messages({query:'HELP',eligibleHelp:helpSince,from,until:now})){
      if(word(event.text)==='HELP' && Date.parse(event.occurredAt)>=helpSince.get(event.chatId)) add(event);
    }
  }
  for(const chatId of active) if(!byChat.has(chatId)) byChat.set(chatId,new Map());
  let ingested=0, accepted=0;
  for(const [chatId,discovered] of byChat) {
    let subscribed=active.has(chatId);
    let knownPeer=known.get(chatId);
    let fetchedThrough = -Infinity;
    const handled=new Set();
    const addConversation=async floor=>{
      const lower = Math.max(from, floor);
      if (lower <= fetchedThrough || lower > now) return false;
      // Both a human handoff and an opt-out end automated collection at the parent's message.
      const stopAt = [...discovered.values()].filter(event=>stops.has(word(event.text)) || word(event.text)==='HELP')
        .map(event=>Date.parse(event.occurredAt)).filter(at=>at>=lower);
      const until = Math.min(now,...stopAt);
      for(const event of await beeper.messages({chatId,from:lower,until})) discovered.set(event.eventId,event);
      fetchedThrough = until;
      return true;
    };
    if(subscribed && knownPeer && config.mode==='google-messages') await addConversation(Date.parse(knownPeer.activeSince || knownPeer.firstAt));
    for(;;){
      const queue=[...discovered.values()].filter(e=>!handled.has(e.eventId)).sort(sortEvents);
      if(!queue.length)break;
      const boundaries=new Map();
      for(const control of discovered.values()){
        const keyword=word(control.text);
        if(keyword!=='FISHING' && keyword!=='HELP' && !stops.has(keyword)) continue;
        const at=control.occurredAt;
        if(!boundaries.has(at)) boundaries.set(at,[]);
        boundaries.get(at).push(control);
      }
      let reload=false;
      for(const event of queue){
        handled.add(event.eventId);
        const seenKey=JSON.stringify([chatId,event.eventId]);
        if(seen.has(seenKey)) continue;
        const keyword=word(event.text), isControl=keywords.has(keyword);
        if(!knownPeer && keyword!=='FISHING'){
          // Railway can recognize a previous opt-out/in after local replacement or reinstallation.
          // Unmatched controls create no inquiry. They never authorize a conversation read or send here.
          if(keyword==='START' || stops.has(keyword)){
            await post('ingest',{event:inboundPayload(event)});
            ingested++;
          }
          continue;
        }
        if(knownPeer && (event.phone!==knownPeer.phone || event.occurredAt<knownPeer.firstAt))continue;
        if(!isControl && (!subscribed || config.mode!=='google-messages'))continue;
        // The query timestamps are inclusive. A text at an exact boundary must be provably
        // inside the opted-in interval, including when it first appears on a later result page.
        if(!isControl && boundaries.get(event.occurredAt)?.some(control=>
          providerOrder(event,control)!==(word(control.text)==='FISHING'?1:-1))) continue;
        const result=await post('ingest',{event:inboundPayload(event)});
        requireValue(result && typeof result.active==='boolean' && (result.replyId===null || isId(result.replyId)),'INVALID_INGEST_RESULT');
        requireValue(keyword!=='HELP' || !result.active,'FISHING_HANDOFF_NOT_PAUSED');
        if(!knownPeer && keyword==='FISHING'){
          knownPeer={chatId,phone:event.phone,firstAt:event.occurredAt};known.set(chatId,knownPeer);state.known.push(knownPeer);
        }
        if (result.active && !subscribed) knownPeer.activeSince=event.occurredAt;
        subscribed=result.active;
        if(result.replyId && config.mode==='google-messages' && !state.pending.some(item=>item.replyId===result.replyId)) {
          state.pending.push({replyId:result.replyId,chatId,phone:event.phone});
        }
        seen.add(seenKey);
        state.seen.push({chatId,eventId:event.eventId,at:Date.parse(event.occurredAt)});
        await save(state);
        ingested++;
        if(subscribed && config.mode==='google-messages' && await addConversation(Date.parse(event.occurredAt))){
          reload=true;break;
        }
      }
      if(!reload)break;
    }
  }
  state.checkpoint=iso(now);
  state.seen=state.seen.filter(event=>event.at>=now-120*seconds);
  await save(state);
  for(const prior of [...state.finishes]){
    await post('finish',prior);
    state.finishes=state.finishes.filter(f=>f.replyId!==prior.replyId);
    await save(state);
  }
  if(config.mode!=='google-messages') return {ingested,accepted};
  for(const item of [...state.pending]){
    const {replyId,chatId,phone}=item;
    const previouslyAttempted=state.claiming===replyId;
    state.claiming=replyId;
    await save(state);
    const reservation=await post('reserve',{replyId});
    if(!reservation && previouslyAttempted){
      // A dropped reservation response might have consumed the right to send.
      // Finish only a reserved row. A superseded or never-reserved row is a benign conflict.
      try { await post('finish',{replyId,outcome:'unknown'}); }
      catch(error) { if(error.message!=='HTTP_409') throw error; }
    }
    state.claiming=null;
    state.pending=state.pending.filter(candidate=>candidate.replyId!==replyId);
    if(!reservation){await save(state);continue;}
    const receipt={replyId,outcome:'unknown'};
    state.finishes.push(receipt);await save(state);
    requireValue(reservation.accountId===config.accountId && reservation.chatId===chatId &&
      known.get(chatId)?.phone===phone && reservation.phone===phone &&
      typeof reservation.text==='string' && reservation.text.length>0 && reservation.text.length<=1600,'RESERVATION_SCOPE_MISMATCH');
    try{
      await beeper.send(chatId,reservation.text,phone);
      receipt.outcome='accepted';accepted++;
    }catch{/* No resend after an uncertain provider result. */}
    await save(state);
    await post('finish',receipt);
    state.finishes=state.finishes.filter(f=>f.replyId!==replyId);await save(state);
  }
  return {ingested,accepted};
}
