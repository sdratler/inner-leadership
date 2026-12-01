import test from 'node:test';
import assert from 'node:assert/strict';
import {bridge, initialState, poll, provider, verifyLine} from './fishing-sms-worker.mjs';

const start=Date.UTC(2026,0,1);
const config={accountId:'fake-account',line:'+12025550100',mode:'google-messages',startAt:new Date(start).toISOString()};
const account={accountID:config.accountId,status:'connected',bridge:{type:'gmessages'},user:{id:'self',phoneNumber:config.line}};
const phone='+12025550101';
const event=(text,at,chatId='parent')=>({accountId:config.accountId,chatId,phone,eventId:'id-'+at,
  occurredAt:new Date(start+at).toISOString(),text,sortKey:String(at)});

function simulation(events, overrides={}) {
  const settings={...config,...overrides};
  const log={queries:[],incoming:[],send:[],finish:[],reserves:[]};
  const pending=new Map(),active=new Set(),stopped=new Set();
  const beeper={
    accounts:async()=>[{...account,bridge:{type:settings.mode==='google-messages'?'gmessages':'googlevoice'}}],
    messages:async(criteria)=>{
      log.queries.push(criteria);
      return events.filter(e=>{
        const t=Date.parse(e.occurredAt);
        return t>=criteria.from && t<=criteria.until && (criteria.chatId?e.chatId===criteria.chatId:e.text.toUpperCase().includes(criteria.query));
      }).toReversed();
    },
    send:async(chatId,text,peer)=>log.send.push({chatId,text,peer}),
  };
  async function post(action,input={}) {
    if(action==='active')return {items:[...active].map(chatId=>({accountId:settings.accountId,chatId,phone})),nextCursor:null};
    if(action==='ingest'){
      const e=input.event;
      log.incoming.push(e);
      const manual=settings.mode==='google-voice-manual';
      if(e.text==='STOP') {active.delete(e.chatId);stopped.add(e.chatId);}
      else if(e.text==='START') stopped.delete(e.chatId);
      else if(e.text==='HELP' && !stopped.has(e.chatId)) active.delete(e.chatId);
      else if(!manual && !stopped.has(e.chatId) && e.text==='FISHING') active.add(e.chatId);
      for(const [id,p] of pending)if(p.chatId===e.chatId)pending.delete(id);
      const acknowledgeHelp=e.text==='HELP' && !stopped.has(e.chatId);
      const replyId=(!manual && (active.has(e.chatId) || acknowledgeHelp))?e.eventId:null;
      if(replyId) pending.set(replyId,{accountId:e.accountId,chatId:e.chatId,phone:e.phone,text:'prompt '+replyId});
      return {active:active.has(e.chatId),replyId};
    }
    if(action==='reserve'){
      log.reserves.push(input.replyId);
      const value=pending.get(input.replyId) || null;
      pending.delete(input.replyId);
      return value;
    }
    if(action==='finish'){log.finish.push(input);return {};}
    assert.fail('Unexpected operation');
  }
  const state=initialState(settings);
  const args={config:settings,state,beeper,post,save:async()=>{},now:start+60_000};
  return {args,log,active,pending};
}

test('accepts the verified account and rejects wrong phone, provider, state or account',()=>{
  assert.equal(verifyLine(config,[account]),account);
  for(const wrong of [{...account,accountID:'other'},{...account,user:{id:'self',phoneNumber:phone}},
    {...account,bridge:{type:'whatsapp'}},{...account,status:'backfilling'}]){
    assert.throws(()=>verifyLine(config,[wrong]),/VERIFIED_SMS_LINE_UNAVAILABLE/);
  }
});

test('new opt-in, ordered answers, STOP, START and rejoin, with no history before consent or during suppression',async()=>{
  const {args,log}=simulation([event('private before joining',1),event('START',2,'stranger'),
    event('Fishing plans?',3,'stranger'),event('FISHING',4),event('YES',5),event('STOP',6),
    event('private after stop',7),event('START',8),event('FISHING',9),event('North',10)]);
  await poll(args);
  assert.deepEqual(log.incoming.filter(e=>e.chatId==='parent').map(e=>e.text),['FISHING','YES','STOP','START','FISHING','North']);
  assert.deepEqual(log.queries.filter(q=>q.chatId).map(q=>[q.chatId,q.from-start,q.until-start]),[['parent',4,6],['parent',9,60_000]]);
  assert.deepEqual(log.send,[{chatId:'parent',text:'prompt id-10',peer:phone}]);
  await poll({...args,now:start+61_000});
  assert.equal(log.incoming.filter(e=>e.chatId==='parent').length,6);
  assert.equal(log.send.length,1);
});

test('STOP cancels an unsent backlog and only a prior participant may send START',async()=>{
  const {args,log}=simulation([event('START',1,'unknown'),event('STOP',2,'other'),event('FISHING',3),
    event('YES',4),event('STOP',5),event('area',6)]);
  await poll(args);
  assert.deepEqual(log.incoming.filter(e=>e.chatId==='parent').map(e=>e.text),['FISHING','YES','STOP']);
  assert.deepEqual(log.send,[]);
  assert.ok(!log.queries.some(q=>q.chatId==='other'||q.chatId==='unknown'));
});

test('HELP pauses at the handoff in the same poll and defers to the CRM acknowledgment',async()=>{
  const {args,log}=simulation([event('HELP',1,'stranger'),event('can you help?',2,'other'),
    event('HELP',3),event('FISHING',4),event('YES',5),event('HELP',6),event('private note for owner',7)]);
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>e.text),['FISHING','YES','HELP']);
  assert.deepEqual(log.queries.filter(q=>q.chatId).map(q=>[q.chatId,q.from-start,q.until-start]),[['parent',4,6]]);
  assert.deepEqual(log.send,[{chatId:'parent',text:'prompt id-6',peer:phone}]);
  await poll({...args,now:start+61_000});
  assert.equal(log.send.length,1);
  assert.equal(log.incoming.length,3);
});

test('one exact HELP search covers completed families without reading their conversations',async()=>{
  const {args,log}=simulation([event('HELP',9),event('my private follow-up',10),event('HELP',11,'unknown')]);
  for(const chatId of ['parent','another-completed']){
    args.state.known.push({chatId,phone,firstAt:new Date(start+2).toISOString()});
  }
  await poll(args);
  assert.equal(log.queries.filter(q=>q.query==='HELP').length,1);
  assert.ok(log.queries.every(q=>!q.chatId));
  assert.deepEqual(log.incoming.map(e=>[e.chatId,e.text]),[['parent','HELP']]);
  assert.equal(log.send.length,1);
});

test('fresh FISHING resumes the automated questions without reading the intervening human exchange',async()=>{
  const {args,log}=simulation([event('FISHING',1),event('HELP',2),event('personal follow-up',3),event('FISHING',4),event('YES',5)]);
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>e.text),['FISHING','HELP','FISHING','YES']);
  assert.deepEqual(log.queries.filter(q=>q.chatId).map(q=>[q.from-start,q.until-start]),[[1,2],[4,60_000]]);
});

test('same-millisecond private texts are excluded unless Beeper proves they occur inside the enrollment window',async()=>{
  const first=event('FISHING',2), handoff={...event('HELP',5),sortKey:'opaque-A'};
  const {args,log}=simulation([
    {...event('private before consent',1),occurredAt:first.occurredAt}, first,
    {...event('YES',3),occurredAt:first.occurredAt}, handoff,
    {...event('private handoff message',6),occurredAt:handoff.occurredAt,sortKey:'opaque-B'},
  ]);
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>e.text),['FISHING','YES','HELP']);
});

test('HELP fails closed when a stale CRM leaves automated intake active',async()=>{
  const {args,log}=simulation([event('FISHING',1),event('HELP',2),event('after handoff',3)]);
  const post=args.post;
  args.post=async(action,fields)=>{
    const result=await post(action,fields);
    if(action==='ingest' && fields.event.text==='HELP') return {...result,active:true};
    return result;
  };
  await assert.rejects(poll(args),/FISHING_HANDOFF_NOT_PAUSED/);
  assert.equal(args.state.checkpoint,config.startAt);
  assert.deepEqual(log.incoming.map(e=>e.text),['FISHING','HELP']);
  assert.deepEqual(log.send,[]);
});

test('a replacement worker forwards a completed CRM participant’s exact STOP without reading that chat or binding it locally',async()=>{
  const {args,log}=simulation([event('STOP',1,'previous'),event('personal message',2,'previous')]);
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>[e.chatId,e.text]),[['previous','STOP']]);
  assert.ok(log.queries.every(q=>!q.chatId));
  assert.deepEqual(args.state.known,[]);
  assert.deepEqual(args.state.pending,[]);
  assert.deepEqual(log.send,[]);
});

test('replacement worker waits for a fresh opt-in before reading an active CRM conversation',async()=>{
  const {args,log,active}=simulation([event('private before rejoin',4),event('FISHING',5),event('YES',6)]);
  active.add('parent');
  await poll({...args,now:start+4});
  assert.deepEqual(log.incoming,[]);
  assert.ok(log.queries.every(q=>!q.chatId));
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>e.text),['FISHING','YES']);
  assert.ok(log.queries.filter(q=>q.chatId).every(q=>q.from>=start+5));
});

test('refuses an incomplete CRM reservation before sending',async()=>{
  const {args,log}=simulation([event('FISHING',1)]);
  const trusted=args.post;
  args.post=async(action,fields)=>{
    const result=await trusted(action,fields);
    if(action==='reserve')delete result.phone;
    return result;
  };
  await assert.rejects(poll(args),/RESERVATION_SCOPE_MISMATCH/);
  assert.deepEqual(log.send,[]);
});

test('replays across a long shutdown, retains encrypted-state markers, never retries uncertain sends',async()=>{
  const {args,log}=simulation([event('FISHING',5*86_400_000)]);
  let attempts=0;
  args.beeper.send=async()=>{attempts++;throw new Error('disconnected');};
  args.now=start+5*86_400_000+10;
  await poll(args);
  assert.equal(attempts,1);
  assert.deepEqual(log.finish,[{replyId:'id-432000000',outcome:'unknown'}]);
  await poll({...args,now:args.now+1000});
  assert.equal(attempts,1);
});

test('recovers a lost single-use reservation without sending twice or leaving a reserved row',async()=>{
  const {args,log}=simulation([event('FISHING',1)]);
  let serialized=JSON.stringify(args.state);
  args.save=async current=>{serialized=JSON.stringify(current);};
  const post=args.post;
  args.post=async(action,payload)=>{
    const result=await post(action,payload);
    if(action==='reserve')throw Error('simulated disconnect');
    return result;
  };
  await assert.rejects(poll(args),/disconnect/);
  await poll({...args,state:JSON.parse(serialized),post});
  assert.deepEqual(log.send,[]);
  assert.deepEqual(log.finish,[{replyId:'id-1',outcome:'unknown'}]);
});

test('Voice records only a direct new keyword inquiry and known controls without conversation reads or sends',async()=>{
  const {args,log}=simulation([event('FISHING',1),event('YES',2),event('STOP',3)],{mode:'google-voice-manual'});
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>e.text),['FISHING','STOP']);
  assert.ok(log.queries.every(q=>!q.chatId));
  assert.deepEqual(log.reserves,[]);
  assert.deepEqual(log.send,[]);
});

test('CRM active cursor cycles fail closed and leave the previous checkpoint', async()=>{
  const {args,log}=simulation([]);
  args.post=async()=>({items:[],nextCursor:'same'});
  await assert.rejects(poll(args),/ACTIVE_CURSOR_STALLED/);
  assert.equal(args.state.checkpoint,config.startAt);
  assert.deepEqual(log.send,[]);
});

function directChat({readOnly=false,cannotMessage=false}={}) {
  return {id:'parent',accountID:config.accountId,type:'single',isReadOnly:readOnly,
    participants:{hasMore:false,total:2,items:[{id:'self',isSelf:true},{id:'parent-id',phoneNumber:phone,cannotMessage}]}};
}

test('a direct incoming STOP reaches the CRM even if no reply can be sent to that chat or peer',async t=>{
  const {args,log}=simulation([]);
  args.beeper=provider(config,'test');
  t.mock.method(globalThis,'fetch',async(input)=>{
    const url=new URL(input);
    if(url.pathname==='/v1/accounts')return Response.json([account]);
    assert.equal(url.pathname,'/v1/messages/search');
    const items=url.searchParams.get('query')==='STOP'?[{id:'stop',chatID:'parent',accountID:config.accountId,
      senderID:'parent-id',timestamp:new Date(start+100).toISOString(),text:'STOP',sortKey:'100'}]:[];
    return Response.json({items,chats:{parent:directChat({readOnly:true,cannotMessage:true})},hasMore:false});
  });
  await poll(args);
  assert.deepEqual(log.incoming.map(e=>[e.chatId,e.phone,e.text]),[['parent',phone,'STOP']]);
  assert.deepEqual(log.reserves,[]);
});

test('neither a read-only chat nor an unreachable peer permits an outgoing send',async t=>{
  const destinations=[directChat({readOnly:true}),directChat({cannotMessage:true})];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    assert.notEqual(options.method,'POST');
    if(new URL(input).pathname==='/v1/accounts')return Response.json([account]);
    assert.equal(new URL(input).pathname,'/v1/chats/parent');
    return Response.json(destinations.shift());
  });
  const api=provider(config,'test');
  await api.accounts();
  for(let check=0;check<2;check++)await assert.rejects(api.send('parent','reply',phone),/BEEPER_SEND_UNAVAILABLE/);
  assert.deepEqual(destinations,[]);
});

test('Beeper exact keyword discovery paginates locally, checks peer/line and validates the destination immediately before a send',async t=>{
  const mockChat=directChat();
  const message=(id,extra={})=>({id,chatID:'parent',accountID:config.accountId,senderID:'parent-id',
    timestamp:new Date(start+1).toISOString(),text:'FISHING',sortKey:id,...extra});
  let sends=0,reads=0;
  const queries=[];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    const url=new URL(input);
    assert.equal(url.origin,'http://127.0.0.1:23373');
    assert.equal(options.headers.authorization,'Bearer test');
    if(url.pathname==='/v1/accounts')return Response.json([account]);
    if(url.pathname==='/v1/messages/search'){
      queries.push(url.searchParams);
      const older=url.searchParams.has('cursor');
      return Response.json({items:older?[message('second')]:[message('first'),message('phrase',{text:'go fishing now'}),
        message('owner',{senderID:'self'}),message('image',{attachments:[{}]})],chats:{parent:mockChat},hasMore:!older,oldestCursor:older?null:'older'});
    }
    if(url.pathname==='/v1/chats/parent'){
      reads++;
      return Response.json(reads===1?mockChat:{...mockChat,merge:{chatIDs:['other']}});
    }
    if(url.pathname==='/v1/chats/parent/messages'){sends++;return Response.json({chatID:'parent',pendingMessageID:'pending'});}
    assert.fail('Unexpected URL');
  });
  const api=provider(config,'test');
  await api.accounts();
  const events=await api.messages({query:'FISHING',from:start,until:start+2});
  assert.deepEqual(events.map(e=>e.eventId),['first','second']);
  assert.equal(queries[1].get('cursor'),'older');
  assert.equal(queries[1].get('direction'),'before');
  for(const q of queries) {
    assert.equal(q.get('accountIDs'),config.accountId);
    assert.equal(q.get('chatType'),'single');
    assert.equal(q.get('sender'),'others');
    assert.equal(q.get('limit'),'20');
  }
  await api.send('parent','Hello',phone);
  await assert.rejects(api.send('parent','Hello again',phone),/CHAT_BINDING_CHANGED/);
  assert.equal(sends,1);
});

test('Fishing bridge confines token and headers to its canonical HTTPS endpoint',async t=>{
  const secret='a'.repeat(43);
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'https://life-skills.bneineviimacademy.org/api/individual-trips/sms-bridge');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.authorization,'Bearer '+secret);
    assert.equal(opts.headers['x-fishing-sms-line'],config.line);
    assert.equal(opts.headers['x-fishing-sms-account'],config.accountId);
    assert.equal(opts.headers['x-fishing-sms-mode'],config.mode);
    return Response.json({ok:true,data:{recorded:true}});
  });
  assert.deepEqual(await bridge(config,secret)('finish',{replyId:'fixture',outcome:'unknown'}),{recorded:true});
});
