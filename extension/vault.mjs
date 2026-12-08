// File access is authorized by the local user through Chromium's native pickers.
// Handles remain in extension-origin IndexedDB; file bytes never enter MCP replies.
import { safeHttpsOrigin, MAX_STAGED_FILE } from './extra-rules.mjs';
let dbPromise;
function db(){
  return dbPromise??=new Promise((resolve,reject)=>{
    const req=indexedDB.open('terminal-hub-upload-handles',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('handles',{keyPath:'id'});
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
async function request(mode,fn){
  const d=await db();
  return new Promise((resolve,reject)=>{
    const tx=d.transaction('handles',mode),req=fn(tx.objectStore('handles'));
    let result;
    req.onsuccess=()=>{result=req.result};
    tx.oncomplete=()=>resolve(result);
    tx.onabort=tx.onerror=()=>reject(tx.error??req.error??Error('File access storage failed'));
  });
}
const all=()=>request('readonly',s=>s.getAll());
export async function globalUploadEnabled(){
  const {uploadAllSites=false}=await chrome.storage.local.get('uploadAllSites');
  return uploadAllSites===true;
}
export async function uploadAllowed(origin){
  return safeHttpsOrigin(origin)===origin&&await globalUploadEnabled();
}
// Settings are only callable from a trusted extension settings page.
export async function setUploadPermission(allowed){
  if(typeof allowed!=='boolean')throw Error('Invalid setting');
  await chrome.storage.local.set({uploadAllSites:allowed});
}
export async function addHandle(handle){
  if(!['file','directory'].includes(handle?.kind)||typeof handle.name!=='string')throw Error('Invalid file picker result');
  if((await all()).length>=50)throw Error('Remove an old file or folder first');
  const id=crypto.randomUUID();
  await request('readwrite',s=>s.add({id,handle,name:handle.name,kind:handle.kind}));
  return id;
}
export async function removeStaged(id){await request('readwrite',s=>s.delete(id))}
export async function listLocalStaged(){
  return Promise.all((await all()).map(async x=>({id:x.id,name:x.name,kind:x.kind,permission:await x.handle.queryPermission({mode:'read'}).catch(()=> 'denied')})));
}
export async function renewPermission(id){
  const x=await request('readonly',s=>s.get(id));
  if(!x)throw Error('Source removed');
  return x.handle.requestPermission({mode:'read'});
}
export async function listStaged(origin){
  return await uploadAllowed(origin)?listLocalStaged():[];
}
export function safeParts(path){
  if(typeof path!=='string'||path.length>1024||path.includes('\\')||path.startsWith('/')||path.includes(':'))throw Error('Use a relative path inside an approved folder');
  const parts=path===''?[]:path.split('/');
  if(parts.length>32||parts.some(p=>!p||p==='.'||p==='..'||/[\u0000-\u001f]/.test(p)))throw Error('Invalid relative path');
  return parts;
}
async function source(id){
  const x=await request('readonly',s=>s.get(id));
  if(!x||await x.handle.queryPermission({mode:'read'})!=='granted')throw Error('Authorize this source in local extension settings');
  return x;
}
export async function listFolder(id,path,origin){
  if(!await uploadAllowed(origin))throw Error('Uploads are disabled');
  const x=await source(id);
  if(x.kind!=='directory')throw Error('Not a folder');
  let dir=x.handle;
  for(const name of safeParts(path??''))dir=await dir.getDirectoryHandle(name,{create:false});
  const entries=[];
  for await(const [name,handle] of dir.entries()){
    if(entries.length>=100)break;
    entries.push({name,kind:handle.kind});
  }
  if(!await uploadAllowed(origin))throw Error('Permission revoked');
  return {entries,limited:entries.length===100};
}
export async function readStaged(id,origin,path){
  if(!await uploadAllowed(origin))throw Error('Uploads are disabled');
  const x=await source(id);
  let fileHandle=x.handle;
  const parts=safeParts(path??'');
  if(x.kind==='directory'){
    if(!parts.length)throw Error('Specify a relative file path');
    let dir=x.handle;
    for(const name of parts.slice(0,-1))dir=await dir.getDirectoryHandle(name,{create:false});
    fileHandle=await dir.getFileHandle(parts.at(-1),{create:false});
  }else if(parts.length)throw Error('A selected file does not need a relative path');
  const f=await fileHandle.getFile();
  if(f.size>MAX_STAGED_FILE)throw Error('File exceeds the current 100 MiB attachment limit');
  if(!await sourceStillAllowed(id,origin))throw Error('Permission revoked');
  return {id,name:f.name,size:f.size,type:f.type.slice(0,120),origin,blob:f};
}
export async function sourceStillAllowed(id,origin){
  if(!await uploadAllowed(origin))return false;
  const entry=await request('readonly',s=>s.get(id));
  return !!entry&&await entry.handle.queryPermission({mode:'read'})==='granted';
}
