import {addHandle,listLocalStaged,removeStaged,renewPermission,globalUploadEnabled,setUploadPermission} from './vault.mjs';
const $=id=>document.getElementById(id);
const status=$('status');
async function render(){
  $('allow').checked=await globalUploadEnabled();
  $('sources').replaceChildren();
  for(const x of await listLocalStaged()){
    const row=document.createElement('section');row.className='card';
    const name=document.createElement('p');name.textContent=x.name+' ('+(x.kind==='directory'?'папка':'файл')+') — '+x.permission;row.append(name);
    if(x.permission!=='granted'){
      const b=document.createElement('button');b.textContent='Разрешить доступ';b.className='secondary';
      b.onclick=async()=>{try{await renewPermission(x.id);await render()}catch(e){status.textContent=e.message}};row.append(b);
    }
    const remove=document.createElement('button');remove.textContent='Убрать';remove.className='secondary';
    remove.onclick=async()=>{await removeStaged(x.id);await render()};row.append(remove);$('sources').append(row);
  }
}
$('allow').onchange=async()=>{try{await setUploadPermission($('allow').checked);status.textContent='Настройка сохранена.'}catch(e){status.textContent=e.message}};
$('pick-folder').onclick=async()=>{try{const h=await showDirectoryPicker({mode:'read'});await addHandle(h);await render()}catch(e){status.textContent=e.message}};
$('pick-files').onclick=async()=>{try{const handles=await showOpenFilePicker({multiple:true});for(const h of handles)await addHandle(h);await render()}catch(e){status.textContent=e.message}};
for(const permission of ['downloads','tabGroups']){
  const box=$(permission);
  chrome.permissions.contains({permissions:[permission]}).then(value=>{box.checked=value});
  box.onchange=async()=>{
    try{
      if(box.checked)box.checked=await chrome.permissions.request({permissions:[permission]});
      else await chrome.permissions.remove({permissions:[permission]});
      status.textContent='Разрешение обновлено.';
    }catch(e){status.textContent=e.message;box.checked=await chrome.permissions.contains({permissions:[permission]})}
  };
}
void render().catch(e=>{status.textContent=e.message});
