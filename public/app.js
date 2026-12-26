import {PlaybackController} from "./playback.js";
const $=id=>document.getElementById(id);
let channels=[],profiles={},selected=null,session=null,objectURL=null,lastBytes=0,lastTime=Date.now(),editing=null;
async function api(url,method="GET",body,options={}){
  const r=await fetch(url,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store",signal:AbortSignal.timeout(20000),...options});
  let d;try{d=await r.json()}catch{throw Object.assign(Error("Backend trả về HTTP "+r.status+" (không phải JSON)."),{status:r.status});}
  if(!r.ok)throw Object.assign(Error(d.error||("HTTP "+r.status)),{status:r.status});return d;
}
function el(tag,cls,text){const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x}
const chip=c=>c.group==="Demo"?(c.id==="demo-motion"?"MT":"CB"):c.name.replace(/\s/g,"").slice(0,6).toUpperCase();
const ready=c=>Boolean(c?.source);
function message(text="",error=false){$("message").textContent=text;$("message").classList.toggle("error",error)}
function status(text,on=false){$("playerState").textContent="● "+text;$("playerState").classList.toggle("on",on)}
function renderChannels(){const host=$("channels");host.replaceChildren();const q=$("search").value.trim().toLowerCase();const visible=channels.filter(c=>(c.name+" "+c.group).toLowerCase().includes(q));for(const group of [...new Set(visible.map(c=>c.group))]){host.append(el("div","group",group));for(const c of visible.filter(x=>x.group===group)){const b=el("button","channel"+(selected?.id===c.id?" selected":""));b.type="button";b.append(el("span","mini-chip",chip(c)));const name=el("span","channel-name");name.append(el("b","",c.name),el("small","",c.kind==="demo"?"Demo":ready(c)?(c.importedFrom?(c.lastValidatedAt?"Đã kiểm tra":"Chưa kiểm tra"):"Đã cấu hình"):"Chưa có nguồn"));b.append(name,el("i",ready(c)?(c.importedFrom&&!c.lastValidatedAt?"unverified":"ready"):""));b.onclick=()=>select(c.id);host.append(b)}}if(!visible.length)host.append(el("div","empty","Không tìm thấy kênh."));}
function renderSelection(){if(!selected)return;$("title").textContent=selected.name;$("channelChip").textContent=chip(selected);$("subtitle").textContent=selected.kind==="demo"?"Nguồn tổng hợp để kiểm tra · không âm thanh":ready(selected)?selected.group+" · "+(selected.kind==="url"?"URL stream":"File cá nhân"):"Chưa cấu hình nguồn phát";$("play").textContent=ready(selected)?"▶ Phát kênh":"＋ Cấu hình nguồn";$("play").disabled=playback.active;$("validate").disabled=!ready(selected);$("copyStream").disabled=!ready(selected);renderChannels();}
function select(id){
  if(selected?.id===id){showWatch();return;}
  const wasActive=playback.active;selected=channels.find(c=>c.id===id);showWatch();message();renderSelection();
  if(wasActive&&ready(selected))start();else if(wasActive)halt();
}
function showWatch(){$("watch").hidden=false;$("metrics").hidden=false;$("manage").hidden=true;$("navWatch").classList.add("current");$("navManage").classList.remove("current");document.querySelector("h1").textContent="Xem truyền hình";}
function showManage(){if(playback.active)halt();$("watch").hidden=true;$("metrics").hidden=true;$("manage").hidden=false;$("navWatch").classList.remove("current");$("navManage").classList.add("current");document.querySelector("h1").textContent="Quản lý kênh";renderManage()}
function renderManage(){const host=$("manageList");host.replaceChildren();for(const c of channels){const row=el("div","manage-row");row.append(el("span","mini-chip",chip(c)));const info=el("div");info.append(el("b","",c.name),el("small","",c.group+" · "+(c.kind==="demo"?"Video thử nghiệm":ready(c)?(c.importedFrom?(c.lastValidatedAt?"Đã kiểm tra":"Chưa kiểm tra"):"Đã cấu hình"):"Chưa có URL/file")));row.append(info);if(!c.locked){const edit=el("button","secondary","Sửa");edit.onclick=()=>openEditor(c);const del=el("button","secondary","Xóa");del.onclick=async()=>{if(!confirm("Xóa "+c.name+"?"))return;try{if(selected?.id===c.id)await halt();await api("/api/channels/"+c.id,"DELETE");await refresh();}catch(e){alert(e.message)}};row.append(edit,del)}host.append(row)}}
async function refresh(){channels=await api("/api/channels");selected=channels.find(c=>c.id===selected?.id)||channels[0];renderSelection();renderManage()}
function profileUI(){const p=profiles[$("profile").value];if(!p)return;$("profileLabel").textContent=p.width+" × "+p.height+" · "+p.fps+" fps";$("streamFormat").textContent=p.format==="mp4"?"H.264":"MJPEG";$("sessionHint").textContent=p.format==="mp4"?"Web profile: MP4 phân mảnh, âm thanh nếu có.":"ESP32 profile: HTTP multipart MJPEG, video-only."}
function cleanPlayer(){
  const v=$("video");v.pause();v.removeAttribute("src");v.load();v.hidden=true;
  const img=$("mjpeg");img.onload=null;img.onerror=null;img.removeAttribute("src");img.hidden=true;
  if(objectURL){URL.revokeObjectURL(objectURL);objectURL=null;}
  $("placeholder").hidden=false;
}
function waitEvent(target,event,signal){return new Promise((resolve,reject)=>{if(signal.aborted){reject(Error("Đã dừng"));return;}function clear(){target.removeEventListener(event,ok);target.removeEventListener("error",bad);signal.removeEventListener("abort",bad)}function ok(){clear();resolve()}function bad(){clear();reject(Error("Stream đã dừng hoặc không đọc được video."))}target.addEventListener(event,ok,{once:true});target.addEventListener("error",bad,{once:true});signal.addEventListener("abort",bad,{once:true})})}
async function playMP4(s,signal,markPlaying){
  if(!window.MediaSource||!MediaSource.isTypeSupported(s.mime))throw Object.assign(Error("Trình duyệt không hỗ trợ MSE/H.264. Thử profile MJPEG."),{retryable:false});
  const v=$("video"),ms=new MediaSource();objectURL=URL.createObjectURL(ms);
  v.src=objectURL;v.hidden=false;$("placeholder").hidden=true;
  await waitEvent(ms,"sourceopen",signal);
  const sb=ms.addSourceBuffer(s.mime);
  const response=await fetch(s.url,{signal,cache:"no-store"});
  if(!response.ok)throw Object.assign(Error("Stream trả về HTTP "+response.status),{status:response.status});
  const reader=response.body.getReader();let started=false;
  try{
    while(!signal.aborted){
      const {done,value}=await reader.read();if(done||signal.aborted)break;if(!value?.length)continue;
      if(sb.buffered.length){
        const end=sb.buffered.end(sb.buffered.length-1);
        // Bound backlog even when playback is paused or autoplay is blocked.
        if(end-v.currentTime>18)v.currentTime=Math.max(0,end-2);
        if(v.currentTime>15&&sb.buffered.start(0)<v.currentTime-12){sb.remove(0,v.currentTime-10);await waitEvent(sb,"updateend",signal);}
      }
      if(signal.aborted)break;
      sb.appendBuffer(value);await waitEvent(sb,"updateend",signal);
      if(!started&&sb.buffered.length&&sb.buffered.end(0)-sb.buffered.start(0)>.3){
        started=true;markPlaying();v.play().catch(()=>{if(!signal.aborted)message("Nhấn Play trên video để bắt đầu.");});
      }
    }
    if(!signal.aborted&&ms.readyState==="open")ms.endOfStream();
  }finally{reader.cancel().catch(()=>{});reader.releaseLock();}
}
function playMJPEG(s,signal,markPlaying){
  return new Promise((resolve,reject)=>{
    const img=$("mjpeg");
    function clear(){signal.removeEventListener("abort",abort);img.onload=null;img.onerror=null;}
    function abort(){clear();reject(Error("Đã dừng"));}
    if(signal.aborted)return abort();
    signal.addEventListener("abort",abort,{once:true});
    img.hidden=false;$("placeholder").hidden=true;
    img.onload=markPlaying;
    img.onerror=()=>{clear();reject(Error("Không đọc được MJPEG."));};
    img.src=s.url;
  });
}
const playback=new PlaybackController({
  api,open:(s,signal,playing)=>s.profile.format==="mjpeg"?playMJPEG(s,signal,playing):playMP4(s,signal,playing),
  clear:cleanPlayer,notify:state=>{
    if(session!==state.session){session=state.session;lastBytes=0;lastTime=Date.now();}
    const labels={idle:"OFF AIR",connecting:"CONNECTING",buffering:"BUFFERING",playing:"LIVE",switching:"SWITCHING",reconnecting:"RECONNECTING",error:"ERROR"};
    status(labels[state.phase],state.phase==="playing");$("sessionState").textContent=state.phase;
    $("stop").disabled=!playback.active;$("play").disabled=playback.active;$("copyStream").disabled=!ready(selected);
    if(state.phase==="idle"||state.phase==="error"){$("bitrate").textContent="—";$("transferred").textContent="—";}
    if(state.error)message(state.phase==="reconnecting"?"Đang thử lại ("+state.attempt+"): "+state.error:state.error,state.phase==="error");
    else if(state.message)message(state.message);
    else if(state.phase==="playing")message(state.session.sourceInfo.hasAudio&&state.session.profile.format==="mp4"?"Video + audio.":"Đang phát video.");
    else if(state.phase!=="idle")message("Đang "+(state.phase==="switching"?"chuyển kênh":"mở stream")+"…");
  }
});
function halt(options){return playback.stop(options);}
function start(){
  const c=selected,profile=$("profile").value;
  if(!c)return;if(!ready(c)){openEditor(c);return;}
  return playback.start(c.id,profile);
}
function openEditor(c=null){editing=c?.id||null;const f=$("form");f.reset();$("editorTitle").textContent=c?"Sửa "+c.name:"Thêm kênh";for(const key of ["name","group","kind","source","description"])f.elements[key].value=c?.[key]??(key==="kind"?"url":"");$("formError").textContent="";sourceHint();$("editor").showModal()}
function sourceHint(){const file=$("form").elements.kind.value==="file";$("form").elements.source.placeholder=file?"clip.mp4":"https://…/index.m3u8";$("sourceHint").textContent=file?"Đặt video được phép sử dụng vào thư mục media/ trước.":"Dán URL stream trực tiếp đã được cấp quyền, không phải URL trang web."}
$("form").elements.kind.onchange=sourceHint;
$("form").onsubmit=async e=>{e.preventDefault();const b=Object.fromEntries(new FormData($("form")));const submit=$("form").querySelector('[type="submit"]');submit.disabled=true;try{if(editing===selected?.id)await halt();const saved=await api(editing?"/api/channels/"+editing:"/api/channels",editing?"PUT":"POST",b);$("editor").close();await refresh();if(playback.active&&selected?.id!==saved.id)await halt();selected=channels.find(c=>c.id===saved.id);renderSelection();message("Đã lưu kênh.");renderManage()}catch(e){$("formError").textContent=e.message}finally{submit.disabled=false}};
for(const id of ["addSide","addHeader","addManage"])$(id).onclick=()=>openEditor();
for(const id of ["cancelEditor","closeEditor"])$(id).onclick=()=>$("editor").close();
$("search").oninput=renderChannels;$("navWatch").onclick=showWatch;$("navManage").onclick=showManage;$("profile").onchange=()=>{profileUI();if(playback.active)start();else message()};$("play").onclick=start;$("stop").onclick=()=>{halt();message("Đã dừng stream.")};
$("validate").onclick=async()=>{if(!selected)return;const c=selected;$("validate").disabled=true;message("Đang kiểm tra nguồn…");try{const info=await api("/api/channels/"+c.id+"/validate","POST",{});if(selected?.id===c.id)message("Nguồn hợp lệ · "+info.width+" × "+info.height+" · "+info.codec+" · "+(info.hasAudio?"có audio":"không audio"));if(c.importedFrom){channels=await api("/api/channels");selected=channels.find(x=>x.id===selected?.id)||selected;renderChannels();renderManage();}}catch(e){if(selected?.id===c.id)message(e.message,true)}finally{$("validate").disabled=!ready(selected)}};
$("copyStream").onclick=async()=>{if(!selected||!ready(selected))return;const button=$("copyStream");button.disabled=true;try{const profile=$("profile").value==="web"?"esp32-standard":$("profile").value;const s=await api("/api/sessions","POST",{channelId:selected.id,profile});const url=new URL(s.url,location.href).href;window.prompt("URL MJPEG dùng một lần · kết nối trong 60 giây (tạo session riêng cho ESP32):",url);message("Đã tạo phiên MJPEG riêng. Lưu ý đổi localhost thành IP LAN khi dùng ESP32.");}catch(e){message(e.message,true)}finally{button.disabled=!ready(selected)}};

let updating=false;
async function update(){if(updating)return;updating=true;try{await updateOnce();}finally{updating=false;}}
async function updateOnce(){try{const s=await api("/api/system");$("serverDot").classList.remove("off");$("serverText").textContent="Online · "+s.activeStreams+" stream";$("cpu").textContent=s.cpu+"%";$("cpuBar").style.width=s.cpu+"%";const ram=Math.round(s.ramUsed/s.ramTotal*100);$("ram").textContent=ram+"%";$("ramBar").style.width=ram+"%";$("streamCount").textContent=s.activeStreams+" / "+s.maxStreams+" stream";$("probeCount").textContent=(s.activeProbes??0)+" probe · "+((s.pendingStreams??0)+(s.pendingProbes??0))+" queued";}catch{$("serverDot").classList.add("off");$("serverText").textContent="Offline";}
if(session){const current=session;try{const s=await api("/api/sessions/"+current.id);if(session!==current)return;const now=Date.now(),kbps=Math.max(0,Math.round((s.bytes-lastBytes)*8/(now-lastTime||1)));lastTime=now;lastBytes=s.bytes;$("bitrate").textContent=kbps+" kbps";$("transferred").textContent=(s.bytes/1048576).toFixed(1)+" MB";playback.observe(s);}catch{}}
}
window.addEventListener("pagehide",()=>{if(playback.active)halt({keepalive:true});});
(async()=>{try{profiles=await api("/api/profiles");for(const [id,p] of Object.entries(profiles)){const o=el("option","",p.name);o.value=id;$("profile").append(o)}profileUI();await refresh();await update();setInterval(update,1800)}catch(e){message("Không kết nối được backend: "+e.message,true)}})();

let preview=null,chosen=new Set(),playlistBusy=false,playlistGeneration=0,lastPreviewMode="preset";
function resetPlaylist(){
  preview=null;chosen.clear();$("playlistResults").hidden=true;$("playlistError").textContent="";$("playlistRights").checked=false;$("playlistSearch").value="";$("playlistGroup").replaceChildren();$("playlistEntries").replaceChildren();
}
function openPlaylist(){playlistGeneration++;playlistBusy=false;resetPlaylist();$("playlistText").value="";$("playlistFile").value="";$("loadPreset").disabled=false;$("loadGithub").disabled=false;$("replaceImported").checked=false;$("replaceAll").checked=false;$("replaceAll").disabled=false;$("parsePlaylist").disabled=false;$("playlistDialog").showModal();fetchPreview("preset")}
for(const id of ["importHeader","importManage"])$(id).onclick=openPlaylist;
$("closePlaylist").onclick=()=>$("playlistDialog").close();
$("playlistDialog").addEventListener("close",()=>{playlistGeneration++;playlistBusy=false;});
$("playlistFile").onchange=async()=>{const f=$("playlistFile").files?.[0];if(!f)return;if(f.size>512*1024){$("playlistError").textContent="File lớn hơn 512 KB.";return;}try{$("playlistText").value=await f.text();$("playlistError").textContent=""}catch{$("playlistError").textContent="Không đọc được file."}};
function visiblePlaylist(){const q=$("playlistSearch").value.trim().toLocaleLowerCase(),group=$("playlistGroup").value;return (preview?.entries||[]).filter(e=>(!group||e.group===group)&&(e.name+" "+e.host+" "+e.group).toLocaleLowerCase().includes(q));}
function playlistButtons(){
  const replacing=Boolean(preview?.replaceAll);
  $("playlistSelected").textContent=replacing?"Thay "+preview.replacingCount+" kênh IPTV bằng "+preview.entries.length+" kênh":chosen.size+" kênh đã chọn";
  $("commitPlaylist").textContent=replacing?"Thay toàn bộ IPTV":"Import kênh đã chọn";
  $("commitPlaylist").disabled=playlistBusy||!preview||chosen.size===0||!$("playlistRights").checked;
  $("selectVisible").disabled=replacing;$("clearSelected").disabled=replacing;
}
function renderPlaylist(){
  const host=$("playlistEntries");host.replaceChildren();
  const entries=visiblePlaylist();
  for(const e of entries){
    const row=el("label","playlist-row");const check=el("input");check.type="checkbox";check.disabled=preview.replaceAll||e.action==="skip";check.checked=chosen.has(e.id);check.onchange=()=>{if(check.checked)chosen.add(e.id);else chosen.delete(e.id);playlistButtons()};
    const info=el("div","playlist-info");info.append(el("strong","",e.name),el("small","",e.group+" · "+e.host));const source=el("small","playlist-url",e.source);source.title=e.source;info.append(source);if(e.drmSuspected)info.append(el("small","muted","URL có nhãn DRM · chưa biết phát được không"));
    const action=el("span","pill",e.action==="skip"?"Đã có nguồn":e.action==="fill"?"Bổ sung URL":e.action==="update"?"Cập nhật URL":"Kênh mới");
    row.append(check,info,action);host.append(row);
  }
  if(!entries.length)host.append(el("p","empty","Không có kênh phù hợp."));
  playlistButtons();
}
async function fetchPreview(mode){
  if(playlistBusy)return;
  resetPlaylist();lastPreviewMode=mode;const gen=++playlistGeneration;playlistBusy=true;$("loadPreset").disabled=true;$("loadGithub").disabled=true;$("replaceImported").disabled=true;$("replaceAll").disabled=true;$("parsePlaylist").disabled=true;$("playlistError").textContent="Đang đọc danh sách…";
  try{
    const b=await api("/api/playlists/preview","POST",mode==="paste"?{mode,text:$("playlistText").value,replaceAll:$("replaceAll").checked}:{mode,replaceImported:$("replaceImported").checked,replaceAll:$("replaceAll").checked});
    if(gen!==playlistGeneration)return;
    preview=b;if(b.replaceAll)chosen=new Set(b.entries.map(e=>e.id));$("playlistError").textContent="";$("playlistResults").hidden=false;
    $("playlistSummary").textContent=b.entries.length+" mục có URL hợp lệ về định dạng / "+b.total+" mục";
    const x=b.skipped;$("playlistSkipped").textContent="Bỏ qua: "+x.missingUrl+" thiếu URL · "+x.unsupported+" không hỗ trợ · "+x.duplicate+" trùng"+(x.music?" · "+x.music+" kênh nhạc":"")+(x.drm?" · "+x.drm+" URL có dấu hiệu DRM":"")+". Chưa kiểm tra khả năng phát."+(b.entries.some(e=>e.drmSuspected)?" "+b.entries.filter(e=>e.drmSuspected).length+" URL có nhãn DRM, được giữ nguyên từ playlist; không hỗ trợ bypass.":"");
    const all=el("option","","Tất cả nhóm");all.value="";$("playlistGroup").append(all);
    for(const g of [...new Set(b.entries.map(e=>e.group))]){const opt=el("option","",g);opt.value=g;$("playlistGroup").append(opt)}
    renderPlaylist();
  }catch(e){if(gen===playlistGeneration)$("playlistError").textContent=e.message}
  finally{if(gen===playlistGeneration){playlistBusy=false;$("loadPreset").disabled=false;$("loadGithub").disabled=false;$("replaceAll").disabled=mode==="github";$("replaceImported").disabled=$("replaceAll").checked;$("parsePlaylist").disabled=false;playlistButtons()}}
}
$("loadPreset").onclick=()=>fetchPreview("preset");
$("loadGithub").onclick=()=>{$("replaceAll").checked=false;fetchPreview("github")};
$("replaceImported").onchange=()=>{if(lastPreviewMode!=="paste")fetchPreview(lastPreviewMode)};
$("replaceAll").onchange=()=>{if($("replaceAll").checked)$("replaceImported").checked=false;fetchPreview(lastPreviewMode==="github"?"preset":lastPreviewMode)};
$("parsePlaylist").onclick=()=>fetchPreview("paste");
$("playlistSearch").oninput=renderPlaylist;$("playlistGroup").onchange=renderPlaylist;
$("selectVisible").onclick=()=>{for(const e of visiblePlaylist())if(e.action!=="skip")chosen.add(e.id);renderPlaylist()};
$("clearSelected").onclick=()=>{chosen.clear();renderPlaylist()};
$("playlistRights").onchange=playlistButtons;
$("commitPlaylist").onclick=async()=>{
  if(!preview||!chosen.size||!$("playlistRights").checked||playlistBusy)return;
  if(preview.replaceAll&&!confirm("Thay toàn bộ "+preview.replacingCount+" kênh IPTV hiện tại bằng "+preview.entries.length+" kênh trong playlist này? Backend sẽ lưu backup trước."))return;
  playlistBusy=true;playlistButtons();const gen=playlistGeneration;
  try{
    const replacing=preview.replaceAll,previewId=preview.id,selectedIds=[...chosen];
    if(replacing&&playback.active)await halt();
    if(gen!==playlistGeneration)return;
    const result=await api("/api/playlists/import","POST",{previewId,selected:selectedIds,authorized:true,replaceAll:replacing});
    await refresh();
    if(gen===playlistGeneration){$("playlistDialog").close();showWatch();message(result.replaceAll?"Đã thay toàn bộ "+result.total+" kênh IPTV. Backup: "+result.backup:"Đã import: "+result.added+" kênh mới, "+result.filled+" nguồn được bổ sung, "+(result.updated||0)+" URL cập nhật, "+result.skipped+" bỏ qua. Nguồn chưa được kiểm tra.");}
  }catch(e){if(gen===playlistGeneration)$("playlistError").textContent=e.message}
  finally{if(gen===playlistGeneration){playlistBusy=false;playlistButtons()}}
};
