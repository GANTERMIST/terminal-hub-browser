import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createContext,runInContext} from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import {MAX_STAGED_FILE,UPLOAD_CHUNK_BYTES} from '../extension/extra-rules.mjs';
import {transferFile} from '../extension/upload-transfer.mjs';

const code=await readFile(new URL('../extension/page.js',import.meta.url),'utf8');
function makePage(){
  const url=new URL('https://example.test/attachment');
  const handlers=[],events=[];
  const doc={nodeType:9,location:url,title:'Synthetic fixture',body:{},
    getElementById:()=>null,createTreeWalker:()=>({nextNode:()=>null}),createRange:()=>({})};
  const el={tagName:'INPUT',type:'file',name:'document',id:'document',autocomplete:'',accept:'',
    readOnly:false,isConnected:true,ownerDocument:doc,form:{action:url.href,method:'post'},
    checkVisibility:()=>true,closest:()=>null,matches:()=>false,labels:[{innerText:'Attach document'}],
    getAttribute:name=>name==='type'?'file':name==='name'?'document':null,
    getRootNode:()=>doc,contains:x=>x===el,
    getClientRects:()=>[{left:10,top:10,right:200,bottom:40}],
    dispatchEvent:e=>events.push(e.type)};
  doc.querySelectorAll=()=>[el];
  doc.elementFromPoint=()=>el;
  class DataTransfer{
    constructor(){this.files=[];this.items={add:f=>this.files.push(f)}}
  }
  const ctx=createContext({document:doc,location:url,URL,Blob,File,DataTransfer,Event,Uint8Array,atob,Date,setTimeout,clearTimeout,scrollY:0,innerHeight:800,innerWidth:1000,NodeFilter:{SHOW_TEXT:4},chrome:{runtime:{id:'fixture',getURL:p=>'chrome-extension://fixture/'+p,onMessage:{addListener:fn=>handlers.push(fn)}}}});
  runInContext('globalThis.window=globalThis;document.defaultView=window;',ctx);
  runInContext(code,ctx);
  const grantId=randomUUID();
  const send=(operation,params,extra={})=>{
    let result;
    handlers[0]({channel:'my-codex-browser-page-1.4',operation,params,grantId,href:url.href,until:Date.now()+3500,...extra},{id:'fixture',url:'chrome-extension://fixture/worker.js'},r=>{result=r});
    if(!result?.ok)throw Error(result?.error??'No response');
    return result.data;
  };
  send('bind',{});
  const snap=send('snapshot',{}, {snapshotId:randomUUID()});
  assert.equal(snap.elements[0].action,'upload');
  return {send,el,events,reference:{snapshot_id:snap.snapshot_id,ref:snap.elements[0].ref},origin:url.origin};
}
test('100 MiB synthetic file is attached in 50 bounded slices, with correct hash',async()=>{
  const {send,el,events,reference,origin}=makePage();
  const chunk=Buffer.alloc(UPLOAD_CHUNK_BYTES,0x5a);
  const n=MAX_STAGED_FILE/UPLOAD_CHUNK_BYTES;
  const blob=new Blob(Array(n).fill(chunk),{type:'application/octet-stream'});
  const expected=createHash('sha256');for(let i=0;i<n;i++)expected.update(chunk);
  let count=0;
  const started=Date.now();
  const result=await transferFile({file:{id:randomUUID(),name:'synthetic.bin',size:blob.size,type:blob.type,origin,blob},reference,
    send:async(op,p)=>{if(op==='upload_chunk'){count++;assert.equal(el.files,undefined);assert.ok(p.base64.length<=4*Math.ceil(UPLOAD_CHUNK_BYTES/3))}return send(op,p)},
    guard:async()=>{}});
  assert.equal(result.size,MAX_STAGED_FILE);
  assert.equal(count,50);
  assert.equal(el.files[0].size,MAX_STAGED_FILE);
  const actual=createHash('sha256');for await(const piece of el.files[0].stream())actual.update(piece);
  assert.equal(actual.digest('hex'),expected.digest('hex'));
  assert.deepEqual(events,['input','change']);
  console.log('Synthetic 100 MiB transfer verified in '+(Date.now()-started)+' ms');
});
test('revocation interrupts transfer before any file is attached',async()=>{
  const {send,el,events,reference,origin}=makePage();
  const blob=new Blob([Buffer.alloc(UPLOAD_CHUNK_BYTES+1)]);
  let allowed=true;
  await assert.rejects(transferFile({file:{id:randomUUID(),name:'dummy.bin',size:blob.size,type:'application/octet-stream',origin,blob},reference,
    send:async(op,p)=>{const r=send(op,p);if(op==='upload_chunk')allowed=false;return r},
    guard:async()=>{if(!allowed)throw Error('Permission revoked')}}),/revoked/);
  assert.equal(el.files,undefined);
  assert.equal(events.length,0);
});
test('over-limit file cannot start transfer',async()=>{
  let called=false;
  const blob=new Blob([Buffer.alloc(MAX_STAGED_FILE+1)]);
  await assert.rejects(transferFile({file:{blob,size:blob.size},reference:{},send:async()=>{called=true},guard:async()=>{}}),/size/);
  assert.equal(called,false);
});
test('incomplete or changed destination cannot attach a file',()=>{
  const {send,el,reference,origin}=makePage();
  const id=randomUUID();
  send('upload_begin',{...reference,transfer_id:id,file:{name:'dummy.bin',type:'',size:4,origin}});
  assert.throws(()=>send('upload_commit',{transfer_id:id}),/Incomplete/);
  assert.equal(el.files,undefined);
});
