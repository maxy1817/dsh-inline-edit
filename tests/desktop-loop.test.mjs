import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Context} from '@deepseek-ai/cordis';
import {mountAgentLoopTestDependencies,mountAgentLoopTestHarness,checkpointRowsOf,restoreCheckpoint,MemorySessionDataService} from '@deepseek-ai/dsh-agent-loop-testkit';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {sessionFormatCatalog as codec} from '@deepseek-ai/dsh-session-format-catalog';
import * as provider from './fixtures/offline-provider.mjs';
import * as plugin from '../lib/index.js';
const {apply,editBoundary}=plugin;
import {EDIT_PROJECTION,LATEST_PROJECTION,isEditMarker} from '../lib/history.js';
const txt=text=>({type:'text',text});
const keys=[EDIT_PROJECTION,LATEST_PROJECTION];
const call=async(routes,name,data)=>{
 const path='/api/dsh-inline-edit/'+name;
 const resp=await routes.get(path).fetch(new Request('http://fixture.invalid'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}));
 return resp.json();
};
async function register(ctx) {
 const routes=new Map();
 ctx.provide('connection',{fetch:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path);}}});
 ctx.provide('sessionController',{resolveAgent:async id=>({agent:ctx.agents.get(id)})});
 ctx.provide('fileUploads',{bindPrompt:(_agent,ids)=>{assert.deepEqual(ids,[]);return{commit(){},[Symbol.dispose](){}};}});
 for(const key of plugin.inject)if(!ctx.get(key))ctx.provide(key,{});
 const fiber=ctx.plugin(plugin);await fiber;
 assert.equal(routes.size,4);
 return {routes,fiber};
}
test('an unavailable projection must prevent editing and automatic recovery from being exposed',async()=>{
 const failure=new Error('registration failed');let registered=0;
 await assert.rejects(apply({inject(){},sessionProjections:{async register(){if(++registered===2)throw failure;}},
  on(){assert.fail('listener too early');},effect(){assert.fail('route too early');}}),e=>e===failure);
});
test('an idle source may still have a queued prompt at the branch cut',{timeout:18000},async()=>{
 assert.equal(process.env.DSH_IE_TEST_TRACE,undefined);
 const ctx=new Context();
 try {
  await mountAgentLoopTestDependencies(ctx);
  assert.equal(ctx.get('sessionPersistence'),undefined);
  const message=text=>createUserMessage({source:{kind:'user',rpcId:randomUUID()},content:[txt(text)]});
  const first=message('FIRST'),queued=message('QUEUED'),calls=[];
  ctx.on('llm/stream',(opts,next)=>{
   calls.push(opts.messages.filter(m=>m.source?.kind==='user').map(m=>m.id));
   if(calls.length===1)agent.followup(queued);
   return next();
  });
  provider.apply(ctx);
  const harness=await mountAgentLoopTestHarness(ctx),agentOptions={provider:'inline-edit-test',model:'offline'};
  const agent=await harness.create('local-inline-queued',agentOptions),s=agent.session;
  agent.followup(first);await agent.whenIdle();
  assert.deepEqual(calls,[[first.id],[first.id,queued.id]]);
  assert.equal(agent.inbox.nextTurn.length,0);
  const events=s.snapshotEvents(),userSeq=m=>events.find(e=>e.type==='user/message'&&e.data.id===m.id).seq;
  assert.throws(()=>editBoundary(events,userSeq(queued)),{editCode:'queuedBranch'});
  // A first admission at seq 0 has no earlier event. The pre-body cut is safe
  // once the real inbox has consumed it, even though later turns queued work.
  const at=editBoundary(events,userSeq(first));
  const data=await s.readonlyView().fork('local-inline-first',{at});
  const {agent:child}=await ctx.agents.createFromData(data,{agentOptions});
  assert.equal(child.inbox.nextTurn.length+child.inbox.nextStep.length,0);
  const replacement=message('REPLACEMENT');
  child.followup(replacement);await child.whenIdle();
  assert.equal(calls.length,3);assert.deepEqual(calls.at(-1),[replacement.id]);
 } finally {await ctx.fiber.dispose();}
});
test('Desktop Cordis, AgentLoop, Inbox, Session, projection frames, fork and strict codec replay use memory only',{timeout:18000},async()=>{
 assert.equal(process.env.DSH_IE_TEST_TRACE,undefined);
 const ctx=new Context(),replay=new Context();
 try {
  await mountAgentLoopTestDependencies(ctx);
  assert.equal(ctx.get('sessionPersistence'),undefined);
  const calls=[];
  ctx.on('llm/stream',(opts,next)=>{calls.push(structuredClone(opts.messages));return next();});
  provider.apply(ctx);
  const {routes,fiber}=await register(ctx);
  const harness=await mountAgentLoopTestHarness(ctx);
  const agent=await harness.create('local-inline-fixture',{provider:'inline-edit-test',model:'offline'}), s=agent.session;
  const frames=[];
  ctx.sessionProjections.onChanged((subject,key,value,seq)=>{if(subject===s&&keys.includes(key))frames.push({key,value,seq});});
  const say=async text=>{agent.followup(createUserMessage({source:{kind:'user',rpcId:randomUUID()},content:[txt(text)]}));await agent.whenIdle();};
  const read=()=>ctx.sessionProjections.getProjections(s,keys);
  await say('KEEP');await say('OLD');
  assert.equal(calls.length,2);
  const saved=checkpointRowsOf(ctx,s);
  const target=s.snapshotEvents().findLast(e=>e.type==='user/message'&&e.data.source.kind==='user');
  assert.equal(read().values[LATEST_PROJECTION].latestSeq,target.seq);
  const input={sourceId:s.id,seq:target.seq,messageId:target.data.id,requestId:randomUUID(),mode:'current'};
  const plan=await call(routes,'plan',input);assert.equal(plan.ok,true,JSON.stringify(plan));
  const request={...input,content:[txt('NEW')],tail:plan.value.tail};
  for(const messageId of [undefined,'other-message'])assert.deepEqual(await call(routes,'current',{...request,messageId}),{ok:false,error:'stale'});
  const stale=await call(routes,'current',{...request,tail:request.tail-1});
  assert.deepEqual(stale,{ok:false,error:'stale'});
  const submitted=await call(routes,'current',request);
  assert.equal(submitted.ok,true,JSON.stringify(submitted));await agent.whenIdle();
  assert.equal(calls.length,3);
  assert.equal((await call(routes,'current',request)).ok,true);await agent.whenIdle();
  assert.equal(calls.length,3);assert.match(JSON.stringify(calls.at(-1)),/KEEP/);assert.match(JSON.stringify(calls.at(-1)),/NEW/);assert.doesNotMatch(JSON.stringify(calls.at(-1)),/OLD/);
  const snap=read();assert.equal(snap.asOfSeq,s.seq-1);
  for(const key of keys){assert.equal(snap.meta[key].seq,s.seq-1);assert.equal(snap.meta[key].error,false);assert.equal(snap.meta[key].registered,true);assert.deepEqual(frames.findLast(f=>f.key===key).value,snap.values[key]);}
  assert.equal(snap.values[EDIT_PROJECTION].length,1);
  const edited=snap.values[LATEST_PROJECTION].latestSeq;
  const cut=editBoundary(s.snapshotEvents(),edited);
  const branch=await s.readonlyView().fork('local-inline-fork',{at:cut});
  try { const events=await branch.readEvents();assert.match(JSON.stringify(events),/KEEP/);assert.doesNotMatch(JSON.stringify(events),/OLD|NEW/); }
  finally {await branch.close();}
  await say('AFTER');assert.doesNotMatch(JSON.stringify(calls.at(-1)),/OLD/);
  const strict=codec.createRestore(JSON.parse(JSON.stringify(codec.encodeCurrentHeader({...s.header,delegationDepth:0},s.inheritedEventCount))),{recovery:'strict',validation:'current'});
  for(const event of await s.readEvents())strict.decodeRow(JSON.parse(JSON.stringify(codec.encodeCurrentEvent(event))));
  const decoded=strict.finish();assert.equal(decoded.events.filter(isEditMarker).length,1);
  await replay.plugin(MemorySessionDataService);await replay.plugin(SessionProjectionRegistry);const second=await register(replay);
  const restored=restoreCheckpoint(replay,saved,decoded).snapshot;
  for(const key of keys)assert.deepEqual(restored.values[key],read().values[key]);
  await second.fiber.dispose();await fiber.dispose();assert.equal(routes.size,0);
 } finally {await replay.fiber.dispose();await ctx.fiber.dispose();}
});
