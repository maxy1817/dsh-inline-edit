// Progress is scoped to one request. A late callback must never advance the next file.
export async function trackTransfer(report, info, operation) {
  if (!report) return operation(undefined);
  let active=true, previous=-1;
  function emit(value) {
    // A view that is going away must not change the outcome of a submission.
    try { report(value); } catch { /* ignore detached progress observers */ }
  }
  emit({...info,loaded:null});
  try {
    return await operation(event=>{
      const loaded=event?.loaded;
      if (!active || !Number.isSafeInteger(loaded) || loaded<0 || !info.total) return;
      // DSH may omit total. Use the byte size of the exact File or Blob we handed it.
      const bytes=Math.min(loaded,info.total);
      const percent=Math.floor(bytes*100/info.total);
      if (percent<=previous) return;
      previous=percent;
      emit({...info,loaded:bytes});
    });
  } finally {
    active=false;
    emit(null);
  }
}

// Never display raw transport messages, filesystem paths or server response bodies.
export function uploadFailure(error) {
  if (error?.name==='AbortError') return 'uploadCancelled';
  if (error?.name==='NotReadableError' || error?.name==='NotFoundError') return 'uploadUnreadable';
  if (error?.name==='TimeoutError') return 'uploadTimeout';
  const reason=error?.details?.reason ?? error?.code;
  const message=typeof error?.message==='string' ? error.message : '';
  const status=Number(/^file upload transport failed with HTTP ([0-9]{3})$/.exec(message)?.[1] ?? error?.status);
  if (status===413 || ['FILE_TOO_LARGE','TOO_LARGE','file-too-large','too-large'].includes(reason)) return 'uploadTooLarge';
  if (status===401 || status===403 || error?.code==='remote-access/denied') return 'uploadDenied';
  if (status===408 || status===504) return 'uploadTimeout';
  if (status===429) return 'uploadBusy';
  if (status>=500 && status<=599) return 'uploadServer';
  if (['INVALID_FILE_NAME','INVALID_NAME','invalid-name','invalid-file-name'].includes(reason)) return 'uploadInvalidName';
  if (['SESSION_NOT_FOUND','session/not-found'].includes(reason)) return 'uploadSession';
  if (reason==='ATTACHMENT_WRITE_FAILED') return 'uploadWrite';
  if (reason==='ATTACHMENT_CORRUPT') return 'uploadCorrupt';
  if (['ATTACHMENT_NOT_FOUND','ATTACHMENT_READ_FAILED'].includes(reason)) return 'uploadUnreadable';
  if (error?.code==='gateway/internal') return 'uploadServer';
  if (error?.name==='SyntaxError' || message.startsWith('file upload transport returned an invalid')) return 'uploadInvalidReceipt';
  if (error?.name==='NetworkError' || ['background upload transport failed','Failed to fetch','Network request failed'].includes(message)) return 'uploadNetwork';
  return 'uploadRejected';
}

export function fileLabel(name) {
  return String(name || 'attachment').split(/[\\/]/).at(-1) || 'attachment';
}
