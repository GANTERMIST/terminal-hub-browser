import test from 'node:test';
import assert from 'node:assert/strict';
import {validCommand} from '../extension/rules.mjs';
import {safeHttpsOrigin,canAttach} from '../extension/extra-rules.mjs';
import {safeParts,uploadAllowed,globalUploadEnabled,setUploadPermission} from '../extension/vault.mjs';
const id='12345678-1234-1234-1234-123456789012';
test('allow global HTTPS file attachment only after local opt-in',async()=>{
  let state={};
  globalThis.chrome={storage:{local:{get:async()=>state,set:async x=>{state={...state,...x}}}}};
  assert.equal(await globalUploadEnabled(),false);
  assert.equal(await uploadAllowed('https://example.com'),false);
  await setUploadPermission(true);
  assert.equal(await uploadAllowed('https://example.com'),true);
  assert.equal(await uploadAllowed('https://another.example'),true);
  assert.equal(await uploadAllowed('http://example.com'),false);
  await setUploadPermission(false);
  assert.equal(await uploadAllowed('https://example.com'),false);
});
test('directory-relative paths cannot escape approved roots',()=>{
  assert.deepEqual(safeParts('documents/report.pdf'),['documents','report.pdf']);
  for(const s of ['../secret','a/../../secret','C:/secret','C:\\secret','/etc/passwd','a//b','./b','a\\..\\b'])assert.throws(()=>safeParts(s));
});
test('attach only with authorized source and current destination',()=>{
  assert.equal(safeHttpsOrigin('https://one.example/path'),'https://one.example');
  assert.equal(safeHttpsOrigin('https://user:pass@one.example/'),null);
  const a={allowed:true,origin:'https://one.example',documentUrl:'https://one.example/upload',fileOrigin:'*'};
  assert.equal(canAttach(a),true);
  assert.equal(canAttach({...a,allowed:false}),false);
  assert.equal(canAttach({...a,documentUrl:'https://two.example/'}),false);
  assert.equal(canAttach({...a,formAction:'https://two.example/upload'}),false);
});
test('upload requires a selected source and a fresh reference',()=>{
  const a={file_id:id,snapshot_id:id,ref:'e1',path:'sub/report.pdf'};
  assert.equal(validCommand('upload',a),true);
  assert.equal(validCommand('upload',{...a,local_path:'C:/secret'}),false);
  assert.equal(validCommand('upload',{file_id:id}),false);
  assert.equal(validCommand('upload_list_folder',{file_id:id}),true);
});
test('batch validates each operation',()=>{
  assert.equal(validCommand('batch',{steps:[{op:'snapshot'},{op:'click',label:'Next'}]}),true);
  assert.equal(validCommand('batch',{steps:[{op:'click',label:'Next',args:{ref:'e1'}}]}),false);
  assert.equal(validCommand('batch',{steps:[{op:'upload',args:{file_id:id}}]}),false);
});
