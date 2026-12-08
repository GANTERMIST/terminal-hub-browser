import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../extension/page.js', import.meta.url), 'utf8');
const href = 'https://apps.openedu.ru/learning/course/test';
const workerUrl = 'chrome-extension://test/worker.js';
function setup() {
  let listener;
  const document = {nodeType:9,title: 'Course', body: {}, querySelectorAll: selector => selector === 'iframe[src],frame[src]' ? [frame] : [], createTreeWalker: () => ({nextNode:()=>null}),createRange:()=>({})};
  const frame = {title:'Exercise',src:'https://courses.openedu.ru/xblock/test?private=value',isConnected:true,closest:()=>null,checkVisibility:()=>true,getRootNode:()=>document,ownerDocument:document};
  const ctx = {URL,location:{href,origin:new URL(href).origin},document,NodeFilter:{SHOW_TEXT:4},clearTimeout,window:{},chrome:{runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,onMessage:{addListener:fn=>{listener=fn}}}}};
  document.defaultView=ctx.window;
  vm.runInNewContext(source,ctx);
  return (channel,operation,sender={id:'test',url:workerUrl},grantId='grant')=>{
    let result;
    listener({channel,operation,grantId,href,until:Date.now()+10000,params:{}},sender,r=>{result=JSON.parse(JSON.stringify(r))});
    return result;
  };
}
test('accepts 1.3 and 1.4 page channels from the extension worker only',()=>{
  const send=setup();
  for(const version of ['1.3','1.4']) assert.equal(send('my-codex-browser-page-'+version,'bind').ok,true);
  assert.equal(send('unknown','bind'),undefined);
  assert.equal(send('my-codex-browser-page-1.4','bind',{id:'other',url:workerUrl}),undefined);
  assert.equal(send('my-codex-browser-page-1.4','bind',{id:'test',url:'https://example.com/'}),undefined);
  assert.equal(send('my-codex-browser-page-1.4','read',undefined,'wrong').ok,false);
});
test('read lists visible frame URLs without query strings',()=>{
  const send=setup(), channel='my-codex-browser-page-1.4';
  assert.equal(send(channel,'bind').ok,true);
  const result=send(channel,'read');
  assert.equal(result.ok,true,result.error);
  assert.deepEqual(result.data.frames,[{title:'Exercise',url:'https://courses.openedu.ru/xblock/test'}]);
});