import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { sessionViewOf } from '@switchboard/core';
import { AppServerError, CodexConversationAdapter } from '@switchboard/codex';
import type { AppServer, AppServerRunner, Json } from '@switchboard/codex';
import { SUPERSEDED } from '@switchboard/conversation';
import type { Reservation } from '@switchboard/conversation';
import { Activity } from '../../activity.js';
import { sessionView } from '../conversation.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { PageScopes } from '../../access/pageScopes.js';
import { item, session, snapshot } from '../../test/viewFixtures.js';
import { SERVICE_PROVIDERS } from '../../test/helpers.js';
import { answerVia, commandsVia, contextDetailsVia, declaredAnswers, sendVia } from './sessionRouteCalls.js';
import { migrated } from '../../test/migrated.js';
import { claudeService, questionsOf } from '../../test/claudeService.js';
import { threadRecord } from '@switchboard/codex';
import { hubOf } from './conversationFixtures.js';

const recorded = JSON.parse(readFileSync(new URL('../../../../codex/src/test/fixtures/app-server.json', import.meta.url), 'utf8')) as { user: Json; reply: Json; question: Json };
const closes: Array<() => void> = [];
afterEach(() => closes.splice(0).forEach(close => close()));

function setup(resume?: (sessionId: string) => Promise<string | null>, reserve: () => Promise<Reservation> = async () => ({ current: () => true, release: () => {} })) {
  const store = migrated.open(); let id=0; let keys=0; let now=1_000;
  const first = item(1,{sessions:[session({provider:'codex',providerRecord:threadRecord(null),nativeSessionId:'thread-1',shortId:'thread-1',launchId:'launch-1'})]});
  const second = item(2,{sessions:[session({id:'s2',workItemId:2,provider:'codex',providerRecord:threadRecord(null),nativeSessionId:'thread-2',shortId:'thread-2',launchId:'launch-2',cwd:'D:/other'})]});
  for (const one of [first,second]) {
    store.work.insertTicket(one.ticket as never); store.work.insertWorkItem({ticketId:one.ticketId,playbook:null,status:'running',createdAt:1_000} as never); store.sessions.insertSession(one.sessions[0]!);
  }
  const scopes=new PageScopes({store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) },newKey:()=>`key-${++keys}`});
  scopes.update(snapshot([first,second]));
  const key=scopes.openPage();
  const other=scopes.openPage();
  scopes.select(key,1);
  scopes.select(other,2);
  let receive=(_event:Json):void=>{};
  const appServer={generation:1,listen:(listener:(event:Json)=>void)=>{receive=listener;return ()=>{};},request:vi.fn(async()=>({data:[]})),respond:vi.fn(async()=>{})};
  let turns:Json[]=[];
  let start:Json|null={model:null,approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'};
  let windows:Json[]=[];
  const runner={usageWindows:()=>windows,startSettings:()=>start,subscription:()=>0,configure:vi.fn(async()=>{}),restoreInstructions:vi.fn(async()=>{}),follow:vi.fn(async(_session:{id:string}):Promise<Json>=>({status:{type:'idle'}})),history:vi.fn(async(threadId:string)=>threadId==='thread-1'?turns:[]),send:vi.fn(async()=>{})};
  const frames:Json[]=[];const others:Json[]=[];const titles:string[]=[];let adapter:CodexConversationAdapter;
  const hub=hubOf(scopes,()=>now);
  const questions=questionsOf({store,pageScopes:scopes,hub,providerView:(session)=>sessionViewOf(BUILT_IN_PROVIDERS,session),tracked:()=>true,now:()=>now});
  const service=declaredAnswers(claudeService({ providers: () => SERVICE_PROVIDERS, providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),activity:new Activity(),store,pageScopes:scopes,hub,questions,projectsDir:'/unused',claudeConfig:'/unused',screen:async()=>{throw new Error('Codex must not read a screen');},input:{reserve,write:async()=>{throw new Error('Codex must not type');},cannotType:()=> 'holder unavailable'},tracked:()=>true,now:()=>now,newId:()=>String(++id),log:()=>{},...(resume===undefined?{}:{resume}),adapters:(_changed,sink)=>new Map([['codex',adapter=new CodexConversationAdapter({store,sessionByNativeId:(id)=>store.sessions.sessionByNativeId(id,'codex'),sink,appServer:appServer as unknown as AppServer,runner:runner as unknown as AppServerRunner,now:()=>now,log:()=>{},requestsChanged:()=>service.sessionsChanged(),providerTitle:(_id,title)=>titles.push(title)})]])}));
  hub.open(key,frame=>frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));
  hub.open(other,frame=>others.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));
  closes.push(()=>{questions.stop();service.stop();store.close();});
  const body={pageKey:key,scopeGen:scopes.scope(key)!.scopeGen,sessionId:'s1',launch:'launch-1',opId:'op-1',text:'hello'};
  return {store,service,hub,scopes,adapter:()=>adapter,appServer,runner,key,other,body,frames,others,titles,emit:(event:Json)=>receive(event),turns:(value:Json[])=>{turns=value;},windows:(value:Json[])=>{windows=value;},advance:(ms=6_000)=>{now+=ms;},start:(value:Json|null)=>{start=value;}};
}

describe('Codex conversation adapter and shared service',()=>{
  it('reads no history of an ended Codex session that was not an app-server thread when a page opens it',()=>{
    const p=setup();
    p.store.sessions.updateSession('s2',{providerRecord:null,state:'ended',endedAt:1_000});
    const hello:Json[]=[];
    p.hub.open(p.other,frame=>hello.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));
    expect(hello[0]).toMatchObject({type:'hello',sessions:[{id:'s2',conversation:'none'}],items:[]});
    expect(p.runner.history).not.toHaveBeenCalled();
    expect(p.appServer.request).not.toHaveBeenCalled();
  });
  it('forwards a native thread name update',()=>{
    const p=setup();
    p.emit({method:'thread/name/updated',params:{threadId:'thread-1',threadName:'Investigate startup failure'}});
    expect(p.titles).toEqual(['Investigate startup failure']);
  });
  it('resumes an ended thread before sending a message typed to it, under its new launch, and gives the message back when it cannot',async()=>{
    let refuse:string|null=null;
    const resume=vi.fn(async(sessionId:string)=>{if(refuse===null)p.store.sessions.updateSession(sessionId,{state:'idle',endedAt:null,released:false,launchId:'launch-2'});return refuse;});
    const p=setup(resume);await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000,released:true});
    expect(sessionView(p.store.sessions.session('s1')!, sessionViewOf(BUILT_IN_PROVIDERS, p.store.sessions.session('s1')!),true,true)).toMatchObject({conversation:'full',reason:null,state:'ended'});
    const result=await sendVia(p.service, p.body);expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',id,'hello',[],undefined,expect.any(Function)));
    expect(resume).toHaveBeenCalledWith('s1');
    expect(p.store.conversations.message(id)?.delivery).toBe('sent');

    p.store.sessions.updateSession('s1',{state:'ended',endedAt:2_000,released:true});refuse='A newer session of this work item started; this one cannot resume.';
    const refused=await sendVia(p.service, {...p.body,launch:'launch-2',opId:'op-2'});
    const gone=(refused.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(gone)).toBeNull());
    expect(p.frames.some(f=>f['type']==='message'&&(f['message'] as Json)['id']===gone&&(f['message'] as Json)['delivery']==='not-sent'&&(f['message'] as Json)['error']===refuse)).toBe(true);
    expect(p.runner.send).toHaveBeenCalledTimes(1);
    // A session that never got a thread ID has nothing to resume.
    expect(sessionView({...p.store.sessions.session('s1')!,nativeSessionId:null}, sessionViewOf(BUILT_IN_PROVIDERS, {...p.store.sessions.session('s1')!,nativeSessionId:null}),true,true)).toMatchObject({conversation:'none',reason:'The session never started.'});
  });
  it('resumes an ended thread whose last follow failed, rather than refusing with that failure',async()=>{
    const resume=vi.fn(async(sessionId:string)=>{p.store.sessions.updateSession(sessionId,{state:'idle',endedAt:null,released:false,launchId:'launch-2'});return null;});
    const p=setup(resume);
    p.runner.follow.mockRejectedValueOnce(new Error('daemon gone'));
    await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toContain('daemon gone');
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000,released:true});
    expect((await sendVia(p.service, p.body)).status).toBe(200);
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledTimes(1));
    expect(resume).toHaveBeenCalledWith('s1');
  });
  it('reads a thread before its first user message as an empty conversation, never as unavailable, and shows its messages once Codex has them',async()=>{
    const p=setup();
    // A thread started elsewhere cannot be resumed before its first turn (mechanics M108).
    p.runner.follow.mockRejectedValueOnce(new AppServerError('thread/resume failed: no rollout found for thread id thread-1',true));
    await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    expect(p.store.conversations.conversation('s1',null,10).items).toEqual([]);
    expect(JSON.stringify(p.frames)).not.toContain('Codex conversation unavailable');
    // Polling goes on, and the thread's first turn shows once it is there.
    p.turns([{items:[(recorded.user['params'] as Json)['item'],(recorded.reply['params'] as Json)['item']]}]);
    p.advance();await p.service.poll();
    expect(p.store.conversations.conversation('s1',null,10).items.map(i=>i.type)).toEqual(['message','reply']);
    // Any other failure still says the conversation is unavailable.
    p.runner.follow.mockRejectedValueOnce(new AppServerError('Codex refused the request.',true));
    ++p.appServer.generation;p.advance();await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toContain('Codex conversation unavailable');
  });
  it("reads a new thread whose rollout Codex has not written yet as not read yet, never as unavailable, and reads it again at the next poll",async()=>{
    const p=setup();
    const rollout='/home/ada/.codex/sessions/2026/12/07/rollout-2026-12-07T10-00-00-thread-1.jsonl';
    // Codex's refusal of a read a few milliseconds after the thread's first turn started (live check, 2026-12-07).
    const refusal=new AppServerError(`failed to read thread: thread-store internal error: failed to read session metadata ${rollout}: rollout at ${rollout} is empty`,true);
    let refusals=1;
    p.runner.follow.mockImplementation(async(session)=>{if(session.id==='s1'&&refusals>0){refusals--;throw refusal;}return {status:{type:'idle'}};});
    const reads=()=>p.runner.follow.mock.calls.filter(([one])=>one.id==='s1').length;
    p.turns([{items:[(recorded.user['params'] as Json)['item'],(recorded.reply['params'] as Json)['item']]}]);
    await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    expect(JSON.stringify(p.frames)).not.toContain('Codex conversation unavailable');
    // The next poll, with no time passed, reads the thread once Codex has written its rollout.
    await p.service.poll();
    expect(reads()).toBe(2);
    expect(p.store.conversations.conversation('s1',null,10).items.map(i=>i.type)).toEqual(['message','reply']);
    // A rollout still empty 3 seconds (architecture.md, Codex lifetime) after the first refusal says the conversation is unavailable.
    refusals=3;
    ++p.appServer.generation;p.advance();await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    p.advance(2_999);await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    p.advance(1);await p.service.poll();
    expect(reads()).toBe(5);
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toContain('Codex conversation unavailable: Error: failed to read thread');
  });
  it('refuses a message to an ended thread when the server cannot resume it',async()=>{
    const p=setup();await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000,released:true});
    const id=((await sendVia(p.service, p.body)).body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(p.runner.send).not.toHaveBeenCalled();
  });
  it('buffers a live reply until older history is imported, so it answers the right message',async()=>{
    const p=setup();
    p.runner.history.mockImplementationOnce(async()=>{p.emit(recorded.reply);return [{items:[(recorded.user['params'] as Json)['item']]}];});
    await p.service.poll();
    const ordered=p.store.conversations.conversation('s1',null,100).items;
    expect(ordered.map(i=>i.type)).toEqual(['message','reply']);
    expect(p.store.conversations.latestReplies('s1',10)[0]?.answers).toBe(ordered[0]!.id);
  });
  it('holds back a turn end while a thread is not followed or live items wait, and catches up on request (PRD R103)',async()=>{
    const p=setup();
    const s1=()=>p.store.sessions.session('s1')!;
    expect(p.adapter().pending(s1())).toBe(true);
    expect(p.service.catchUp('s1')).not.toBeNull();
    await p.service.catchUp('s1');
    expect(p.adapter().pending(s1())).toBe(false);
    expect(p.service.catchUp('s1')).toBeNull();
    expect(p.service.catchUp('forged')).toBeNull();
    // A new subscription holds it back again, and its catch-up stores the reply its history holds.
    p.runner.subscription=()=>1;
    p.turns([{items:[(recorded.reply['params'] as Json)['item']]}]);
    expect(p.adapter().pending(s1())).toBe(true);
    await p.service.catchUp('s1');
    expect(p.store.conversations.conversation('s1',null,10).items.map(i=>i.type)).toEqual(['reply']);
    expect(p.adapter().pending(s1())).toBe(false);
  });
  it('reads recorded native entries once, filters tool output, and scopes every event without Claude hooks or screens',async()=>{
    const p=setup();
    expect(sessionView(p.store.sessions.session('s1')!, sessionViewOf(BUILT_IN_PROVIDERS, p.store.sessions.session('s1')!),true,true).conversation).toBe('full');
    p.turns([{items:[(recorded.user['params'] as Json)['item'],(recorded.reply['params'] as Json)['item'],{type:'commandExecution',id:'tool-1',aggregatedOutput:'secret tool output'}]}]);
    await p.service.poll(); await p.service.poll();
    p.emit(recorded.reply);p.emit(recorded.reply);
    expect(p.store.conversations.conversation('s1',null,100).items.map(i=>i.type)).toEqual(['message','reply']);
    expect(p.store.conversations.latestReplies('s1',10)[0]?.opening).toBe('OSPREY HERON');
    expect(p.others.some(e=>e['type']==='reply'||e['type']==='message')).toBe(false);
    expect(p.frames.filter(e=>e['type']==='reply')).toHaveLength(1);
  });

  it('confirms sends by client ID, returns a repeated opId without a second send, and refuses stale scope or another window',async()=>{
    const p=setup(); await p.service.poll();
    const result=await sendVia(p.service, p.body);expect(result.status).toBe(200);
    const message=(result.body as {message:{id:string}}).message;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',message.id,'hello',[],undefined,expect.any(Function)));
    const event=structuredClone(recorded.user);const raw=(event['params'] as Json)['item'] as Json;raw['clientId']=message.id;raw['content']=[{type:'text',text:'hello'}];
    p.emit(event);p.emit(event);
    expect(p.store.conversations.message(message.id)).toMatchObject({delivery:'sent',provisional:false,transcriptUuid:'native-message'});
    expect((await sendVia(p.service, p.body)).status).toBe(200);expect(p.runner.send).toHaveBeenCalledTimes(1);
    expect((await sendVia(p.service, {...p.body,pageKey:p.other,opId:'op-other'})).status).toBe(403);
    expect((await sendVia(p.service, {...p.body,scopeGen:99,opId:'op-stale'})).status).toBe(409);
    expect((await sendVia(p.service, {...p.body,launch:'old',opId:'op-old'})).status).toBe(409);
  });

  it('sends a dictated message with the voice tag and its text as written, escaping no command prefix',async()=>{
    const p=setup(); await p.service.poll();
    const result=await sendVia(p.service, {...p.body,text:'/compact & go',dictated:true});
    expect(result).toMatchObject({status:200,body:{message:{origin:'voice'}}});
    const message=(result.body as {message:{id:string}}).message;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',message.id,'[voice] /compact & go',[],undefined,expect.any(Function)));
  });

  it('retains uncertain delivery after a lost response and reconciles it from history without resending',async()=>{
    const p=setup();await p.service.poll();p.runner.send.mockRejectedValueOnce(new Error('lost connection'));
    const result=await sendVia(p.service, p.body);const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)?.delivery).toBe('uncertain'));
    expect(p.store.conversations.message(id)?.error).toContain('before resending');
    const user=structuredClone((recorded.user['params'] as Json)['item']) as Json;user['clientId']=id;
    p.turns([{items:[user]}]);p.advance();++p.appServer.generation;await p.service.poll();
    expect(p.store.conversations.message(id)).toMatchObject({delivery:'sent',error:null,provisional:false});
    expect(p.runner.send).toHaveBeenCalledTimes(1);
  });

  it.each([new AppServerError('refused',true),new AppServerError('socket closing',false,true)])('gives a refused or unsent message back and runs compact through the API: %s',async(error)=>{
    const p=setup();await p.service.poll();p.runner.send.mockRejectedValueOnce(error);
    const result=await sendVia(p.service, p.body);const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect((await sendVia(p.service, p.body)).status).toBe(409);
    expect(await commandsVia(p.service, p.body)).toEqual({status:200,body:{commands:[{name:'compact',description:'Compact the conversation'}]}});
    expect((await sendVia(p.service, {...p.body,opId:'compact',text:'/compact',command:true})).status).toBe(200);
    await vi.waitFor(()=>expect(p.appServer.request).toHaveBeenCalledWith('thread/compact/start',{threadId:'thread-1'},expect.any(Function)));
  });

  it.each([['a message','hello'],['/compact','/compact']])('rechecks the session at dispatch, after the wait for the Codex connection, and gives %s back when it was stopped meanwhile',async(_name,text)=>{
    const p=setup();await p.service.poll();
    // The real client runs the check once connected, before the write, and refuses unsent when it fails (packages/codex appServer test).
    let connected=():void=>{};const wait=new Promise<void>(resolve=>{connected=resolve;});const written:string[]=[];
    const dispatch=async(method:string,check?:()=>string|null):Promise<Json>=>{await wait;const why=check?.()??null;if(why!==null)throw new AppServerError(why,false,true);written.push(method);return {};};
    p.runner.send.mockImplementation(async(...args:unknown[])=>{await dispatch('turn/start',args[5] as (()=>string|null)|undefined);});
    p.runner.configure.mockImplementation(async(...args:unknown[])=>{await dispatch('thread/resume',args[1] as (()=>string|null)|undefined);});
    p.appServer.request.mockImplementation((async(method:string,_params:Json,check?:()=>string|null)=>dispatch(method,check)) as never);
    const result=await sendVia(p.service, {...p.body,text,command:text.startsWith('/')});expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000});connected();
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(written).toEqual([]);
  });

  it('replays native question cards and answers only a pending request in the current window and connection',async()=>{
    const p=setup();await p.service.poll();p.emit(recorded.question);
    const requests=p.adapter().requests(p.store.sessions.session('s1')!);
    expect(requests).toEqual([{shape:'request',id:'1:0',kind:'question',title:'Codex has a question',questions:[{id:'color',question:'Which color do you choose?',options:['Red','Blue']}],decisions:[{id:'accept',label:'Allow once'},{id:'decline',label:'Deny'},{id:'cancel',label:'Cancel'}]}]);
    // The page gets the request as the session's interaction, with no prompt in a terminal to read.
    expect((p.hub.hello(p.key) as {sessions:Array<{interactions:readonly unknown[]}>}).sessions[0]!.interactions).toEqual(requests);
    const answer={...p.body,requestId:'1:0',answer:{color:'Red'}};
    expect((await answerVia(p.service, {...answer,pageKey:p.other})).status).toBe(403);
    expect((await answerVia(p.service, {...answer,scopeGen:99})).status).toBe(409);
    expect((await answerVia(p.service, {...answer,answer:{}})).status).toBe(409);
    expect((await answerVia(p.service, answer)).status).toBe(200);
    expect(p.appServer.respond).toHaveBeenCalledWith(0,{answers:{color:{answers:['Red']}}});
    expect((await answerVia(p.service, answer)).status).toBe(409);
    p.emit(recorded.question);++p.appServer.generation;
    expect((await answerVia(p.service, answer)).status).toBe(409);
  });

  it('gives a message back unsent when reserving the session fails',async()=>{
    const p=setup(undefined,async()=>{throw new Error('The store is closed.');});await p.service.poll();
    const result=await sendVia(p.service,p.body);expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(p.runner.send).not.toHaveBeenCalled();
  });

  it('dispatches no answer once a Stop took the lane from it',async()=>{
    const p=setup(undefined,async()=>({current:()=>false,release:()=>{}}));await p.service.poll();p.emit(recorded.question);
    expect(await answerVia(p.service,{...p.body,requestId:'1:0',answer:{color:'Red'}})).toMatchObject({status:409,body:{error:SUPERSEDED}});
    expect(p.appServer.respond).not.toHaveBeenCalled();
  });

  it("answers nothing when the page moved to another work item while the answer waited for the session's lane",async()=>{
    let enter=():void=>{};const entered=new Promise<void>(resolve=>{enter=resolve;});
    const p=setup(undefined,async()=>{await entered;return {current:()=>true,release:()=>{}};});await p.service.poll();p.emit(recorded.question);
    const answered=answerVia(p.service,{...p.body,requestId:'1:0',answer:{color:'Red'}});
    p.scopes.select(p.key,2);enter();
    // The page no longer shows the session, as when it moved before asking.
    expect((await answered).status).toBe(403);
    expect(p.appServer.respond).not.toHaveBeenCalled();
  });

  it('validates permission decisions, leaves unsupported requests visible for the terminal, and removes resolved requests',async()=>{
    const p=setup();await p.service.poll();
    p.emit({method:'item/commandExecution/requestApproval',id:4,params:{threadId:'thread-1',command:'test command',availableDecisions:['accept','decline']}});
    expect((await answerVia(p.service, {...p.body,requestId:'1:4',answer:'acceptForSession'})).status).toBe(409);
    expect((await answerVia(p.service, {...p.body,requestId:'1:4',answer:'decline'})).status).toBe(200);
    expect(p.appServer.respond).toHaveBeenCalledWith(4,{decision:'decline'});
    p.emit({method:'mcpServer/elicitation/request',id:5,params:{threadId:'thread-1',reason:'Choose in terminal'}});
    expect(p.adapter().requests(p.store.sessions.session('s1')!)[0]?.kind).toBe('unsupported');
    expect((await answerVia(p.service, {...p.body,requestId:'1:5',answer:'accept'})).status).toBe(409);
    p.emit({method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:5}});
    expect(p.adapter().requests(p.store.sessions.session('s1')!)).toEqual([]);
  });

  it('bounds automatic checks for unknown delivery and refuses sends during release',async()=>{
    const p=setup();await p.service.poll();p.runner.send.mockRejectedValueOnce(new Error('lost'));
    await sendVia(p.service, p.body);await vi.waitFor(()=>expect(p.store.conversations.openMessages()[0]?.delivery).toBe('uncertain'));
    for(let n=0;n<5;n++){p.advance();await p.service.poll();}
    const calls=p.runner.history.mock.calls.length;
    p.advance();await p.service.poll();expect(p.runner.history).toHaveBeenCalledTimes(calls);
    p.store.sessions.updateSession('s1',{releasing:true});
    const result=await sendVia(p.service, {...p.body,opId:'while-releasing'});const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(p.runner.send).toHaveBeenCalledTimes(1);
  });
  it('sends the window its thread\'s context size from Codex\'s token usage, and nothing to another window (architecture.md § Context meter)',async()=>{
    const p=setup();await p.service.poll();
    expect(p.frames[0]).toMatchObject({type:'hello',sessions:[{id:'s1',context:null}]});
    p.emit({method:'thread/tokenUsage/updated',params:{threadId:'thread-1',turnId:'t1',tokenUsage:{total:{inputTokens:900_000,cachedInputTokens:0,outputTokens:1,reasoningOutputTokens:0,totalTokens:900_001},last:{inputTokens:60_000,cachedInputTokens:50_000,outputTokens:2_000,reasoningOutputTokens:500,totalTokens:62_000},modelContextWindow:258_400}}});
    await p.service.poll();
    expect(p.frames.filter(f=>f['type']==='session').at(-1)).toMatchObject({session:{id:'s1',context:{used:62_000,window:258_400,compactAt:null}}});
    expect(p.others.some(f=>f['type']==='session'&&(f['session'] as Json)['id']==='s1')).toBe(false);
    // An event of an unknown thread changes nothing.
    const sent=p.frames.length;
    p.emit({method:'thread/tokenUsage/updated',params:{threadId:'thread-9',turnId:'t1',tokenUsage:{total:{},last:{totalTokens:5}}}});
    await p.service.poll();
    expect(p.frames.length).toBe(sent);
  });
});

describe('Codex context details (architecture.md § Context meter)',()=>{
  it('answers the model and effort of the latest settings, else the start, the last request by kind, the last compaction, the usage windows and the limit',async()=>{
    const p=setup();await p.service.poll();
    const body={pageKey:p.key,scopeGen:p.body.scopeGen,opId:'o1',sessionId:'s1'};
    // Nothing read yet: the start's model, no tokens, no compaction and no windows.
    p.start({model:'gpt-a',effort:'medium',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'});
    expect(await contextDetailsVia(p.service, body)).toEqual({status:200,body:{details:{provider:'codex',model:'gpt-a',effort:'medium',parts:null,compacted:null,windows:[],usageNote:expect.any(String) as string,limit:null}}});

    p.emit({method:'thread/tokenUsage/updated',params:{threadId:'thread-1',turnId:'t1',tokenUsage:{total:{},last:{inputTokens:60_000,cachedInputTokens:50_000,outputTokens:2_000,reasoningOutputTokens:500,totalTokens:62_000},modelContextWindow:258_400}}});
    p.emit({method:'thread/settings/updated',params:{threadId:'thread-1',threadSettings:{model:'gpt-b',effort:'high',approvalPolicy:'never',approvalsReviewer:'user',sandboxPolicy:{type:'dangerFullAccess'},collaborationMode:{mode:'default'}}}});
    p.emit({method:'item/completed',params:{threadId:'thread-1',item:{id:'c1',type:'contextCompaction',completedAtMs:5_000}}});
    p.windows([{minutes:300,limit:null,usedPercent:40,resetsAt:7_200_000}]);
    p.store.sessions.updateSession('s1',{rateLimit:{kind:'throttle',window:null,resetsAt:null,exact:false,cli:false,message:null,since:1_000,at:1_000,launchId:null,attempts:0,nextAt:2_000}});
    expect(await contextDetailsVia(p.service, body)).toEqual({status:200,body:{details:{
      provider:'codex',model:'gpt-b',effort:'high',
      // The cached input is part of Codex's input, and the reasoning part of its output.
      parts:{cacheRead:50_000,cacheWrite:null,input:10_000,output:2_000,reasoning:500},
      compacted:{at:5_000,trigger:null},
      windows:[{minutes:300,limit:null,usedPercent:40,resetsAt:7_200_000}],
      usageNote:expect.any(String) as string,
      limit:{kind:'throttle',resetsAt:null},
    }}});
    expect(await contextDetailsVia(p.service, {...body,pageKey:p.other})).toMatchObject({status:403});
    // A compaction in history with no time of its own keeps the one known; it is never dated now.
    p.turns([{id:'t0',items:[{id:'c0',type:'contextCompaction'}]}]);
    p.advance();await p.service.poll();
    expect(await contextDetailsVia(p.service, body)).toMatchObject({body:{details:{compacted:{at:5_000}}}});
  });
});

describe("Codex settings changed outside Switchboard (mechanics M108)",()=>{
  const update=(patch:Json={}):Json=>({method:'thread/settings/updated',params:{threadId:'thread-1',threadSettings:{model:'gpt-a',approvalPolicy:'never',approvalsReviewer:'user',sandboxPolicy:{type:'dangerFullAccess'},collaborationMode:{mode:'default',settings:{developer_instructions:'# Collaboration Mode: Default'}},serviceTier:'default',...patch}}});
  const notes=(p:ReturnType<typeof setup>)=>p.store.conversations.latestReplies('s1',50).filter(r=>r.kind==='note').map(r=>r.opening).reverse();

  it("notes a model, sandbox, approvals or Plan mode change once, and their return, but not a terminal turn's own instructions",async()=>{
    const p=setup();await p.service.poll();
    // The first turn typed in the terminal sets Codex's Default-mode text and service tier: nothing to note.
    p.emit(update());
    expect(notes(p)).toEqual([]);
    p.emit(update({model:'gpt-b'}));
    expect(notes(p)).toEqual(["The session's Codex settings changed outside Switchboard: model gpt-b (was gpt-a). Every later turn uses them, messages sent from here included."]);
    p.emit(update({model:'gpt-b'}));
    expect(notes(p)).toHaveLength(1);
    p.emit(update({model:'gpt-b',sandboxPolicy:{type:'workspaceWrite'},approvalPolicy:'on-request',collaborationMode:{mode:'plan',settings:{}}}));
    expect(notes(p).at(-1)).toBe("The session's Codex settings changed outside Switchboard: model gpt-b (was gpt-a); approvals on-request, reviewed by user (started with never, reviewed by user); sandbox workspace-write (started with danger-full-access); Plan mode. Every later turn uses them, messages sent from here included.");
    p.emit(update());
    expect(notes(p).at(-1)).toBe("The session's Codex settings are back to those Switchboard started it with.");
    // Another session's thread is noted in its own conversation only; an ended session and a runner that cannot tell the start's settings note nothing.
    p.emit({method:'thread/settings/updated',params:{threadId:'thread-2',threadSettings:{model:'gpt-z',approvalPolicy:'untrusted',sandboxPolicy:{type:'dangerFullAccess'}}}});
    expect(p.store.conversations.latestReplies('s2',50).filter(r=>r.kind==='note').map(r=>r.opening)).toEqual(["The session's Codex settings changed outside Switchboard: approvals untrusted, reviewed by user (started with never, reviewed by user). Every later turn uses them, messages sent from here included."]);
    expect(notes(p)).toHaveLength(3);
    p.start(null);
    p.emit(update({sandboxPolicy:{type:'readOnly'}}));
    p.start({model:'gpt-a',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'});
    p.store.sessions.updateSession('s1',{state:'ended'});
    p.emit(update({sandboxPolicy:{type:'readOnly'}}));
    expect(notes(p)).toHaveLength(3);
  });

  it('compares the model with the one Switchboard set',async()=>{
    const p=setup();await p.service.poll();
    p.start({model:'gpt-a',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'});
    p.emit(update({model:'gpt-c'}));
    expect(notes(p)).toEqual(["The session's Codex settings changed outside Switchboard: model gpt-c (started with gpt-a). Every later turn uses them, messages sent from here included."]);
  });
});
