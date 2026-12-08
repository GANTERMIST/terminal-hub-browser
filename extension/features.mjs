import { extraTools, safeHttpsOrigin } from './extra-rules.mjs';
import { listStaged, readStaged, uploadAllowed, listFolder, sourceStillAllowed } from './vault.mjs';
import {transferFile} from './upload-transfer.mjs';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const referenceOps=new Set(['click','fill','select','check','press','upload','download']);
const journal=[];
export function recordCommand(op,started,ok) {
  journal.push({operation:op,duration_ms:Math.max(0,Date.now()-started),ok,at:new Date().toISOString()});
  if(journal.length>40)journal.shift();
}
const lineDiff=(before,after)=>{
  const a=new Set(before.split('\n')),b=new Set(after.split('\n'));
  return {added:[...b].filter(x=>!a.has(x)).slice(0,100),removed:[...a].filter(x=>!b.has(x)).slice(0,100)};
};
export function rememberSnapshot(current,target,data) {
  current.lastSnapshot={tabId:target.tabId,documentId:target.documentId,href:target.href,data};
}
async function activeTab(ctx,current,command){
  if(!current.tabId)throw Error('Select a tab first.');
  const tab=await ctx.getTab(current.tabId);
  ctx.checkTime(current,command);
  if(!ctx.tabData(tab,current))throw Error('Only ordinary web tabs are supported.');
  return tab;
}
async function freshTarget(ctx,current,command){
  const target=current.target;
  if(!target)throw Error('Obtain a fresh browser_snapshot first.');
  const tab=await ctx.getTab(target.tabId);
  ctx.checkTime(current,command);
  if(current.target!==target||current.tabId!==target.tabId||tab.url!==target.href||ctx.isLoading(tab))throw Error('Document changed; obtain a new snapshot.');
  return target;
}
async function hasPermission(permission) {
  return chrome.permissions.contains({permissions:[permission]});
}
const getDownloadIds=async()=>((await chrome.storage.local.get('ownDownloadIds')).ownDownloadIds??[]).filter(Number.isSafeInteger).slice(-50);
async function startDownload(ctx,current,command) {
  if(!await hasPermission('downloads'))throw Error('Enable downloads in the local extension popup.');
  const target=await freshTarget(ctx,current,command);
  const data=await ctx.callPage(current,target,'download_link',command,{params:command.args});
  const origin=safeHttpsOrigin(target.href);
  if(!origin||safeHttpsOrigin(data.url)!==origin)throw Error('Only a fresh same-origin HTTPS link can be downloaded.');
  ctx.checkTime(current,command);
  if(current.target!==target|| (await ctx.getTab(target.tabId)).url!==target.href)throw Error('Document changed.');
  const downloadId=await chrome.downloads.download({url:data.url,saveAs:false,conflictAction:'uniquify'});
  await chrome.storage.local.set({ownDownloadIds:[...await getDownloadIds(),downloadId].slice(-50)});
  return {id:downloadId,status:'started'};
}
export async function executeExtra(ctx,current,command) {
  const {op,args}=command;
  if(!Object.hasOwn(extraTools,op))throw Error('Unsupported operation');
  ctx.checkTime(current,command);
  if(op==='diagnostics')return {version:chrome.runtime.getManifest().version,connection:'connected',selected_tab:current.tabId,downloads_permission:await hasPermission('downloads'),tab_groups_permission:await hasPermission('tabGroups'),recent:journal.slice(-25)};
  if(op==='back'||op==='refresh'){
    const tab=await activeTab(ctx,current,command);
    current.target=null;
    current.lastSnapshot=null;
    if(op==='back')await chrome.tabs.goBack(tab.id);else await chrome.tabs.reload(tab.id);
    return {tab_id:tab.id,status:'navigation_started'};
  }
  if(op==='tabs_group'){
    if(!await hasPermission('tabGroups'))throw Error('Enable tab groups in the local extension popup.');
    const tabs=await Promise.all(args.tab_ids.map(ctx.getTab));
    if(tabs.some(t=>!ctx.tabData(t,current)||t.windowId!==tabs[0].windowId))throw Error('Choose ordinary tabs from one browser window.');
    ctx.checkTime(current,command);
    const groupId=await chrome.tabs.group({tabIds:args.tab_ids});
    await chrome.tabGroups.update(groupId,{title:args.title});
    return {group_id:groupId,tab_ids:args.tab_ids};
  }
  if(op==='downloads'){
    if(!await hasPermission('downloads'))throw Error('Enable downloads in the local extension popup.');
    const ids=await getDownloadIds();
    const records=await Promise.all(ids.slice(-20).map(id=>chrome.downloads.search({id})));
    return {downloads:records.flat().map(d=>({id:d.id,state:d.state,bytes_received:d.bytesReceived,total_bytes:d.totalBytes,error:d.error??null}))};
  }
  if(op==='download')return startDownload(ctx,current,command);
  if(op==='upload_files'){
    const tab=await activeTab(ctx,current,command),origin=safeHttpsOrigin(tab.url);
    return {origin,allowed:origin?await uploadAllowed(origin):false,files:origin?await listStaged(origin):[]};
  }
  if(op==='upload_list_folder'){
    const tab=await activeTab(ctx,current,command),origin=safeHttpsOrigin(tab.url);
    if(!origin)throw Error('Use an ordinary HTTPS site.');
    return listFolder(args.file_id,args.path,origin);
  }
  if(op==='upload'){
    const target=await freshTarget(ctx,current,command),origin=safeHttpsOrigin(target.href);
    if(!origin)throw Error('File attachment requires HTTPS.');
    const file=await readStaged(args.file_id,origin,args.path);
    const guard=async()=>{
      ctx.checkTime(current,command);
      if(current.target!==target||current.tabId!==target.tabId||(await ctx.getTab(target.tabId)).url!==target.href||!await sourceStillAllowed(args.file_id,origin))throw Error('Document or file permission changed.');
      ctx.checkTime(current,command);
    };
    const send=(op,params)=>ctx.callPage(current,target,op,command,{params});
    return {...await transferFile({file,reference:{snapshot_id:args.snapshot_id,ref:args.ref},send,guard}),tab_id:target.tabId};
  }
  if(op==='batch'){
    const results=[];
    for(const [index,step] of args.steps.entries()){
      try{
        ctx.checkTime(current,command);
        let params=step.args??{};
        if(referenceOps.has(step.op)){
          const snap=await ctx.run(current,{...command,op:'snapshot',args:{}});
          const matches=snap.elements.filter(e=>e.label===step.label&&(step.op==='press'||e.action===step.op));
          if(matches.length!==1)throw Error('Exact label must identify one visible control: '+step.label);
          params={...params,snapshot_id:snap.snapshot_id,ref:matches[0].ref};
        }
        const data=await ctx.run(current,{...command,op:step.op,args:params});
        if(JSON.stringify(data).length>26000)results.push({index,operation:step.op,ok:true,summary:'Result too large; request separately.'});
        else results.push({index,operation:step.op,ok:true,data});
      }catch(e){return {completed:index,stopped:true,error:String(e.message).slice(0,300),results}}
    }
    return {completed:results.length,stopped:false,results};
  }
  if(op==='wait'){
    const deadline=Math.min(command.until-300,Date.now()+(args.timeout_ms??5000));
    while(Date.now()<deadline){
      ctx.checkTime(current,command);
      const tab=await activeTab(ctx,current,command);
      if(!ctx.isLoading(tab)){
        if(!args.text)return {ready:true,tab_id:tab.id};
        const t=await ctx.getTarget(current,{...command,until:Math.min(command.until,deadline+300)});
        const data=await ctx.callPage(current,t,'read',command,{params:{query:args.text}});
        if(data.matches?.length)return {ready:true,tab_id:tab.id,matched:true};
      }
      await delay(250);
    }
    return {ready:false,reason:'condition_timeout'};
  }
  if(op==='snapshot_diff'){
    const prior=current.lastSnapshot;
    const target=await ctx.getTarget(current,command);
    const data=await ctx.callPage(current,target,'snapshot',command,{snapshotId:crypto.randomUUID()});
    rememberSnapshot(current,target,data);
    if(prior?.tabId===target.tabId&&prior.documentId===target.documentId&&prior.href===target.href){
      const {text,...rest}=data;
      return {...rest,tab_id:target.tabId,previous_snapshot_id:prior.data.snapshot_id,changes:lineDiff(prior.data.text,text),full:false};
    }
    return {...data,tab_id:target.tabId,full:true};
  }
  if(referenceOps.has(op)){
    const target=await freshTarget(ctx,current,command);
    return {...await ctx.callPage(current,target,op,command,{params:args}),tab_id:target.tabId};
  }
  const target=await ctx.getTarget(current,command);
  return {...await ctx.callPage(current,target,op,command,{params:args}),tab_id:target.tabId};
}
