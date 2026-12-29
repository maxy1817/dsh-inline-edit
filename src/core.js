/** Native message editing. Source logs are never mutated. */
import {fileLabel,trackTransfer,uploadFailure} from './transfer.js';
export const MAX_TEXT_LENGTH = 200_000;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const MAX_ATTACHMENTS = 32;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export class EditError extends Error {
  constructor(code, details = {}) { super(code); this.name = 'EditError'; this.code = code; Object.assign(this, details); }
}
export function contentView(data) {
  const text = [], attachments = [], extraBlocks = [];
  for (const block of Array.isArray(data.content) ? data.content : []) {
    if (block?.type === 'text' && typeof block.text === 'string') text.push(block.text);
    else if (block?.type === 'image' && block.attachment) attachments.push({ type: 'image', image: { attachment: block.attachment } });
    else if (block?.type === 'file' && block.attachment) attachments.push({ type: 'file', file: block.attachment });
    else extraBlocks.push(block);
  }
  return { text: text.join(''), attachments, extraBlocks, ...(data.referenceLabels ? { referenceLabels: data.referenceLabels } : {}) };
}
export function originalAttachments(data) {
  return (Array.isArray(data.content) ? data.content : []).flatMap((block, index) => ['file','image'].includes(block?.type) && block.attachment && typeof block.attachment.attachmentId === 'string' && Number.isSafeInteger(block.attachment.bytes) && block.attachment.bytes >= 0 ? [{
    key: 'original:' + index, origin: 'original', type: block.type, index,
    ref: block.attachment, name: block.attachment.name || 'image', size: block.attachment.bytes,
  }] : []);
}
export function newAttachment(file, key) {
  const extension = file.name.split('.').pop()?.toLowerCase();
  const mediaType = file.type || ({ png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif' }[extension]);
  return { key, origin:'new', type: IMAGE_TYPES.has(mediaType) ? 'image' : 'file', file, mediaType, name:file.name || 'attachment', size:file.size };
}
export function editRestriction(node) {
  if(node?.data?.source?.principal!==undefined)return 'unsupported';
  if (!['user','steering'].includes(node?.kind) || !Number.isSafeInteger(node.data?.seq) || node.data.seq < 1) return 'unsupported';
  if (!Array.isArray(node.data.content) || !node.data.content.length) return 'unsupported';
  if (node.data.referenceLabels?.length || node.data.skillNames?.length) return 'references';
  for (const block of node.data.content) {
    if (block?.type === 'text' && typeof block.text === 'string') continue;
    if (['image','file'].includes(block?.type) && typeof block.attachment?.attachmentId === 'string'
      && Number.isSafeInteger(block.attachment.bytes) && block.attachment.bytes >= 0) continue;
    return 'unsupported';
  }
  return null;
}
export function sessionRestriction(snapshot) {
  if (!snapshot || snapshot.openState !== 'open' || snapshot.removed) return 'notReady';
  if (snapshot.subagent) return 'subagent';
  if (snapshot.running || snapshot.awaitingFirstTurn || snapshot.pendingSubmissions?.length) return 'running';
  return null;
}
export function validateAttachments(attachments, data) {
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) throw new EditError('attachmentCount');
  let total = 0, images = 0; const keys = new Set();
  for (const item of attachments) {
    if (keys.has(item.key)) throw new EditError('unsupported'); keys.add(item.key);
    if (!['image','file'].includes(item.type) || !Number.isSafeInteger(item.size) || item.size < 0) throw new EditError('unsupported');
    if (item.origin === 'original') {
      const block = data.content[item.index];
      if (block?.type !== item.type || block.attachment?.attachmentId !== item.ref?.attachmentId || block.attachment?.name !== item.ref?.name || block.attachment?.bytes !== item.size) throw new EditError('unsupported');
    } else if (item.origin !== 'new' || item.file?.size !== item.size || typeof item.file.arrayBuffer !== 'function') throw new EditError('unsupported');
    if (item.size > MAX_FILE_BYTES) throw new EditError('fileSize',{fileName:fileLabel(item.name)});
    total += item.size; if (item.type === 'image') images += item.size;
  }
  if (total > MAX_TOTAL_BYTES) throw new EditError('totalSize');
  if (images > MAX_IMAGE_BYTES) throw new EditError('imageSize');
}
export function toBase64(bytes) {
  let binary = '';
  for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
function orderedEditContent(parts, text, attachments) {
  if (parts === undefined) return text ? [{type:'text',text}, ...attachments] : attachments;
  if (!Array.isArray(parts) || parts.length > MAX_ATTACHMENTS * 2 + 1) throw new EditError('unsupported');
  const remaining = new Map(attachments.map(item => [item.key, item]));
  const ordered = [], textSegments = [];
  for (const part of parts) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      textSegments.push(part.text);
      if (part.text) ordered.push({type:'text',text:part.text});
      continue;
    }
    if (part?.type !== 'attachment' || !remaining.has(part.key)) throw new EditError('unsupported');
    ordered.push(remaining.get(part.key));
    remaining.delete(part.key);
  }
  if (remaining.size || textSegments.join('') !== text) throw new EditError('unsupported');
  return ordered;
}
async function prepareContent(items, source, api, check, report) {
  const prepared = [];
  for (const item of items) {
    check();
    if (item.type !== 'image') { prepared.push(item); continue; }
    const fileName=fileLabel(item.name);
    const image=await trackTransfer(report,{phase:'image',name:fileName},async()=>{
      try {
        if (item.origin==='original') return await api.readImage(source,item.ref);
        return {attachment:{mediaType:item.mediaType,name:item.name},data:new Uint8Array(await item.file.arrayBuffer())};
      } catch (error) {
        if (error instanceof EditError) {error.fileName=fileName;throw error;}
        if (item.origin==='new') throw new EditError('uploadUnreadable',{fileName});
        throw error;
      }
    });
    check();
    if (!(image?.data instanceof Uint8Array) || image.data.byteLength !== item.size) throw new EditError('imageRead',{fileName});
    if (!IMAGE_TYPES.has(image.attachment?.mediaType)) throw new EditError('imageType',{fileName});
    prepared.push({ type:'image',mediaType:image.attachment.mediaType,data:toBase64(image.data),...(image.attachment.name ? {name:image.attachment.name}:{}) });
  }
  return prepared;
}
/** One click creates one branch and makes at most one prompt attempt. */
export function createEditCoordinator(api) {
  const busy = new Set(), lifetime = new AbortController();
  function check() { if (lifetime.signal.aborted) throw new EditError('disposed'); }
  return {
    dispose() { lifetime.abort(); },
    async save({sessionId,node,text,attachments=originalAttachments(node.data),parts,mode='branch',requestId,onProgress}) {
      check();
      const restriction = editRestriction(node); if (restriction) throw new EditError(restriction);
      if (typeof text !== 'string' || (!text.trim() && !attachments.length)) throw new EditError('empty');
      if (text.length > MAX_TEXT_LENGTH) throw new EditError('tooLong');
      validateAttachments(attachments,node.data);
      const ordered = orderedEditContent(parts, text, attachments);
      const count=ordered.filter(item=>item.type==='file' && item.origin==='new').length;
      let index=0;
      async function upload(targetId,item) {
        const info={phase:'upload',index:++index,count,name:fileLabel(item.name),total:item.file.size};
        try {
          const receipt=await trackTransfer(onProgress,info,progress=>api.uploadFile(targetId,item.file,lifetime.signal,progress));
          check();
          if (typeof receipt?.receiptId!=='string' || !receipt.receiptId) throw new EditError('fileUpload',{reason:'uploadInvalidReceipt'});
          return receipt.receiptId;
        } catch (error) {
          if (error instanceof EditError && error.code==='disposed') throw error;
          const reason=error instanceof EditError && error.reason ? error.reason : uploadFailure(error);
          throw new EditError('fileUpload',{fileName:info.name,index:info.index,count,reason});
        }
      }
      const messageId=node.data.messageId;
      if (busy.has(sessionId)) throw new EditError('duplicate');
      busy.add(sessionId); let childId, stage='prepare';
      try {
        return await api.using(sessionId,async source => {
          check(); const reason=sessionRestriction(source.getSnapshot()); if (reason) throw new EditError(reason);
          if (mode === 'current') {
            if (node.kind !== 'user') throw new EditError('steeringCurrent');
            const plan=await api.planCurrent(sessionId,node.data.seq,lifetime.signal,messageId);
            const content=[];
            for (const item of ordered) {
              check();
              if (item.type==='text') content.push(item);
              else if (item.origin==='original') content.push({type:'original',index:item.index});
              else if (item.type==='file') {
                content.push({type:'file',receiptId:await upload(sessionId,item)});
              } else {
                const [image]=await prepareContent([item],source,api,check,onProgress); content.push(image);
              }
            }
            check(); stage='current';
            const images=content.some(block=>block.type==='image');
            return await api.editCurrent({sourceId:sessionId,seq:node.data.seq,messageId,tail:plan.tail,requestId,content},lifetime.signal,images?onProgress:undefined);
          }
          const atSeq = api.resolveBoundary ? await api.resolveBoundary(sessionId, node.data.seq, lifetime.signal,messageId) : node.data.seq - 1;
          if (!Number.isSafeInteger(atSeq) || atSeq < 0 || atSeq >= node.data.seq) throw new EditError('unsupported');
          const prepared=await prepareContent(ordered,source,api,check,onProgress);
          check(); const latestReason=sessionRestriction(source.getSnapshot()); if (latestReason) throw new EditError(latestReason);
          stage='fork';
          // atSeq is inclusive; seq itself would retain the old prompt.
          const indexes = prepared.filter(item => item.type === 'file' && item.origin === 'original').map(item => item.index);
          let retainedReceipts;
          if (indexes.length && api.forkWithFiles) {
            const branch=await trackTransfer(onProgress,{phase:'reuse',count:indexes.length},()=>
              api.forkWithFiles({sourceId:sessionId,seq:node.data.seq,messageId,atSeq,indexes},lifetime.signal));
            if (typeof branch?.childId !== 'string' || !branch.childId || branch.childId===sessionId) throw new EditError('failed');
            childId = branch.childId;
            stage = 'attachments';
            if (branch.error==='fileRead' && indexes.includes(branch.failedIndex)) {
              throw new EditError('fileRead',{fileName:fileLabel(node.data.content[branch.failedIndex].attachment.name)});
            }
            if (!Array.isArray(branch.receiptIds) || branch.receiptIds.length !== indexes.length
              || branch.receiptIds.some(id => typeof id !== 'string' || !id)) throw new EditError('fileRead');
            retainedReceipts = new Map(indexes.map((index, i) => [index, branch.receiptIds[i]]));
            check();
            stage = 'open';
            await api.refreshSessions(childId);
          } else {
            childId = await api.fork(sessionId,atSeq);
            if(typeof childId!=='string'||!childId||childId===sessionId){childId=undefined;throw new EditError('failed');}
          }
          check(); stage='open';
          return await api.using(childId,async child => {
            check(); if (sessionRestriction(child.getSnapshot())) throw new EditError('notReady');
            stage='attachments'; const content=[];
            for (const item of prepared) {
              check();
              if (item.type!=='file') { content.push(item); continue; }
              let receiptId = item.origin === 'original' ? retainedReceipts?.get(item.index) : undefined;
              if (receiptId === undefined) {
                receiptId = item.origin === 'original'
                  ? (await api.reuseFile({sourceId:sessionId,childId,seq:node.data.seq,messageId,index:item.index},lifetime.signal)).receiptId
                  : await upload(childId,item);
              }
              check(); content.push({type:'file',receiptId});
            }
            check(); stage='prompt';
            if (content.some(block=>block.type==='image')) {
              await trackTransfer(onProgress,{phase:'message'},()=>api.prompt(child,content,lifetime.signal));
            } else await api.prompt(child,content,lifetime.signal);
            return {childId,sourceId:sessionId,atSeq};
          });
        });
      } catch (error) {
        if (error instanceof EditError) { if (childId) error.childId=childId; error.stage=stage; throw error; }
        throw new EditError(mode==='current' ? (stage==='current'?'currentUncertain':'currentFailed') : childId ? 'branchFailed':'failed',{childId,stage});
      } finally { busy.delete(sessionId); }
    },
  };
}
// Only the current endpoint's explicit rejection codes may release the UI's
// pending guard. An intermediary response says nothing about a committed edit.
const CURRENT_REJECTIONS = new Set(['unsupported','subagent','stale','compacted','supplemental','latestOnly',
  'steeringCurrent','running','notReady','tooLong','imageSize','fileUpload','fileSize','imageModel','totalSize','empty','currentFailed']);
export function nativeAdapter(ctx) {
  async function exchange(path, request, signal, report) {
    const body=new Blob([JSON.stringify(request)],{type:'application/json'});
    const post=onProgress=>ctx.fileUpload.post({path,body,headers:{'content-type':'application/json'},signal,onProgress});
    const response=report ? await trackTransfer(report,{phase:'message',total:body.size},post) : await post();
    return {status:response.status, result:JSON.parse(response.body)};
  }
  async function post(path, request, signal) {
    const {status,result} = await exchange(path,request,signal);
    if (status !== 200 || result?.ok !== true) throw new EditError(result?.error ?? 'fileRead');
    return result.value;
  }
  return {
    planCurrent(sourceId,seq,signal,messageId) { return post('api/dsh-inline-edit/plan',{sourceId,seq,messageId,mode:'current'},signal); },
    async editCurrent(request,signal,report) {
      let reply;
      try { reply=await exchange('api/dsh-inline-edit/current',request,signal,report); }
      catch { throw new EditError('currentUncertain'); }
      const {status,result}=reply;
      if (status===200 && result?.ok===true && result.value?.accepted===true && result.value.sessionId===request.sourceId) {
        return {sessionId:request.sourceId,accepted:true};
      }
      if (status===400 && result?.ok===false && CURRENT_REJECTIONS.has(result.error)) throw new EditError(result.error);
      if (status===413 && result?.ok===false && result.error==='requestTooLarge') throw new EditError('currentFailed');
      throw new EditError('currentUncertain');
    },
    async resolveBoundary(sourceId, seq, signal,messageId) {
      try { return (await post('api/dsh-inline-edit/plan', {sourceId,seq,messageId}, signal)).atSeq; }
      catch (error) {
        if (error instanceof EditError && error.code==='queuedBranch') throw error;
        throw new EditError('failed');
      }
    },
    using(id,operation) { return ctx.sessions.using(id,{source:'controllerOperation'},async reference => operation((await reference.ready).session)); },
    fork(sessionId,atSeq) { return ctx.sessions.fork({sessionId,atSeq,increaseTitle:false,allowMigration:false}); },
    forkWithFiles(request,signal) { return post('api/dsh-inline-edit/fork-files',request,signal); },
    async refreshSessions(childId) {
      await ctx.sessions.refresh();
      // An in-flight list refresh may have started before the Host fork.
      if (!ctx.sessions.list.getSnapshot().byId[childId]) await ctx.sessions.refresh();
    },
    async readImage(session,attachment) {
      let result = await session.readAttachment(attachment);
      // DSH 0.2.1 only accepts an ID. Both reads use the source session's
      // authorization and the same attachment from the original message.
      if (!result.ok && ['gateway/input-invalid','gateway/arguments-invalid'].includes(result.error?.code)) {
        result = await session.readAttachment(attachment.attachmentId);
      }
      if (!result.ok) throw new EditError('imageRead');
      return result.value;
    },
    async uploadFile(childId,file,signal,onProgress) {
      let result;
      try { result=await ctx.fileUpload.upload(childId,file,file.name || undefined,signal,onProgress); }
      catch (error) { throw new EditError('fileUpload',{reason:signal?.aborted?'uploadCancelled':uploadFailure(error)}); }
      if (result?.ok===false) throw new EditError('fileUpload',{reason:uploadFailure(result.error)});
      if (result?.ok!==true || typeof result.value?.receiptId!=='string' || !result.value.receiptId) {
        throw new EditError('fileUpload',{reason:'uploadInvalidReceipt'});
      }
      return result.value;
    },
    async reuseFile(request,signal) {
      // DSH rc.3's public FileUploadRuntime.post uses the authenticated desktop/browser carrier.
      const value = await post('api/dsh-inline-edit/reuse-file',request,signal);
      if (!value?.receiptId) throw new EditError('fileRead');
      return value;
    },
    async prompt(session,content,signal) {
      const result=await session.prompt(content,'queue',signal); if (!result.ok) throw new EditError('promptRejected');
    },
  };
}
