/** Host half: DSH's authenticated Connection, never a separate listener. */
import z from '@deepseek-ai/schemastery';
import { z as schema } from 'zod';
import { planCurrent, editCurrent, recoverCurrent, requireLiveViews } from './current.js';
import { EDIT_PROJECTION, LATEST_PROJECTION, foldEdits, foldEligibility, hasLinkedContext, initialEligibility, replacementChain } from './history.js';
export const name = 'dsh-inline-edit';
export const inject = ['connection','sessionQuery','agents','attachments','fileUploads','sessionController','sessionProjections','llm'];
export const Config = z.object({mode:z.union(['branch','current']).default('branch').volatile()});
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_RETAINED_FILES = 32;
const MAX_RETAINED_BYTES = 128 * 1024 * 1024;
function candidateBoundary(events, seq) {
  const target = events[seq];
  if (target?.seq !== seq || target.type !== 'user/message' || target.data.source?.kind !== 'user' || target.data.source.principal!==undefined
    || hasLinkedContext(events,seq)) throw new Error('invalid-message');
  const chain=replacementChain(events,seq);
  if (chain.length) {
    let cut=Math.min(...chain.map(e=>e.data.source.cutoff));
    // Fork before the original admission; otherwise the fork can inherit its
    // pending queue or recovery metadata even though its body is excluded.
    while (cut>=0 && events[cut].type==='agent/inbox/spliced') cut--;
    if (cut>=0) return cut;
  }
  // The first human message follows turn/start, step/start and generated context.
  // Cutting at seq-1 would leave an empty completed turn on every edit.
  for (let i = seq - 1; i >= 0; i--) {
    if (['user/message', 'assistant/message', 'tool/result', 'turn/end'].includes(events[i].type)) break;
    if (events[i].type === 'turn/start') {
      let cut = i - 1;
      while (cut >= 0 && events[cut].type === 'agent/inbox/spliced') cut--;
      if (cut >= 0) return cut;
      break;
    }
  }
  return seq - 1;
}
export function editBoundary(events, seq) {
  const cut = candidateBoundary(events, seq);
  // Forks inherit both inbox queues through the inclusive cut. A later claim
  // can leave the source idle while a child would still run the old prompt.
  // DSH records normalized counts for claims, cancellations and replacements.
  let pending = 0;
  for (let i = 0; i <= cut; i++) {
    const {type, data} = events[i];
    if (type === 'agent/inbox/spliced') pending += data.inserted.length - (data.removedCount ?? 0);
  }
  if (pending !== 0) throw Object.assign(new Error('queuedBranch'), {editCode:'queuedBranch'});
  return cut;
}
function branchBoundary(observed, {sourceId, seq, messageId}) {
  // SessionQuery owns the source identity; a valid destination does not make a
  // subagent source editable. Check before inspecting its log or staging files.
  if (observed.header?.id !== sourceId || observed.header.origin === 'subagent') throw new Error('invalid-branch');
  if (messageId!==undefined && observed.events[seq]?.data?.id!==messageId) throw new Error('invalid-branch');
  return editBoundary(observed.events, seq);
}
export async function planEdit(ctx, input, signal,guard) {
  if (!input || typeof input.sourceId !== 'string' || !Number.isSafeInteger(input.seq) || input.seq < 1) throw new Error('invalid-request');
  if (input.mode === 'current') return planCurrent(ctx,input,guard);
  const observed = await ctx.sessionQuery.observeSession(input.sourceId);
  try { return { atSeq: branchBoundary(observed, input) }; }
  finally { observed[Symbol.dispose](); }
}
function originalFileAt(event, index) {
  const block = event?.data?.content?.[index];
  const attachment = block?.attachment;
  if (block?.type !== 'file' || typeof attachment?.attachmentId !== 'string'
    || typeof attachment.name !== 'string' || !Number.isSafeInteger(attachment.bytes)
    || attachment.bytes < 0 || attachment.bytes > MAX_FILE_BYTES) throw new Error('invalid-attachment');
  return attachment;
}

function stageOriginalFile(ctx, childId, attachment, signal) {
  signal.throwIfAborted();
  return ctx.fileUploads.uploadStream({
    sessionId: childId, data: ctx.attachments.readFileStream(attachment, signal), name: attachment.name, signal,
  });
}

export async function forkWithOriginalFiles(ctx, input, signal) {
  if (!input || typeof input.sourceId !== 'string' || !Number.isSafeInteger(input.seq) || input.seq < 1
    || !Array.isArray(input.indexes) || !input.indexes.length || input.indexes.length > MAX_RETAINED_FILES
    || input.indexes.some(index => !Number.isSafeInteger(index) || index < 0)
    || new Set(input.indexes).size !== input.indexes.length) throw new Error('invalid-request');
  signal.throwIfAborted();
  const observed = await ctx.sessionQuery.observeSession(input.sourceId);
  try {
    const atSeq = branchBoundary(observed, input);
    if (atSeq !== input.atSeq) throw new Error('invalid-branch');
    const files = input.indexes.map(index => originalFileAt(observed.events[input.seq], index));
    if (files.reduce((bytes, file) => bytes + file.bytes, 0) > MAX_RETAINED_BYTES) throw new Error('invalid-attachment');
    signal.throwIfAborted();
    // Ordinary rc.5 forks have no durable parent ID. Authorize only the
    // destination returned by the Host fork of this exact source and cut.
    const {sessionId: childId} = await ctx.sessionController.fork({
      sessionId: input.sourceId, atSeq, allowMigration: false,
    });
    if (typeof childId !== 'string' || !childId || childId === input.sourceId) throw new Error('invalid-branch');
    const receiptIds = [];
    try {
      for (const file of files) {
        const receipt = await stageOriginalFile(ctx, childId, file, signal);
        if (typeof receipt?.receiptId !== 'string' || !receipt.receiptId) throw new Error('invalid-receipt');
        receiptIds.push(receipt.receiptId);
      }
      return {childId, receiptIds};
    } catch {
      // The branch already exists. Keep its identity available to the editor.
      return {childId, error:'fileRead', failedIndex:input.indexes[receiptIds.length]};
    }
  } finally { observed[Symbol.dispose](); }
}

export async function reuseOriginalFile(ctx,input,signal) {
  if (!input || typeof input.sourceId!=='string' || typeof input.childId!=='string'
    || !Number.isSafeInteger(input.seq) || input.seq<1 || !Number.isSafeInteger(input.index) || input.index<0) throw new Error('invalid-request');
  const child=ctx.agents.get(input.childId);
  if (!child || child.session.header.parentSession!==input.sourceId
    || child.session.header.origin==='subagent') throw new Error('invalid-branch');
  const observed=await ctx.sessionQuery.observeSession(input.sourceId);
  try {
    if (child.session.inheritedEventCount !== branchBoundary(observed, input) + 1) throw new Error('invalid-branch');
    return await stageOriginalFile(ctx, input.childId, originalFileAt(observed.events[input.seq], input.index), signal);
  } finally { observed[Symbol.dispose](); }
}
async function readLimitedJson(reader, limit) {
  let bytes = Buffer.alloc(0), size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(bytes.toString('utf8', 0, size));
      const end = size + value.byteLength;
      if (end > limit) {
        // A transport cleanup failure cannot turn a known oversize body into a submission.
        await reader.cancel().catch(() => {});
        return undefined;
      }
      if (end > bytes.length) {
        // Own the bytes, not a list of arbitrary transport views/backing stores.
        const next = Buffer.alloc(Math.min(limit, Math.max(4096, bytes.length * 2, end)));
        bytes.copy(next, 0, 0, size);
        bytes = next;
      }
      bytes.set(value, size);
      size = end;
    }
  } finally { reader.releaseLock(); }
}
export async function handleReuseRequest(ctx,request,operation=reuseOriginalFile,limit=4096) {
  const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});
  if (request.method!=='POST') return reply(405,{ok:false});
  if (request.headers.get('content-type')?.split(';')[0].trim()!=='application/json') return reply(415,{ok:false});
  try {
    const reader=request.body?.getReader(); if (!reader) return reply(400,{ok:false});
    const input=await readLimitedJson(reader,limit);
    if (input===undefined) return reply(413,{ok:false,error:'requestTooLarge'});
    return reply(200,{ok:true,value:await operation(ctx,input,request.signal)});
  } catch(error) { return reply(400,{ok:false,error:error.editCode ?? 'file-reuse-failed'}); }
}
export async function apply(ctx) {
  ctx.inject(['settings'],child=>child.effect(()=>child.settings.configure({auto:false},ctx.fiber)));
  const ranges=schema.array(schema.object({start:schema.number().int().nonnegative(),end:schema.number().int().nonnegative()}));
  // Registration is now fiber-owned and asynchronous. Do not expose an edit
  // endpoint or recovery handler until both Session data units are ready.
  await ctx.sessionProjections.register({key:EDIT_PROJECTION,stateVersion:1,stateSchema:ranges,
    init:()=>[],apply:foldEdits,wire:{viewSchema:ranges,view:state=>state}});
  const seq=schema.number().int().nonnegative();
  const latest=schema.object({latestSeq:seq.nullable(),excluded:schema.array(seq)});
  const eligibility=schema.object({openTurn:seq.nullable(),seenUser:schema.boolean(),admissions:schema.record(schema.string(),schema.boolean()),view:latest});
  await ctx.sessionProjections.register({key:LATEST_PROJECTION,stateVersion:2,stateSchema:eligibility,init:initialEligibility,
    apply:foldEligibility,wire:{viewSchema:latest,view:state=>state.view}});
  ctx.on('agent/created',({agent})=>recoverCurrent(agent,ctx));
  const identified=operation=>(context,input,signal)=>{
    if(typeof input?.messageId!=='string'||!input.messageId)throw Object.assign(new Error('stale'),{editCode:'stale'});
    return operation(context,input,signal,requireLiveViews);
  };
  ctx.effect(()=>ctx.connection.fetch.register({path:'/api/dsh-inline-edit/current',methods:['POST'],
    requestBody:'streaming',fetch:request=>handleReuseRequest(ctx,request,identified(editCurrent),30*1024*1024)}));
  ctx.effect(()=>ctx.connection.fetch.register({path:'/api/dsh-inline-edit/plan',methods:['POST'],
    requestBody:'streaming',fetch:request=>handleReuseRequest(ctx,request,identified(planEdit))}));
  ctx.effect(()=>ctx.connection.fetch.register({path:'/api/dsh-inline-edit/fork-files',methods:['POST'],
    requestBody:'streaming',fetch:request=>handleReuseRequest(ctx,request,identified(forkWithOriginalFiles))}));
  ctx.effect(()=>ctx.connection.fetch.register({path:'/api/dsh-inline-edit/reuse-file',methods:['POST'],
    requestBody:'streaming',fetch:request=>handleReuseRequest(ctx,request,identified(reuseOriginalFile))}));
}
