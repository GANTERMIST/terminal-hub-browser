// Демо: Проверяет передачу файла блоками и обработку остановленных или некорректных передач.
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {test} from "node:test";
import assert from "node:assert/strict";
import {CHUNK_BYTES,FILE_LIMIT} from "../admin-tools.mjs";
import {transfer,transferSpec} from "../worker/transfer.mjs";

// Демо: На вход получает «data». Для работы обращается к «digest», «update», «createHash». Ответ передаётся туда, откуда вызвали функцию.
const checksum=data=>createHash("sha256").update(data).digest("hex");

// Демо: На вход получает «data», «path». Ответ передаётся туда, откуда вызвали функцию.
function remoteFile(data,path){
  const target={offset:0,parts:[],complete:false};
  const calls=[];
  let loseFirstWrite=false;
  return {
    calls,target,
    loseFirstWriteOnce(){loseFirstWrite=true;},
    // Демо: На вход получает «name», «args». Для работы обращается к «checksum», «assert.equal», «Math.min». Ответ передаётся туда, откуда вызвали функцию.
    async call(name,args){
      calls.push([name,args]);
      if(name==="file_open"&&args.mode==="read")
        return {transfer_id:args.transfer_id,size:data.length,chunk_size:CHUNK_BYTES,offset:0,sha256:checksum(data)};
      if(name==="file_open"&&args.mode==="write"){
        if(!target.sha256){target.sha256=args.sha256;target.transfer_id=args.transfer_id;target.path=path;target.parts=[];target.offset=0;}
        assert.equal(args.transfer_id,target.transfer_id);
        assert.equal(args.path,target.path);
        assert.equal(args.sha256,target.sha256);
        return {transfer_id:target.transfer_id,size:data.length,sha256:target.sha256,
          offset:target.offset,complete:target.complete};
      }
      if(name==="file_read_chunk"){
        const end=Math.min(data.length,args.offset+CHUNK_BYTES);
        const part=data.subarray(args.offset,end);
        return {offset:args.offset,next_offset:end,eof:end===data.length,
          data_base64:Buffer.from(part).toString("base64")};
      }
      if(name==="file_write_chunk"){
        const part=Buffer.from(args.data_base64,"base64");
        assert.equal(args.offset,target.offset);
        target.parts.push(part);
        target.offset+=part.length;
        if(loseFirstWrite){loseFirstWrite=false;throw Error("Lost acknowledgement");}
        return {next_offset:target.offset};
      }
      if(name==="file_commit"){
        const bytes=Buffer.concat(target.parts);
        assert.equal(bytes.length,data.length);
        assert.equal(checksum(bytes),target.sha256);
        target.complete=true;
        target.bytes=bytes;
        return {path,size:bytes.length,sha256:target.sha256};
      }
      if(name==="file_close") return {closed:true};
      throw Error("Unexpected tool: "+name);
    }
  };
}

// Демо: Проверка поведения «file transfer resumes from the destination offset and returns the same receipt on retry». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("file transfer resumes from the destination offset and returns the same receipt on retry",async()=>{
  const data=randomBytes(CHUNK_BYTES*2+19);
  const args={from:"ar",to:"al13",source:"C:\\source.bin",destination:"D:\\copy.bin",sha256:checksum(data)};
  const id=randomUUID();
  const source=remoteFile(data,args.source),destination=remoteFile(data,args.destination);
  destination.loseFirstWriteOnce();
  // Демо: На вход получает «name», «params». Для работы обращается к «call». Ответ передаётся туда, откуда вызвали функцию.
  const call=async(name,params)=>name.startsWith("file_open")
    ? (params.device==="ar"?source:destination).call(name,params)
    : (params.device==="ar"?source:destination).call(name,params);

  await assert.rejects(transfer({...args,transfer_id:id},call),/Lost acknowledgement/);
  assert.equal(destination.target.offset,CHUNK_BYTES);
  const result=await transfer({...args,transfer_id:id},call);
  assert.equal(result.transfer_id,id);
  assert.equal(result.resumed_from,CHUNK_BYTES);
  assert.equal(result.bytes_copied,data.length-CHUNK_BYTES);
  assert.deepEqual(destination.target.bytes,data);
  assert.equal(source.calls.filter(([name])=>name==="file_close").length,1);

  const repeated=await transfer({...args,transfer_id:id},call);
  assert.equal(repeated.complete,true);
  assert.equal(repeated.resumed_from,data.length);
  assert.equal(destination.calls.filter(([name])=>name==="file_commit").length,1);
});

// Демо: Проверка поведения «a stable fallback transfer ID also resumes when the first acknowledgement is lost». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("a stable fallback transfer ID also resumes when the first acknowledgement is lost",async()=>{
  const data=Buffer.from("repeatable transfer");
  const args={from:"ar",to:"al13",source:"C:\\source.txt",destination:"D:\\copy.txt",sha256:checksum(data)};
  const source=remoteFile(data,args.source),destination=remoteFile(data,args.destination);
  destination.loseFirstWriteOnce();
  // Демо: На вход получает «name», «params». Для работы обращается к «call». Ответ передаётся туда, откуда вызвали функцию.
  const call=async(name,params)=>(params.device==="ar"?source:destination).call(name,params);
  await assert.rejects(transfer(args,call),/Lost acknowledgement/);
  const id=source.calls[0][1].transfer_id;
  assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const result=await transfer(args,call);
  assert.equal(result.transfer_id,id);
  assert.deepEqual(destination.target.bytes,data);
});

// Демо: Проверка поведения «checksum mismatch, malformed chunks and oversized files fail without commit». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("checksum mismatch, malformed chunks and oversized files fail without commit",async()=>{
  const data=Buffer.from("expected data");
  const args={from:"ar",to:"al13",source:"C:\\source.bin",destination:"D:\\copy.bin",sha256:checksum(Buffer.from("wrong")),transfer_id:randomUUID()};
  const source=remoteFile(data,args.source),destination=remoteFile(data,args.destination);
  // Демо: На вход получает «name», «params». Для работы обращается к «call». Ответ передаётся туда, откуда вызвали функцию.
  const call=async(name,params)=>(params.device==="ar"?source:destination).call(name,params);
  await assert.rejects(transfer(args,call),/не совпадает/);
  assert.equal(destination.calls.length,0);
  assert.equal(source.calls.at(-1)[0],"file_close");

  const tooLarge=remoteFile(data,args.source);
  const size=tooLarge.call.bind(tooLarge);
  // Демо: На вход получает «name», «params». Для работы обращается к «size». Ответ передаётся туда, откуда вызвали функцию.
  tooLarge.call=async(name,params)=>name==="file_open"&&params.mode==="read"
    ? {...await size(name,params),size:FILE_LIMIT+1}
    : size(name,params);
  await assert.rejects(transfer({...args,sha256:checksum(data)},async(name,params)=>tooLarge.call(name,params)),/Недопустимые сведения/);
  assert.equal(tooLarge.calls.some(([name])=>name==="file_commit"),false);
});

// Демо: Проверка поведения «transfer schema bounds IDs, paths and checksum format». В блоке ниже подготавливаем пример, запускаем проверяемый код и сравниваем с ожидаемым результатом.
test("transfer schema bounds IDs, paths and checksum format",async()=>{
  assert.deepEqual(transferSpec.inputSchema.required,["from","to","source","destination","sha256"]);
  const args={from:"ar",to:"al13",source:"C:\\a",destination:"D:\\b",sha256:"a".repeat(64)};
  await assert.rejects(transfer({...args,transfer_id:"../escape"},async()=>{}),/transfer_id/);
  await assert.rejects(transfer({...args,sha256:"A".repeat(64)},async()=>{}),/Invalid sha256/);
  await assert.rejects(transfer({...args,unknown:true},async()=>{}),/Недопустимые параметры/);
});
