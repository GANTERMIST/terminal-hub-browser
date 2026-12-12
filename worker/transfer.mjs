import {CHUNK_BYTES,adminTools,validateValue} from "../admin-tools.mjs";
import {devices} from "../devices.mjs";

export const transferSpec={
  name:"file_transfer",
  description:"Copy one new file between two devices, up to 1 MiB. Requires known SHA-256 and local approvals. Never repeat on timeout.",
  inputSchema:{type:"object",properties:{
    from:{type:"string",enum:devices},to:{type:"string",enum:devices},
    source:adminTools.file_open.properties.path,destination:adminTools.file_open.properties.path,
    sha256:adminTools.file_open.properties.sha256
  },required:["from","to","source","destination","sha256"],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:true}
};
export async function transfer(args,call){
  if(!args||Object.keys(args).length!==5) throw Error("Invalid transfer");
  for(const [k,spec] of Object.entries(transferSpec.inputSchema.properties)) validateValue(spec,args[k],k);
  const {from,to,source,destination,sha256}=args;
  if(from===to||!devices.includes(from)||!devices.includes(to)) throw Error("Select different devices");
  const input=await call("file_open",{device:from,path:source,mode:"read"});
  let output;
  try {
    if(!Number.isSafeInteger(input.size)||input.size<0||input.size>4*CHUNK_BYTES) throw Error("Transfer limit 1 MiB");
    output=await call("file_open",{device:to,path:destination,mode:"write",size:input.size,sha256});
    let offset=0;
    while(offset<input.size){
      const data=await call("file_read_chunk",{device:from,transfer_id:input.transfer_id,offset});
      if(data.next_offset!==Math.min(input.size,offset+CHUNK_BYTES)) throw Error("Invalid source offset");
      const written=await call("file_write_chunk",{device:to,transfer_id:output.transfer_id,offset,data_base64:data.data_base64});
      if(written.next_offset!==data.next_offset) throw Error("Invalid target offset");
      offset=written.next_offset;
    }
    return await call("file_commit",{device:to,transfer_id:output.transfer_id});
  }finally{
    await Promise.allSettled([[from,input],[to,output]].filter(([,t])=>t).map(async ([device,t])=>
      call("file_close",{device,transfer_id:t.transfer_id})));
  }
}
