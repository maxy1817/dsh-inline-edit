import { Buffer } from 'node:buffer';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { EDIT_SOURCE, EDIT_NOTICE, EDIT_PROJECTION, LATEST_PROJECTION, editRanges, hasLinkedContext, isHidden, isEditMarker, messageEligibility, replacementChain } from './history.js';
const MAX_ATTACHMENT_COUNT = 32;
const MAX_CONTENT_PARTS = MAX_ATTACHMENT_COUNT * 2 + 1;
const fail = code => { const e = new Error(code); e.editCode = code; throw e; };
// A dropped/stopped projection still has a value in 0.3. Never let a stale
// projection authorize a write. Rechecking the log below remains mandatory.
export function requireLiveViews(ctx,session) {
  const keys=[EDIT_PROJECTION,LATEST_PROJECTION];
  const snap=ctx.sessionProjections.getProjections(session,keys);
  if ('error' in snap || snap.asOfSeq!==session.seq-1 || keys.some(key=>{
    const m=snap.meta[key];
    return !m?.registered || m.error || m.seq!==snap.asOfSeq || snap.values[key]===undefined;
  })) fail('notReady');
}
export function currentBoundary(session, seq) {
  const events = session.snapshotEvents(), target = events[seq];
  if (session.header.origin === 'subagent') fail('subagent');
  if (target?.type !== 'user/message' || target.data.source?.kind !== 'user' || target.surfaceOp!=='append'
    || isHidden(seq,editRanges(events))) fail('stale');
  if (target.data.source.principal!==undefined || events.slice(seq+1).some(e=>e.type==='user/message' && e.data.source?.principal!==undefined)) fail('unsupported');
  const nodes = session.surface.nodes;
  let offset = nodes.indexOf(seq);
  if (offset < 0) fail('compacted');
  const eligibility=messageEligibility(events);
  if (eligibility.excluded.includes(seq)) fail('supplemental');
  if (eligibility.latestSeq !== seq) fail('latestOnly');
  if (hasLinkedContext(events,seq)) fail('unsupported');
  let start = seq - 1;
  while (start >= 0 && events[start].type !== 'turn/start') {
    if (['user/message','assistant/message','turn/end','tool/result'].includes(events[start].type)) fail('steeringCurrent');
    start--;
  }
  if (start < 1) fail('unsupported');
  let cutoff=start-1;
  for (const marker of replacementChain(events,seq)) {
    const markerOffset=nodes.indexOf(marker.seq);
    if (markerOffset<0) continue;
    // Remove the previous recovery payload too, not just its visible request.
    offset=Math.min(offset,markerOffset);
    cutoff=Math.min(cutoff,marker.data.source.cutoff);
  }
  return {atSeq:cutoff, tail:events.length - 1, nodes:nodes.slice(offset)};
}
function idle(agent) {
  if (agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) fail('running');
}
async function resolve(ctx, id) {
  const result = await ctx.sessionController.resolveAgent(id);
  if (!result.agent || result.agent.id!==id || result.agent.session?.header?.id!==id) fail('notReady');
  return result.agent;
}
export async function planCurrent(ctx, input,guard) {
  const agent = await resolve(ctx,input.sourceId); idle(agent);
  guard?.(ctx,agent.session);
  if(input.messageId!==undefined && agent.session.eventAt(input.seq)?.data?.id!==input.messageId)fail('stale');
  return currentBoundary(agent.session,input.seq);
}
function wasQueued(agent, id) {
  if ([...agent.inbox.nextTurn,...agent.inbox.nextStep].some(m=>m.id===id)) return true;
  return agent.session.snapshotEvents().some(e=>
    (e.type==='user/message' && e.data.id===id)
    || (e.type==='agent/inbox/spliced' && e.data.inserted?.some(m=>m.id===id)));
}
function canRecover(agent, marker) {
  if (!agent.session.surface.nodes.includes(marker.seq)) return false;
  const replacementId=marker.data.source.replacement.id;
  const newerUser=m=>m?.source?.kind==='user' && m.id!==replacementId;
  return !agent.session.snapshotEvents(marker.seq+1).some(e=>isEditMarker(e)
    || (e.type==='user/message' && newerUser(e.data))
    || (e.type==='agent/inbox/spliced' && e.data.inserted?.some(newerUser)));
}
export function recoverCurrent(agent,ctx) {
  const marker=agent.session.snapshotEvents().findLast(isEditMarker);
  if (!marker || marker.data.source.sessionId!==agent.id || agent.session.header.id!==agent.id || agent.session.header.origin==='subagent') return;
  const source=marker.data.source,message=source.replacement;
  if (message?.role!=='user' || !message.id || message.source?.kind!=='user' || message.source.rpcId!==source.requestId
      || message.source.principal!==undefined || !Array.isArray(message.content) || !message.content.length
      || wasQueued(agent,message.id) || !canRecover(agent,marker)) return;
  if(ctx) {
    try { requireLiveViews(ctx,agent.session); } catch {return;}
  }
  agent.followup(message);
}
/** All async validation precedes one synchronous reset/queue critical section. */
export async function editCurrent(ctx, input, requestSignal,guard) {
  if (!input || typeof input.sourceId!=='string' || !Number.isSafeInteger(input.seq)
    || !Number.isSafeInteger(input.tail) || typeof input.requestId!=='string'
    || !/^[a-f0-9-]{36}$/i.test(input.requestId)) fail('unsupported');
  const agent = await resolve(ctx,input.sourceId), session=agent.session;
  guard?.(ctx,session);
  if(input.messageId!==undefined && session.eventAt(input.seq)?.data?.id!==input.messageId)fail('stale');
  const previous = session.snapshotEvents().find(e=>isEditMarker(e) && e.data.source.sessionId===agent.id && e.data.source.requestId===input.requestId);
  if (previous) {
    if (previous.data.source.targetSeq !== input.seq) fail('stale');
    const message=previous.data.source.replacement;
    if (!wasQueued(agent,message.id)) {
      if (!canRecover(agent,previous)) fail('stale');
      idle(agent);
      try {
        await agent.runMaintenance(async signal=>{
          signal.throwIfAborted(); requestSignal.throwIfAborted();
          if (ctx.agents.get(agent.id)!==agent) fail('notReady');
          guard?.(ctx,session);
          idle(agent);
          if (!wasQueued(agent,message.id)) {
            if (!canRecover(agent,previous)) fail('stale');
            agent.followup(message);
          }
        });
      } catch { fail('currentUncertain'); }
    }
    return {sessionId:agent.id,accepted:true};
  }
  idle(agent);
  try {
    return await agent.runMaintenance(async signal=>{
      const check = () => {
        signal.throwIfAborted(); requestSignal.throwIfAborted();
        if (ctx.agents.get(agent.id)!==agent) fail('notReady');
        idle(agent);
        if (session.snapshotEvents().length - 1 !== input.tail) fail('stale');
      };
      check();
      const plan=currentBoundary(session,input.seq), target=session.snapshotEvents()[input.seq];
      const parts=input.content;
      if (!Array.isArray(parts) || !parts.length || parts.length>MAX_CONTENT_PARTS) fail('unsupported');
      let chars=0, count=0, total=0, imageBytes=0, imageCount=0;
      const receipts=[], originalIndices=new Set(), proposed=[], uploads=[], originals=[];
      // Newer hosts keep the session's selected model separately from its startup defaults.
      const selection=typeof agent.model?.current==='function' ? agent.model.current() : agent.options;
      if (!selection?.provider || !selection.model) fail('notReady');
      const model=await ctx.llm.resolveModelInfo(selection.provider,selection.model);
      if (!model) fail('notReady');
      // Resolve the complete proposal and all cheap constraints before storage.
      const limits=ctx.attachments.imageLimits;
      for (const part of parts) {
        check();
        if (!part || typeof part!=='object') fail('unsupported');
        if (part.type==='text' && typeof part.text==='string') {
          chars+=part.text.length; if (chars>200000) fail('tooLong');
          proposed.push({type:'text',text:part.text}); continue;
        }
        let block, size, mediaType;
        if (part.type==='original' && Number.isSafeInteger(part.index) && !originalIndices.has(part.index)) {
          originalIndices.add(part.index); block=target.data.content[part.index];
          if (!['file','image'].includes(block?.type) || !block.attachment) fail('unsupported');
          originals.push(block); size=block.attachment.bytes; mediaType=block.attachment.mediaType;
          if (block.type==='image' && limits) {
            const {width,height}=block.attachment;
            if (width>limits.maxImageDimension || height>limits.maxImageDimension
              || width*height>limits.maxImagePixels) fail('imageSize');
          }
        } else if (part.type==='file' && typeof part.receiptId==='string' && !receipts.includes(part.receiptId)) {
          const staged=ctx.fileUploads.resolve(agent,part.receiptId);
          // DSH 0.2.1 returns a file reference directly, while 0.2.2 wraps staged uploads by type.
          let attachment=staged;
          if (staged?.type !== undefined) attachment=staged.type==='file' ? staged.attachment : undefined;
          if (!attachment) fail('fileUpload'); receipts.push(part.receiptId);
          block={type:'file',attachment}; size=attachment.bytes;
        } else if (part.type==='image' && typeof part.data==='string') {
          if (part.data.length>Math.ceil(20*1024*1024/3)*4) fail('imageSize');
          const bytes=Buffer.from(part.data,'base64');
          if (!bytes.length || bytes.toString('base64')!==part.data) fail('unsupported');
          block={type:'image',data:part.data,mediaType:part.mediaType,...(typeof part.name==='string'?{name:part.name}:{})};
          uploads.push(block); size=bytes.length; mediaType=part.mediaType;
        } else fail('unsupported');
        if (!Number.isSafeInteger(size) || size<0) fail('unsupported');
        if (size>64*1024*1024) fail('fileSize'); total+=size; count++;
        if (block.type==='image') {
          imageBytes+=size; imageCount++;
          if (model.inputModalities && !model.inputModalities.includes('image')) fail('imageModel');
          if (limits && (size>limits.maxImageBytes || !limits.mediaTypes.includes(mediaType))) fail('imageSize');
        }
        if (count>MAX_ATTACHMENT_COUNT || total>128*1024*1024 || imageBytes>20*1024*1024
          || (limits && (imageCount>limits.maxImagesPerMessage || imageBytes>limits.maxMessageImageBytes))) fail('totalSize');
        proposed.push(block);
      }
      const hasText=proposed.some(p=>p.type==='text' && p.text.trim());
      if (!count && !hasText) fail('empty');
      // Sending an unchanged valid message explicitly requests regeneration.
      for (const block of originals) {
        check();
        if (block.type==='image') await ctx.attachments.readImage(block.attachment,signal);
        else for await (const _ of ctx.attachments.readFileStream(block.attachment,signal)) { check(); }
      }
      check();
      // One host batch: its decoder validates every image before publishing any.
      // Reused images are already durable and counted above; never re-save them.
      const admitted=uploads.length ? await ctx.attachments.admitPromptContent(uploads) : [];
      let next=0;
      const content=proposed.map(block=>block.type==='image' && !block.attachment ? admitted[next++] : block);
      // Normalization can change encoded sizes. Enforce final-reference budgets too.
      total=0; imageBytes=0;
      for (const block of content) {
        if (!block.attachment) continue;
        const size=block.attachment.bytes;
        if (size>64*1024*1024) fail('fileSize');
        total+=size;
        if (block.type==='image') imageBytes+=size;
      }
      if (total>128*1024*1024 || imageBytes>20*1024*1024
        || (limits && imageBytes>limits.maxMessageImageBytes)) fail('totalSize');
      check();
      const message=createUserMessage({content,source:{kind:'user',rpcId:input.requestId}});
      const binding=ctx.fileUploads.bindPrompt(agent,receipts,input.requestId);
      try {
        check();
        guard?.(ctx,session);
        // A producer-owned user context is valid during maintenance. A developer
        // message is not: released V4 requires it to belong to an OPEN step.
        // The short notice is intentional (empty user turns are not portable
        // across model providers). It also holds the durable recovery payload.
        session.append('user/message',createUserMessage({content:[{type:'text',text:EDIT_NOTICE}],source:{
          kind:EDIT_SOURCE,version:2,sessionId:agent.id,requestId:input.requestId,targetSeq:input.seq,
          cutoff:plan.atSeq,replacement:message,
        }}),{surfaceOp:{op:'replace',startSeq:plan.nodes[0],endSeq:plan.nodes.at(-1)},sourceEventSeqs:plan.nodes});
        agent.followup(message);
        binding.commit();
        return {sessionId:agent.id,accepted:true};
      } finally { binding[Symbol.dispose](); }
    });
  } catch(error) {
    // Once the durable replacement exists, even a tagged error (including a
    // reentrant listener failure) cannot truthfully report an untouched edit.
    if (session.snapshotEvents().some(e=>isEditMarker(e) && e.data.source.sessionId===agent.id && e.data.source.requestId===input.requestId)) fail('currentUncertain');
    if (error.editCode) throw error;
    fail('currentFailed');
  }
}
