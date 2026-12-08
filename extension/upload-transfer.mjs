// File slices are transferred within the browser, never through Terminal Hub or native MCP.
// Each request is small and the final attachment occurs only after a fresh permission check.
import {MAX_STAGED_FILE,UPLOAD_CHUNK_BYTES} from './extra-rules.mjs';
function encode(bytes){
  if(typeof bytes.toBase64==='function')return bytes.toBase64();
  let raw='';
  for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(raw);
}
export async function transferFile({file,reference,send,guard,transferId=crypto.randomUUID()}){
  if(!(file.blob instanceof Blob)||file.blob.size!==file.size||file.size>MAX_STAGED_FILE)throw Error('Invalid attachment size');
  const {blob,...meta}=file;
  let committed=false;
  try{
    await guard();
    await send('upload_begin',{...reference,transfer_id:transferId,file:meta});
    for(let offset=0;offset<file.size;offset+=UPLOAD_CHUNK_BYTES){
      await guard();
      const bytes=new Uint8Array(await blob.slice(offset,offset+UPLOAD_CHUNK_BYTES).arrayBuffer());
      await guard();
      const result=await send('upload_chunk',{transfer_id:transferId,offset,base64:encode(bytes)});
      if(result?.received!==offset+bytes.length)throw Error('Attachment slice mismatch');
    }
    await guard();
    const result=await send('upload_commit',{transfer_id:transferId});
    committed=true;
    return result;
  }finally{
    if(!committed){try{await send('upload_abort',{transfer_id:transferId})}catch{}}
  }
}
