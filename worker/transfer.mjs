// Демо: Большой файл передаётся небольшими кусками. Каждый кусок знает номер первого байта.
// Демо: Получатель пишет их по порядку, затем проверяет, что принял нужное содержимое.
import {CHUNK_BYTES,FILE_LIMIT,adminTools,validateValue} from "../admin-tools.mjs";
import {devices} from "../devices.mjs";

const transferId = adminTools.file_open.properties.transfer_id;
export const transferSpec={
  name:"file_transfer",
  description:"Передать новый файл между устройствами размером до 512 МиБ. Каждая сторона проверяет локальное подтверждение и SHA-256. При сбое повторите вызов с теми же параметрами, чтобы продолжить передачу.",
  inputSchema:{type:"object",properties:{
    from:{type:"string",enum:devices},to:{type:"string",enum:devices},
    source:adminTools.file_open.properties.path,destination:adminTools.file_open.properties.path,
    sha256:{...adminTools.file_open.properties.sha256,description:"Ожидаемая SHA-256 сумма исходного файла."},
    transfer_id:{...transferId,description:"Необязательный UUID продолжения передачи. При повторе используйте то же значение."}
  },required:["from","to","source","destination","sha256"],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:true}
};

// Демо: На вход получает «args». Для работы обращается к «encode», «TextEncoder», «subarray». Ответ передаётся туда, откуда вызвали функцию.
async function deterministicId(args){
  const data=new TextEncoder().encode(JSON.stringify([
    args.from,args.to,args.source,args.destination,args.sha256
  ]));
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",data)).subarray(0,16);
  bytes[6]=(bytes[6]&0x0f)|0x50;
  bytes[8]=(bytes[8]&0x3f)|0x80;
  const hex=Array.from(bytes,value=>value.toString(16).padStart(2,"0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

// Демо: На вход получает «args». Для работы обращается к «Array.isArray», «Error», «Object.hasOwn». Ответ передаётся туда, откуда вызвали функцию.
function validate(args){
  if(!args||Array.isArray(args)||typeof args!=="object"||
    Object.keys(args).some(key=>!Object.hasOwn(transferSpec.inputSchema.properties,key)))
    throw Error("Недопустимые параметры передачи файла.");
  for(const key of transferSpec.inputSchema.required)
    if(!Object.hasOwn(args,key)) throw Error("Не указан обязательный параметр передачи: "+key);
  for(const [key,value] of Object.entries(args))
    validateValue(transferSpec.inputSchema.properties[key],value,key);
  if(args.transfer_id&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(args.transfer_id))
    throw Error("Недопустимый transfer_id.");
  return args.transfer_id;
}

// Демо: На вход получает «value». Для работы обращается к «atob», «Uint8Array», «binary.charCodeAt». Ответ передаётся туда, откуда вызвали функцию.
function base64Bytes(value){
  const binary=atob(value);
  const bytes=new Uint8Array(binary.length);
  for(let index=0;index<binary.length;index++) bytes[index]=binary.charCodeAt(index);
  return bytes;
}

// Демо: На вход получает «bytes». Для работы обращается к «String.fromCharCode», «bytes.subarray», «btoa». Ответ передаётся туда, откуда вызвали функцию.
function base64Text(bytes){
  let binary="";
  for(let index=0;index<bytes.length;index+=0x8000)
    binary+=String.fromCharCode(...bytes.subarray(index,index+0x8000));
  return btoa(binary);
}

// Демо: На вход получает «value», «expectedOffset», «size». Для работы обращается к «Error», «base64Bytes», «base64Text». Ответ передаётся туда, откуда вызвали функцию.
function decodeChunk(value,expectedOffset,size){
  if(!value||value.offset!==expectedOffset||typeof value.data_base64!=="string")
    throw Error("Повреждён блок исходного файла.");
  const bytes=base64Bytes(value.data_base64);
  if(!bytes.length||bytes.length>CHUNK_BYTES||base64Text(bytes)!==value.data_base64||
    value.next_offset!==expectedOffset+bytes.length||value.next_offset>size||value.eof!==(value.next_offset===size))
    throw Error("Повреждён блок исходного файла.");
  return bytes;
}

// Демо: На вход получает «call», «device», «id». Для работы обращается к «call».
async function closeTransfer(call,device,id){
  try{await call("file_close",{device,transfer_id:id});}catch{}
}

// Демо: На вход получает «args», «call». Для работы обращается к «validate», «deterministicId», «Error». Ответ передаётся туда, откуда вызвали функцию.
export async function transfer(args,call){
  const requestedId=validate(args);
  const id=requestedId??await deterministicId(args);
  const {from,to,source,destination,sha256}=args;
  if(from===to||!devices.includes(from)||!devices.includes(to)) throw Error("Выберите два разных устройства.");
  let input,output,complete=false;
  try{
    input=await call("file_open",{device:from,path:source,mode:"read",transfer_id:id});
    if(input.transfer_id!==id||!Number.isSafeInteger(input.size)||input.size<0||input.size>FILE_LIMIT||
      !/^[a-f0-9]{64}$/.test(input.sha256??"")) throw Error("Недопустимые сведения об исходном файле.");
    if(input.sha256!==sha256){
      const error=Error("Контрольная сумма исходного файла не совпадает с указанной SHA-256.");
      error.code="TRANSFER_CHECKSUM_MISMATCH";
      throw error;
    }

    output=await call("file_open",{
      device:to,path:destination,mode:"write",size:input.size,sha256:input.sha256,transfer_id:id
    });
    if(output.transfer_id!==id||output.size!==input.size||output.sha256!==input.sha256||typeof output.complete!=="boolean"||
      !Number.isSafeInteger(output.offset)||output.offset<0||output.offset>input.size)
      throw Error("Недопустимое состояние передачи на принимающем устройстве.");
    if(output.complete){
      if(output.offset!==input.size) throw Error("Недопустимое состояние завершённой передачи.");
      complete=true;
      return {transfer_id:id,path:destination,size:input.size,sha256:input.sha256,resumed_from:input.size,complete:true};
    }

    // Демо: Если часть файла уже принята, начинаем с первого недостающего байта, а не с начала.
    let offset=output.offset,bytesCopied=0;
    while(offset<input.size){
      const data=await call("file_read_chunk",{device:from,transfer_id:id,offset});
      const chunk=decodeChunk(data,offset,input.size);
      const written=await call("file_write_chunk",{
        device:to,transfer_id:id,offset,data_base64:base64Text(chunk)
      });
      if(written.next_offset!==offset+chunk.length)
        throw Error("Неверное смещение блока на принимающем устройстве.");
      bytesCopied+=chunk.length;
      offset=data.next_offset;
    }

    // Демо: Последний вызов завершает запись на принимающем устройстве.
    const committed=await call("file_commit",{device:to,transfer_id:id});
    if(typeof committed.path!=="string"||committed.size!==input.size||committed.sha256!==input.sha256)
      throw Error("Принимающее устройство вернуло неверный результат проверки SHA-256.");
    complete=true;
    return {...committed,transfer_id:id,resumed_from:output.offset,bytes_copied:bytesCopied,complete:true};
  }catch(error){
    if(error?.code==="TRANSFER_CHECKSUM_MISMATCH"){
      if(output) await closeTransfer(call,to,id);
      if(input) await closeTransfer(call,from,id);
    }
    throw error;
  }finally{
    if(complete&&input) await closeTransfer(call,from,id);
  }
}
