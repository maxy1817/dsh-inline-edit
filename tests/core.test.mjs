import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildForkSeed } from '@deepseek-ai/dsh-session';
import { createEditCoordinator, originalAttachments, newAttachment, nativeAdapter, editRestriction } from '../src/core.js';
const ready=()=>({openState:'open',running:false,pendingSubmissions:[]});
const text={type:'text',text:'原始问题'};
const file={type:'file',attachment:{attachmentId:'abc',name:'old.txt',bytes:3}};
const image={type:'image',attachment:{attachmentId:'img',name:'old.png',mediaType:'image/png',bytes:3}};
function fixture(content=[text]) {
 const node={kind:'user',data:{seq:3,time:1,messageId:'durable-id',content}};
 const events=[{seq:0,time:1,type:'session/start',data:{}},{seq:1,time:1,type:'user/message',data:{content:[{type:'text',text:'earlier'}]}},{seq:2,time:1,type:'turn/end',data:{}},{seq:3,time:1,type:'user/message',data:{content}},{seq:4,time:1,type:'assistant/message',data:{content:'old answer'}}];
 const before=structuredClone(events), calls=[]; let seeded;
 const api={
  using:async(id,fn)=>fn({id,getSnapshot:ready}),
  fork:async(id,seq)=>{calls.push(['fork',id,seq]); seeded=buildForkSeed(events,seq);return 'child';},
  readImage:async(s,attachment)=>{calls.push(['image',attachment.attachmentId]);return {attachment,data:new Uint8Array([1,2,3])};},
  uploadFile:async(id,f)=>{calls.push(['upload',id,f.name]);return {receiptId:'new-receipt'};},
  reuseFile:async r=>{calls.push(['reuse',r]);return {receiptId:'old-receipt'};},
  prompt:async(s,c)=>{calls.push(['prompt',s.id,c]);},
 };
 return {node,events,before,api,calls,get seeded(){return seeded;},save(args){return createEditCoordinator(api).save({sessionId:'source',node,text:'新问题',...args});}};
}
test('text edit forks at seq-1 with real DSH fork builder, retains history, source immutable',async()=>{
 const f=fixture();await f.save();
 assert.deepEqual(f.calls[0],['fork','source',2]);
 assert.deepEqual(f.seeded.slice(0,3),f.events.slice(0,3));
 assert.equal(f.seeded.some(e=>e.type==='user/message'&&e.seq===3),false);
 assert.deepEqual(f.events,f.before);assert.equal(f.calls.filter(x=>x[0]==='prompt').length,1);
});
test('text-only edit preserves original file and image',async()=>{
 const f=fixture([file,text,image]);await f.save();
 const parts=f.calls.find(x=>x[0]==='prompt')[2];
 assert.deepEqual(parts,[{type:'text',text:'新问题'},{type:'file',receiptId:'old-receipt'},{type:'image',name:'old.png',mediaType:'image/png',data:'AQID'}]);
});
test('attachment-only remove sends unchanged text and never reads removed bytes',async()=>{
 const f=fixture([text,file,image]);await f.save({text:text.text,attachments:[]});
 assert.deepEqual(f.calls.map(x=>x[0]),['fork','prompt']);
 assert.deepEqual(f.calls[1][2],[text]);
});
test('attachment-only replacement uploads to child, retained attachment reauthorized',async()=>{
 const f=fixture([text,file,image]);
 const attachments=[originalAttachments(f.node.data)[1],newAttachment(new File(['new'],'new.txt'),'new:1')];
 await f.save({text:text.text,attachments});
 const parts=f.calls.find(x=>x[0]==='prompt')[2];
 assert.equal(parts[0].text,text.text);assert.equal(parts.at(-1).receiptId,'new-receipt');
 assert.deepEqual(f.calls.find(x=>x[0]==='upload'),['upload','child','new.txt']);
 assert.equal(f.calls.some(x=>x[0]==='reuse'),false);
});
test('new files and images can be added without modifying text',async()=>{
 const f=fixture();await f.save({text:text.text,attachments:[
 newAttachment(new File(['abc'],'new.txt'),'new:1'),newAttachment(new File([new Uint8Array([1,2,3])],'new.png',{type:'image/png'}),'new:2')]});
 const parts=f.calls.find(x=>x[0]==='prompt')[2];assert.equal(parts.length,3);assert.equal(parts[2].data,'AQID');
});
test('attachment-only message with empty text is accepted',async()=>{
 const f=fixture([file]);await f.save({text:'',attachments:[newAttachment(new File(['x'],'x.txt'),'new:1')]});
 assert.deepEqual(f.calls.find(x=>x[0]==='prompt')[2],[{type:'file',receiptId:'new-receipt'}]);
});
for (const [label,args,code] of [['empty',{text:' ',attachments:[]},'empty'],['oversize text',{text:'x'.repeat(200001)},'tooLong']]) {
 test(label+' is rejected before mutating host',async()=>{const f=fixture();await assert.rejects(f.save(args),{code});assert.equal(f.calls.length,0);});
}
for (const [name,content] of [
 ['text',[text]],['text and file',[text,file]],['text and image',[text,image]],
 ['file-only',[file]],['image-only',[image]],
]) {
 const draft=content.filter(part=>part.type==='text').map(part=>part.text).join('');
 test(`unchanged ${name} message can be regenerated in branch mode`,async()=>{
  const f=fixture(content);await f.save({text:draft});
  const prompts=f.calls.filter(x=>x[0]==='prompt');assert.equal(prompts.length,1);
  assert.equal(prompts[0][1],'child');
  assert.deepEqual(prompts[0][2],content.map(part=>part.type==='text'?part:part.type==='file'
   ? {type:'file',receiptId:'old-receipt'}
   : {type:'image',name:'old.png',mediaType:'image/png',data:'AQID'}));
  assert.deepEqual(f.calls.find(x=>x[0]==='fork'),['fork','source',2]);
  assert.deepEqual(f.seeded.slice(0,3),f.before.slice(0,3));
  assert.deepEqual(f.seeded.filter(event=>['user/message','assistant/message'].includes(event.type)),[f.before[1]]);
  assert.deepEqual(f.events,f.before);
 });
 test(`unchanged ${name} message reaches current endpoint`,async()=>{
  const f=fixture(content);f.api.planCurrent=async()=>({tail:4});
  f.api.editCurrent=async request=>{f.calls.push(['current',request]);return {sessionId:'source'};};
  assert.deepEqual(await f.save({text:draft,mode:'current',requestId:'retry'}),{sessionId:'source'});
  assert.deepEqual(f.calls,[['current',{sourceId:'source',seq:3,messageId:'durable-id',tail:4,requestId:'retry',
   content:content.map((part,index)=>part.type==='text'?part:{type:'original',index})}]]);
  assert.deepEqual(f.events,f.before);
 });
}
test('unchanged attachment retry still rejects a running source',async()=>{
 const f=fixture([file]);f.api.using=async(_,fn)=>fn({getSnapshot:()=>({...ready(),running:true})});
 await assert.rejects(f.save({text:''}),{code:'running'});assert.equal(f.calls.length,0);
});
test('running source is rejected before fork',async()=>{
 const f=fixture();f.api.using=async(_,fn)=>fn({getSnapshot:()=>({...ready(),running:true})});
 await assert.rejects(f.save(),{code:'running'});assert.equal(f.calls.length,0);
});
test('a fork response naming the source cannot submit to the original session',async()=>{
 const f=fixture();
 f.api.fork=async()=> 'source';
 await assert.rejects(f.save(),{code:'failed'});
 assert.equal(f.calls.length,0);
});
test('double send makes at most one fork/prompt',async()=>{
 const f=fixture(), coordinator=createEditCoordinator(f.api);let release;
 f.api.fork=()=>new Promise(r=>{release=r;});
 const first=coordinator.save({sessionId:'source',node:f.node,text:'a'});
 await Promise.resolve();await Promise.resolve();
 await assert.rejects(coordinator.save({sessionId:'source',node:f.node,text:'b'}),{code:'duplicate'});
 release('child');await first;assert.equal(f.calls.filter(x=>x[0]==='prompt').length,1);
});
test('image read failure does not create branch',async()=>{
 const f=fixture([text,image]);f.api.readImage=async()=>{throw Error('secret/path');};
 await assert.rejects(f.save(),e=>e.code==='failed'&&!e.message.includes('secret'));assert.equal(f.calls.length,0);
});
test('native adapter does not retry a denied image read with a different argument shape',async()=>{
 const calls=[];
 const session={readAttachment:async attachment=>{
  calls.push(attachment);
  return {ok:false,error:{code:'remote-access/denied'}};
 }};
 await assert.rejects(nativeAdapter({}).readImage(session,image.attachment),{code:'imageRead'});
 assert.deepEqual(calls,[image.attachment]);
});
test('file upload failure retains child recovery identity without sending prompt',async()=>{
 const f=fixture();f.api.uploadFile=async()=>{throw Error('transport');};
 await assert.rejects(f.save({attachments:[newAttachment(new File(['x'],'x.txt'),'new:1')]}),e=>e.childId==='child'&&e.stage==='attachments');
 assert.equal(f.calls.some(x=>x[0]==='prompt'),false);
});
for (const mode of ['branch','current']) {
 test(mode+' reports only new file uploads in message order and ignores late progress',async()=>{
  const f=fixture([text,file,image]),progress=[],uploads=[];
  const [oldFile,oldImage]=originalAttachments(f.node.data);
  const a=newAttachment(new File(['abc'],'A.csv'),'new:a');
  const b=newAttachment(new File(['12345'],'B.csv'),'new:b');
  const png=newAttachment(new File(['img'],'new.png',{type:'image/png'}),'new:png');
  const parts=[text,...[oldImage,b,oldFile,png,a].map(({key})=>({type:'attachment',key}))];
  f.api.planCurrent=async()=>({tail:4});
  f.api.editCurrent=async request=>{f.calls.push(['current',request.sourceId,request.content]);};
  let reportFirst;
  f.api.uploadFile=nativeAdapter({fileUpload:{upload:async(id,body,name,signal,report)=>{
   uploads.push([id,name,body.size,signal instanceof AbortSignal]);
   reportFirst?.({loaded:4});
   report({loaded:1});
   // A host may resolve the first receipt before its remaining byte callbacks arrive.
   if (name==='B.csv') reportFirst=report;
   else report({loaded:body.size,total:body.size});
   return {ok:true,value:{receiptId:'receipt-'+name}};
  }}}).uploadFile;
  await f.save({mode,text:text.text,attachments:[a,b,png,oldFile,oldImage],parts,onProgress:event=>progress.push(event)});
  reportFirst({loaded:5});
  const target=mode==='branch'?'child':'source';
  assert.deepEqual(uploads,[[target,'B.csv',5,true],[target,'A.csv',3,true]]);
  const first={phase:'upload',index:1,count:2,name:'B.csv',total:5};
  const second={phase:'upload',index:2,count:2,name:'A.csv',total:3};
  assert.deepEqual(progress.filter(event=>event?.phase==='upload'),[
   {...first,loaded:null},{...first,loaded:1},
   {...second,loaded:null},{...second,loaded:1},{...second,loaded:3},
  ]);
  assert.equal(progress.at(-1),null);
  const submitted=f.calls.find(([action])=>action===(mode==='branch'?'prompt':'current'))[2];
  assert.deepEqual([submitted[2].receiptId,submitted[5].receiptId],['receipt-B.csv','receipt-A.csv']);
 });
 test(mode+' stops on the rejected file without exposing host details or a previous receipt',async()=>{
  const f=fixture(),uploads=[],progress=[];
  const attachments=['A.csv','C:/private/B.csv','C.csv'].map(name=>newAttachment(new File(['abc'],name),name));
  f.api.planCurrent=async()=>({tail:4});
  f.api.editCurrent=async()=>{f.calls.push(['current']);};
  f.api.uploadFile=nativeAdapter({fileUpload:{upload:async(id,body)=>{
   uploads.push(body.name);
   if (body.name==='A.csv') return {ok:true,value:{receiptId:'private-receipt'}};
   return {ok:false,error:{code:'unknown',message:'C:/private/B.csv private-receipt'}};
  }}}).uploadFile;
  await assert.rejects(f.save({mode,attachments,onProgress:event=>progress.push(event)}),error=>{
   assert.equal(error.code,'fileUpload');assert.equal(error.fileName,'B.csv');
   assert.equal(error.index,2);assert.equal(error.count,3);
   assert.equal(error.reason,'uploadRejected');
   assert.equal(error.childId,mode==='branch'?'child':undefined);
   assert.doesNotMatch(error.message+JSON.stringify({error,progress}),/C:\/private|private-receipt/);
   return true;
  });
  assert.deepEqual(uploads,['A.csv','C:/private/B.csv']);
  assert.equal(f.calls.some(([action])=>action==='prompt'||action==='current'),false);
 });
}
test('native uploads distinguish size limits, network errors, cancellation and missing receipts',async()=>{
 const cases=[
  [new Error('file upload transport failed with HTTP 413'),'uploadTooLarge'],
  [{ok:false,error:{code:'session/attachment-invalid',details:{reason:'FILE_TOO_LARGE'}}},'uploadTooLarge'],
  [{ok:false,error:{code:'session/attachment-invalid',details:{reason:'ATTACHMENT_WRITE_FAILED'}}},'uploadWrite'],
  [{ok:false,error:{code:'session/attachment-invalid',details:{reason:'ATTACHMENT_CORRUPT'}}},'uploadCorrupt'],
  [{ok:false,error:{code:'session/attachment-invalid',details:{reason:'ATTACHMENT_NOT_FOUND'}}},'uploadUnreadable'],
  [{ok:false,error:{code:'gateway/internal'}},'uploadServer'],
  [new Error('background upload transport failed'),'uploadNetwork'],
  [new DOMException('Upload aborted','AbortError'),'uploadCancelled'],
  [{ok:true,value:{}},'uploadInvalidReceipt'],
 ];
 for (const [result,reason] of cases) {
  const f=fixture();
  f.api.uploadFile=nativeAdapter({fileUpload:{upload:async()=>{if (result instanceof Error) throw result;return result;}}}).uploadFile;
  await assert.rejects(f.save({attachments:[newAttachment(new File(['a'],'A.csv'),'new:a')]}),
   {code:'fileUpload',reason,fileName:'A.csv',childId:'child'});
 }
});
test('ambiguous prompt error is attempted once, with child recovery',async()=>{
 const f=fixture();let count=0;f.api.prompt=async()=>{count++;throw Error('connection');};
 await assert.rejects(f.save(),e=>e.childId==='child'&&e.stage==='prompt');assert.equal(count,1);
});
test('plugin disposal between fork and prompt prevents prompt',async()=>{
 const f=fixture(),c=createEditCoordinator(f.api);f.api.fork=async()=>{c.dispose();return 'child';};
 await assert.rejects(c.save({sessionId:'source',node:f.node,text:'a'}),{code:'disposed',childId:'child'});
 assert.equal(f.calls.some(x=>x[0]==='prompt'),false);
});
test('skills and references are explicitly refused, never silently omitted',()=>{
 const f=fixture();assert.equal(editRestriction({...f.node,data:{...f.node.data,skillNames:['test']}}),'references');
});
test('current media progress measures the posted body and never treats uploaded bytes as acceptance',async()=>{
 const events=[];let size,late;
 const api=nativeAdapter({fileUpload:{post:async({body,onProgress})=>{
  size=body.size;late=onProgress;onProgress({loaded:size});throw Error('lost reply');
 }}});
 const request={sourceId:'source',content:[{type:'text',text:'说明'},{type:'image',data:'YQ==',mimeType:'image/png'}]};
 await assert.rejects(api.editCurrent(request,new AbortController().signal,event=>events.push(event)),{code:'currentUncertain'});
 assert.equal(size,Buffer.byteLength(JSON.stringify(request)));
 late({loaded:size});
 assert.deepEqual(events,[{phase:'message',total:size,loaded:null},{phase:'message',total:size,loaded:size},null]);
});
test('current adapter confirms only explicit acceptance for the requested session',async()=>{
 const request={sourceId:'source'},signal=new AbortController().signal;
 const adapter=reply=>nativeAdapter({fileUpload:{post:async()=>({status:200,body:JSON.stringify(reply)})}});
 assert.deepEqual(await adapter({ok:true,value:{sessionId:'source',accepted:true}}).editCurrent(request,signal),{sessionId:'source',accepted:true});
 for (const reply of [{ok:true},{ok:true,value:{sessionId:'source'}},{ok:true,value:{sessionId:'source',accepted:false}},
   {ok:true,value:{sessionId:'other',accepted:true}},{ok:false,error:'stale'}]) {
   await assert.rejects(adapter(reply).editCurrent(request,signal),{code:'currentUncertain'});
 }
});
test('current submission distinguishes a known host rejection from an ambiguous transport reply',async()=>{
 const cases=[
   [{status:400,body:'{"ok":false,"error":"stale"}'},'stale'],
   [{status:413,body:'{"ok":false,"error":"requestTooLarge"}'},'currentFailed'],
   [{status:413,body:'{"ok":false}'},'currentUncertain'],
   [{status:413,body:'{"ok":false,"error":"currentUncertain"}'},'currentUncertain'],
   [{status:400,body:'{"ok":false,"error":"currentUncertain"}'},'currentUncertain'],
   [{status:400,body:'{"message":"bad gateway"}'},'currentUncertain'],
   [{status:400,body:'{"ok":false,"error":"unrecognized"}'},'currentUncertain'],
   [{status:502,body:'{"ok":false,"error":"stale"}'},'currentUncertain'],
   [{status:200,body:''},'currentUncertain'],
   [null,'currentUncertain'],
 ];
 for (const [reply,code] of cases) {
   const f=fixture();let sent=0;
   const api=nativeAdapter({fileUpload:{post:async()=>{sent++;if (!reply) throw Error('offline');return reply;}}});
   f.api.planCurrent=async()=>({tail:4});f.api.editCurrent=api.editCurrent;
   await assert.rejects(f.save({mode:'current',requestId:'request'}),{code,stage:'current'});
   assert.equal(sent,1,'uncertainty never triggers an automatic retry');
 }
});
test('native adapter uses authenticated carriers and forwards signal',async()=>{
 const calls=[],session={prompt:async(...a)=>{calls.push(a);return {ok:true,value:{accepted:true}};}};
 const ctx={sessions:{using:async(id,opts,fn)=>fn({ready:Promise.resolve({session})}),fork:async request=>{calls.push(request);return 'c';}},
 fileUpload:{upload:async(...a)=>{calls.push(a);return {ok:true,value:{receiptId:'r'}};},
 post:async r=>{calls.push([r.path,JSON.parse(await r.body.text())]);return {status:200,body:'{"ok":true,"value":{"receiptId":"old"}}'};} }};
 const api=nativeAdapter(ctx),signal=new AbortController().signal;
 await api.fork('s',2);assert.equal(calls[0].atSeq,2);
 await api.using('c',s=>api.prompt(s,[text],signal));assert.equal(calls[1][1],'queue');assert.equal(calls[1][2],signal);
 await api.reuseFile({sourceId:'s',childId:'c',seq:3,index:0},signal);
 assert.equal(calls[2][0],'api/dsh-inline-edit/reuse-file');
});
