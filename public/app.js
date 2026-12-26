const $=id=>document.getElementById(id);
let channels=[],profiles={},selected=null,session=null,controller=null,objectURL=null,playing=false,generation=0,lastBytes=0,lastTime=Date.now(),editing=null;
async function api(url,method="GET",body){const r=await fetch(url,{method,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store"});const d=await r.json();if(!r.ok)throw Error(d.error||("HTTP "+r.status));return d}
function el(tag,cls,text){const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x}
const chip=c=>c.group==="Demo"?(c.id==="demo-motion"?"MT":"CB"):c.name.replace(/\s/g,"").slice(0,6).toUpperCase();
const ready=c=>Boolean(c.source);
function message(text="",error=false){$("message").textContent=text;$("message").classList.toggle("error",error)}
function status(text,on=false){$("playerState").textContent="● "+text;$("playerState").classList.toggle("on",on)}
function renderChannels(){const host=$("channels");host.replaceChildren();const q=$("search").value.trim().toLowerCase();const visible=channels.filter(c=>(c.name+" "+c.group).toLowerCase().includes(q));for(const group of [...new Set(visible.map(c=>c.group))]){host.append(el("div","group",group));for(const c of visible.filter(x=>x.group===group)){const b=el("button","channel"+(selected?.id===c.id?" selected":""));b.type="button";b.append(el("span","mini-chip",chip(c)));const name=el("span","channel-name");name.append(el("b","",c.name),el("small","",c.kind==="demo"?"Demo":ready(c)?(c.importedFrom?(c.lastValidatedAt?"Đã kiểm tra":"Chưa kiểm tra"):"Đã cấu hình"):"Chưa có nguồn"));b.append(name,el("i",ready(c)?(c.importedFrom&&!c.lastValidatedAt?"unverified":"ready"):""));b.onclick=()=>select(c.id);host.append(b)}}if(!visible.length)host.append(el("div","empty","Không tìm thấy kênh."));}
function renderSelection(){if(!selected)return;$("title").textContent=selected.name;$("channelChip").textContent=chip(selected);$("subtitle").textContent=selected.kind==="demo"?"Nguồn tổng hợp để kiểm tra · không âm thanh":ready(selected)?selected.group+" · "+(selected.kind==="url"?"URL stream":"File cá nhân"):"Chưa cấu hình nguồn phát";$("play").textContent=ready(selected)?"▶ Phát kênh":"＋ Cấu hình nguồn";$("play").disabled=false;$("validate").disabled=!ready(selected);$("copyStream").disabled=!ready(selected);renderChannels();}
async function select(id){await halt();selected=channels.find(c=>c.id===id);showWatch();message();renderSelection();}
function showWatch(){$("watch").hidden=false;$("metrics").hidden=false;$("manage").hidden=true;$("navWatch").classList.add("current");$("navManage").classList.remove("current");document.querySelector("h1").textContent="Xem truyền hình";}
function showManage(){$("watch").hidden=true;$("metrics").hidden=true;$("manage").hidden=false;$("navWatch").classList.remove("current");$("navManage").classList.add("current");document.querySelector("h1").textContent="Quản lý kênh";renderManage()}
function renderManage(){const host=$("manageList");host.replaceChildren();for(const c of channels){const row=el("div","manage-row");row.append(el("span","mini-chip",chip(c)));const info=el("div");info.append(el("b","",c.name),el("small","",c.group+" · "+(c.kind==="demo"?"Video thử nghiệm":ready(c)?(c.importedFrom?(c.lastValidatedAt?"Đã kiểm tra":"Chưa kiểm tra"):"Đã cấu hình"):"Chưa có URL/file")));row.append(info);if(!c.locked){const edit=el("button","secondary","Sửa");edit.onclick=()=>openEditor(c);const del=el("button","secondary","Xóa");del.onclick=async()=>{if(!confirm("Xóa "+c.name+"?"))return;try{if(selected?.id===c.id)await halt();await api("/api/channels/"+c.id,"DELETE");await refresh();}catch(e){alert(e.message)}};row.append(edit,del)}host.append(row)}}
async function refresh(){channels=await api("/api/channels");selected=channels.find(c=>c.id===selected?.id)||channels[0];renderSelection();renderManage()}
function profileUI(){const p=profiles[$("profile").value];if(!p)return;$("profileLabel").textContent=p.width+" × "+p.height+" · "+p.fps+" fps";$("streamFormat").textContent=p.format==="mp4"?"H.264":"MJPEG";$("sessionHint").textContent=p.format==="mp4"?"Web profile: MP4 phân mảnh, âm thanh nếu có.":"ESP32 profile: HTTP multipart MJPEG, video-only."}
function cleanPlayer(){controller?.abort();controller=null;const v=$("video");v.pause();v.removeAttribute("src");v.load();v.hidden=true;$("mjpeg").removeAttribute("src");$("mjpeg").hidden=true;if(objectURL){URL.revokeObjectURL(objectURL);objectURL=null;}$("placeholder").hidden=false;}
async function halt(){generation++;const old=session;session=null;playing=false;cleanPlayer();status("OFF AIR");$("stop").disabled=true;$("copyStream").disabled=!ready(selected);$("sessionState").textContent="Idle";$("bitrate").textContent="—";$("transferred").textContent="—";$("play").disabled=false;if(old){try{await api("/api/sessions/"+old.id,"DELETE")}catch{}}}
function waitEvent(target,event,signal){return new Promise((resolve,reject)=>{if(signal.aborted){reject(Error("Đã dừng"));return;}function clear(){target.removeEventListener(event,ok);target.removeEventListener("error",bad);signal.removeEventListener("abort",bad)}function ok(){clear();resolve()}function bad(){clear();reject(Error("Stream đã dừng hoặc không đọc được video."))}target.addEventListener(event,ok,{once:true});target.addEventListener("error",bad,{once:true});signal.addEventListener("abort",bad,{once:true})})}
async function playMP4(s,token){
  if(!window.MediaSource||!MediaSource.isTypeSupported(s.mime))throw Error("Trình duyệt không hỗ trợ MSE/H.264. Dùng Chrome/Edge hoặc thử profile MJPEG.");
  controller=new AbortController();const signal=controller.signal,v=$("video"),ms=new MediaSource();objectURL=URL.createObjectURL(ms);v.src=objectURL;v.hidden=false;$("placeholder").hidden=true;await waitEvent(ms,"sourceopen",signal);
  const sb=ms.addSourceBuffer(s.mime);
  const response=await fetch(s.url,{signal,cache:"no-store"});if(!response.ok)throw Error("Stream trả về HTTP "+response.status);
  const reader=response.body.getReader();let started=false;
  try{while(!signal.aborted&&token===generation){const {done,value}=await reader.read();if(done)break;if(!value?.length)continue;
    // Trim old buffered media so a long session does not fill browser memory.
    if(sb.buffered.length&&v.currentTime>35&&sb.buffered.start(0)<v.currentTime-30){sb.remove(0,v.currentTime-25);await waitEvent(sb,"updateend",signal)}
    sb.appendBuffer(value);await waitEvent(sb,"updateend",signal);
    if(!started&&sb.buffered.length&&sb.buffered.end(0)-sb.buffered.start(0)>.3){started=true;v.play().catch(()=>message("Nhấn Play trên video để bắt đầu."))}
    if(sb.buffered.length&&sb.buffered.end(sb.buffered.length-1)-v.currentTime>12&&!v.paused)v.currentTime=Math.max(0,sb.buffered.end(sb.buffered.length-1)-2);
  }}finally{reader.cancel().catch(()=>{})}
  if(!signal.aborted&&ms.readyState==="open")ms.endOfStream();
  if(token===generation&&playing)message("Nguồn đã kết thúc. Nhấn Dừng rồi phát lại.",true);
}
async function start(){if(!selected)return;if(!ready(selected)){openEditor(selected);return;}await halt();const token=++generation;$("play").disabled=true;$("stop").disabled=false;message("Đang kiểm tra nguồn và mở stream…");status("CONNECTING");try{
  const s=await api("/api/sessions","POST",{channelId:selected.id,profile:$("profile").value});if(token!==generation){await api("/api/sessions/"+s.id,"DELETE").catch(()=>{});return;}
  session=s;playing=true;lastBytes=0;lastTime=Date.now();$("copyStream").disabled=false;status("LIVE",true);$("sessionState").textContent="Streaming";message(s.sourceInfo.hasAudio&&s.profile.format==="mp4"?"Video + audio.":"Đang phát video-only.");
  if(s.profile.format==="mjpeg"){$("placeholder").hidden=true;$("mjpeg").hidden=false;$("mjpeg").src=s.url;$("mjpeg").onerror=()=>{if(token===generation&&playing)message("Không đọc được MJPEG. Kiểm tra trạng thái phiên.",true)};}
  else await playMP4(s,token);
}catch(e){if(token===generation){await halt();message(e.message,true);status("ERROR")}}}
function openEditor(c=null){editing=c?.id||null;const f=$("form");f.reset();$("editorTitle").textContent=c?"Sửa "+c.name:"Thêm kênh";for(const key of ["name","group","kind","source","description"])f.elements[key].value=c?.[key]??(key==="kind"?"url":"");$("formError").textContent="";sourceHint();$("editor").showModal()}
function sourceHint(){const file=$("form").elements.kind.value==="file";$("form").elements.source.placeholder=file?"clip.mp4":"https://…/index.m3u8";$("sourceHint").textContent=file?"Đặt video được phép sử dụng vào thư mục media/ trước.":"Dán URL stream trực tiếp đã được cấp quyền, không phải URL trang web."}
$("form").elements.kind.onchange=sourceHint;
$("form").onsubmit=async e=>{e.preventDefault();const b=Object.fromEntries(new FormData($("form")));const submit=$("form").querySelector('[type="submit"]');submit.disabled=true;try{if(editing===selected?.id)await halt();const saved=await api(editing?"/api/channels/"+editing:"/api/channels",editing?"PUT":"POST",b);$("editor").close();await refresh();selected=channels.find(c=>c.id===saved.id);renderSelection();message("Đã lưu kênh.");renderManage()}catch(e){$("formError").textContent=e.message}finally{submit.disabled=false}};
for(const id of ["addSide","addHeader","addManage"])$(id).onclick=()=>openEditor();
for(const id of ["cancelEditor","closeEditor"])$(id).onclick=()=>$("editor").close();
$("search").oninput=renderChannels;$("navWatch").onclick=showWatch;$("navManage").onclick=showManage;$("profile").onchange=async()=>{await halt();profileUI();message()};$("play").onclick=start;$("stop").onclick=async()=>{await halt();message("Đã dừng stream.")};
$("validate").onclick=async()=>{if(!selected)return;const c=selected;$("validate").disabled=true;message("Đang kiểm tra nguồn…");try{const info=await api("/api/channels/"+c.id+"/validate","POST",{});if(selected?.id===c.id)message("Nguồn hợp lệ · "+info.width+" × "+info.height+" · "+info.codec+" · "+(info.hasAudio?"có audio":"không audio"));if(c.importedFrom){channels=await api("/api/channels");selected=channels.find(x=>x.id===selected?.id)||selected;renderChannels();renderManage();}}catch(e){if(selected?.id===c.id)message(e.message,true)}finally{$("validate").disabled=!ready(selected)}};
$("copyStream").onclick=async()=>{if(!selected||!ready(selected))return;const button=$("copyStream");button.disabled=true;try{const profile=$("profile").value==="web"?"esp32-standard":$("profile").value;const s=await api("/api/sessions","POST",{channelId:selected.id,profile});const url=new URL(s.url,location.href).href;window.prompt("URL MJPEG dùng một lần · kết nối trong 60 giây (tạo session riêng cho ESP32):",url);message("Đã tạo phiên MJPEG riêng. Lưu ý đổi localhost thành IP LAN khi dùng ESP32.");}catch(e){message(e.message,true)}finally{button.disabled=!ready(selected)}};

async function update(){try{const s=await api("/api/system");$("serverDot").classList.remove("off");$("serverText").textContent="Online · "+s.activeStreams+" stream";$("cpu").textContent=s.cpu+"%";$("cpuBar").style.width=s.cpu+"%";const ram=Math.round(s.ramUsed/s.ramTotal*100);$("ram").textContent=ram+"%";$("ramBar").style.width=ram+"%";$("streamCount").textContent=s.activeStreams+" / "+s.maxStreams+" stream";}catch{$("serverDot").classList.add("off");$("serverText").textContent="Offline";}
if(session){const current=session;try{const s=await api("/api/sessions/"+current.id);if(session!==current)return;const now=Date.now(),kbps=Math.max(0,Math.round((s.bytes-lastBytes)*8/(now-lastTime||1)));lastTime=now;lastBytes=s.bytes;$("bitrate").textContent=kbps+" kbps";$("transferred").textContent=(s.bytes/1048576).toFixed(1)+" MB";$("sessionState").textContent=s.status;if(["stopped","error","ended"].includes(s.status)){await halt();message(s.error||"Phiên phát đã kết thúc.",Boolean(s.error));}}catch{}}
}
window.addEventListener("pagehide",()=>{if(session)fetch("/api/sessions/"+session.id,{method:"DELETE",keepalive:true}).catch(()=>{})});
(async()=>{try{profiles=await api("/api/profiles");for(const [id,p] of Object.entries(profiles)){const o=el("option","",p.name);o.value=id;$("profile").append(o)}profileUI();await refresh();await update();setInterval(update,1800)}catch(e){message("Không kết nối được backend: "+e.message,true)}})();

let preview=null,chosen=new Set(),playlistBusy=false,playlistGeneration=0,lastPreviewMode="preset";
function resetPlaylist(){
  preview=null;chosen.clear();$("playlistResults").hidden=true;$("playlistError").textContent="";$("playlistRights").checked=false;$("playlistSearch").value="";$("playlistGroup").replaceChildren();$("playlistEntries").replaceChildren();
}
function openPlaylist(){playlistGeneration++;playlistBusy=false;resetPlaylist();$("playlistText").value="";$("playlistFile").value="";$("loadPreset").disabled=false;$("loadGithub").disabled=false;$("replaceImported").checked=false;$("parsePlaylist").disabled=false;$("playlistDialog").showModal();fetchPreview("preset")}
for(const id of ["importHeader","importManage"])$(id).onclick=openPlaylist;
$("closePlaylist").onclick=()=>$("playlistDialog").close();
$("playlistDialog").addEventListener("close",()=>{playlistGeneration++;playlistBusy=false;});
$("playlistFile").onchange=async()=>{const f=$("playlistFile").files?.[0];if(!f)return;if(f.size>512*1024){$("playlistError").textContent="File lớn hơn 512 KB.";return;}try{$("playlistText").value=await f.text();$("playlistError").textContent=""}catch{$("playlistError").textContent="Không đọc được file."}};
function visiblePlaylist(){const q=$("playlistSearch").value.trim().toLocaleLowerCase(),group=$("playlistGroup").value;return (preview?.entries||[]).filter(e=>(!group||e.group===group)&&(e.name+" "+e.host+" "+e.group).toLocaleLowerCase().includes(q));}
function playlistButtons(){$("playlistSelected").textContent=chosen.size+" kênh đã chọn";$("commitPlaylist").disabled=playlistBusy||!preview||chosen.size===0||!$("playlistRights").checked;}
function renderPlaylist(){
  const host=$("playlistEntries");host.replaceChildren();
  const entries=visiblePlaylist();
  for(const e of entries){
    const row=el("label","playlist-row");const check=el("input");check.type="checkbox";check.disabled=e.action==="skip";check.checked=chosen.has(e.id);check.onchange=()=>{if(check.checked)chosen.add(e.id);else chosen.delete(e.id);playlistButtons()};
    const info=el("div","playlist-info");info.append(el("strong","",e.name),el("small","",e.group+" · "+e.host));const source=el("small","playlist-url",e.source);source.title=e.source;info.append(source);
    const action=el("span","pill",e.action==="skip"?"Đã có nguồn":e.action==="fill"?"Bổ sung URL":e.action==="update"?"Cập nhật URL":"Kênh mới");
    row.append(check,info,action);host.append(row);
  }
  if(!entries.length)host.append(el("p","empty","Không có kênh phù hợp."));
  playlistButtons();
}
async function fetchPreview(mode){
  if(playlistBusy)return;
  resetPlaylist();lastPreviewMode=mode;const gen=++playlistGeneration;playlistBusy=true;$("loadPreset").disabled=true;$("loadGithub").disabled=true;$("replaceImported").disabled=true;$("parsePlaylist").disabled=true;$("playlistError").textContent="Đang đọc danh sách…";
  try{
    const b=await api("/api/playlists/preview","POST",mode==="paste"?{mode,text:$("playlistText").value}:{mode,replaceImported:$("replaceImported").checked});
    if(gen!==playlistGeneration)return;
    preview=b;$("playlistError").textContent="";$("playlistResults").hidden=false;
    $("playlistSummary").textContent=b.entries.length+" mục có URL hợp lệ về định dạng / "+b.total+" mục";
    const x=b.skipped;$("playlistSkipped").textContent="Bỏ qua: "+x.missingUrl+" thiếu URL · "+x.unsupported+" không hỗ trợ · "+x.duplicate+" trùng"+(x.music?" · "+x.music+" kênh nhạc":"")+(x.drm?" · "+x.drm+" URL có dấu hiệu DRM":"")+". Chưa kiểm tra khả năng phát.";
    const all=el("option","","Tất cả nhóm");all.value="";$("playlistGroup").append(all);
    for(const g of [...new Set(b.entries.map(e=>e.group))]){const opt=el("option","",g);opt.value=g;$("playlistGroup").append(opt)}
    renderPlaylist();
  }catch(e){if(gen===playlistGeneration)$("playlistError").textContent=e.message}
  finally{if(gen===playlistGeneration){playlistBusy=false;$("loadPreset").disabled=false;$("loadGithub").disabled=false;$("replaceImported").disabled=false;$("parsePlaylist").disabled=false;playlistButtons()}}
}
$("loadPreset").onclick=()=>fetchPreview("preset");
$("loadGithub").onclick=()=>fetchPreview("github");
$("replaceImported").onchange=()=>{if(lastPreviewMode!=="paste")fetchPreview(lastPreviewMode)};
$("parsePlaylist").onclick=()=>fetchPreview("paste");
$("playlistSearch").oninput=renderPlaylist;$("playlistGroup").onchange=renderPlaylist;
$("selectVisible").onclick=()=>{for(const e of visiblePlaylist())if(e.action!=="skip")chosen.add(e.id);renderPlaylist()};
$("clearSelected").onclick=()=>{chosen.clear();renderPlaylist()};
$("playlistRights").onchange=playlistButtons;
$("commitPlaylist").onclick=async()=>{
  if(!preview||!chosen.size||!$("playlistRights").checked||playlistBusy)return;
  playlistBusy=true;playlistButtons();const gen=playlistGeneration;
  try{
    const result=await api("/api/playlists/import","POST",{previewId:preview.id,selected:[...chosen],authorized:true});
    await refresh();
    if(gen===playlistGeneration){$("playlistDialog").close();showWatch();message("Đã import: "+result.added+" kênh mới, "+result.filled+" nguồn được bổ sung, "+(result.updated||0)+" URL cập nhật, "+result.skipped+" bỏ qua. Nguồn chưa được kiểm tra.");}
  }catch(e){if(gen===playlistGeneration)$("playlistError").textContent=e.message}
  finally{if(gen===playlistGeneration){playlistBusy=false;playlistButtons()}}
};
