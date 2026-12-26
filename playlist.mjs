// Import channel-list metadata only. This module never probes media streams.
export const GIST_PAGE="https://gist.github.com/quanghuyhh/3caf2d5809d12fe932f7ca30db51d6f8";
export const GIST_RAW=GIST_PAGE+"/raw/7372b4bb36ba43516a036c9840a577946ca630f8/tv.m3u8";
const GIST_ID="3caf2d5809d12fe932f7ca30db51d6f8";
export const GITHUB_PAGE="https://github.com/khanh71/All-In-One-IPTV/blob/main/http-iptv.m3u";
export const PRESET_ORIGIN="user-playlist-2026-12-27";
export const GITHUB_RAW="https://raw.githubusercontent.com/khanh71/All-In-One-IPTV/main/http-iptv.m3u";
const MAX_BYTES=512*1024;
function failure(message,status=400){return Object.assign(new Error(message),{status})}
function splitMeta(line){
  let quoted=false;
  for(let i=0;i<line.length;i++){
    if(line[i]==='"'&&line[i-1]!=="\\")quoted=!quoted;
    if(line[i]===","&&!quoted)return [line.slice(0,i),line.slice(i+1).trim()];
  }
  return [line,""];
}
function attribute(text,name){return text.match(new RegExp(name+'\\s*=\\s*"([^"]*)"','i'))?.[1]||""}
export function cleanGroup(value){return (value.replace(/^\s*(?:[\u{1F1E6}-\u{1F1FF}]+\s*)?\|\s*/u,"").trim()||"Khác").slice(0,60)}
export function channelKey(value){
  const key=String(value).normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase().replace(/đ/g,"d").replace(/[^a-z0-9]/g,"");
  return ["hanoitv","hanoitv1","hanoitv1hd"].includes(key)?"hanoitv1":key;
}
function validSource(value){try{const u=new URL(value);return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password&&value.length<=2048}catch{return false}}
export function parsePlaylist(text,{gist=false,publicSource=false}={}){
  if(typeof text!=="string"||Buffer.byteLength(text)>MAX_BYTES)throw failure("Playlist phải nhỏ hơn 512 KB.",413);
  const lines=text.replace(/^\uFEFF/,"").split(/\r?\n/).map(x=>x.trim());
  if(!lines.find(Boolean)?.startsWith("#EXTM3U"))throw failure("File phải là danh sách M3U/M3U8 bắt đầu bằng #EXTM3U.");
  if(lines.some(x=>/^#EXT-X-/i.test(x)))throw failure("Đây là HLS media/master manifest, không phải playlist nhiều kênh IPTV.");
  const entries=[],skipped={missingUrl:0,unsupported:0,duplicate:0,music:0,drm:0};
  const seenNames=new Set(),seenSources=new Set();
  let pending=null,total=0;
  for(const line of lines){
    if(/^#EXTINF:/i.test(line)){
      if(pending)skipped.missingUrl++;
      const [meta,name]=splitMeta(line);
      const title=(name||attribute(meta,"tvg-name")).trim().slice(0,80);
      pending={name:title,group:cleanGroup(attribute(meta,"group-title"))};
      total++;
      if(total>1000)throw failure("Tối đa 1000 mục kênh mỗi playlist.",413);
      continue;
    }
    if(!pending||!line||line.startsWith("#"))continue;
    const item=pending;pending=null;
    if(!item.name||!validSource(line)){skipped.unsupported++;continue}
    // The public third-party Gist contains dedicated music channels. Do not
    // import those from that source, or fetch any channel while parsing.
    if((gist||publicSource)&&/\b(?:music|radio)\b|ca\s*nhạc|âm\s*nhạc/i.test(item.name+" "+item.group)){skipped.music++;continue}
    // A URL with a DRM-related label is not proof of encryption, but leave it
    // out of the FFmpeg prototype rather than trying to bypass protection.
    const drmSuspected=/drm|widevine|fairplay|playready/i.test(new URL(line).hostname+new URL(line).pathname);
    if(publicSource&&drmSuspected){skipped.drm++;continue}
    const key=channelKey(item.name);
    if(!key||seenNames.has(key)||seenSources.has(line)){skipped.duplicate++;continue}
    seenNames.add(key);seenSources.add(line);
    let host;
    try{host=new URL(line).hostname}catch{host=""}
    entries.push({id:String(entries.length+1),...item,source:line,host,...(drmSuspected?{drmSuspected:true}:{})});
  }
  if(pending)skipped.missingUrl++;
  return {entries,total,skipped};
}
export function annotateEntries(entries,channels,{replaceImported=false,replaceAll=false}={}){
  if(replaceAll){
    const old=new Map(channels.filter(c=>c.kind==="url"&&!c.locked).map(c=>[channelKey(c.name),c]));
    return entries.map(e=>({...e,action:old.has(channelKey(e.name))?"update":"add"}));
  }
  const byName=new Map(channels.map(c=>[channelKey(c.name),c]));
  const bySource=new Set(channels.filter(c=>c.source&&c.kind==="url").map(c=>c.source));
  return entries.map(e=>{const existing=byName.get(channelKey(e.name));let action="add";
    if(existing?.locked||bySource.has(e.source))action="skip";
    else if(existing?.source){
      action=replaceImported&&existing.kind==="url"&&existing.importedFrom?"update":"skip";
    }else if(existing)action="fill";
    return {...e,action};
  });
}
export function mergeSelected(channels,entries,selected,makeChannel,{origin,replaceImported=false}={}){
  const next=[...channels];let added=0,filled=0,updated=0,skipped=0;
  const wanted=new Set(selected);
  for(const entry of entries.filter(e=>wanted.has(e.id))){
    // Re-evaluate at commit time; concurrent edits never get overwritten.
    const action=annotateEntries([entry],next,{replaceImported})[0].action;
    if(action==="skip"){skipped++;continue}
    const existing=next.find(c=>channelKey(c.name)===channelKey(entry.name));
    const payload={name:existing?.name||entry.name,group:entry.group,kind:"url",source:entry.source,description:entry.drmSuspected?"URL có nhãn DRM · chưa kiểm tra; không hỗ trợ giải mã DRM":"Nhập từ playlist · chưa kiểm tra nguồn"};
    const channel={...makeChannel(payload,existing||{}),importedFrom:origin||"m3u",...(entry.drmSuspected?{drmSuspected:true}:{})};
    if(action==="fill"||action==="update"){
      next[next.findIndex(c=>c.id===existing.id)]=channel;
      if(action==="fill")filled++;else updated++;
    }
    else{next.push(channel);added++}
  }
  return {channels:next,added,filled,updated,skipped};
}
// Full replacement is explicit and uses every validated entry. Preserve demo
// and local media channels; old URL records do not survive by omission.
export function replacePlaylist(channels,entries,makeChannel,{origin}={}){
  if(!entries.length)throw failure("Không thể thay danh sách bằng playlist rỗng.");
  const preserved=channels.filter(c=>c.kind!=="url"||c.locked);
  const previous=channels.filter(c=>c.kind==="url"&&!c.locked);
  const byName=new Map(previous.map(c=>[channelKey(c.name),c]));
  const names=new Set(),sources=new Set(),usedIds=new Set(preserved.map(c=>c.id));
  let updated=0,added=0;
  const imported=entries.map(e=>{
    const key=channelKey(e.name);
    if(!key||!validSource(e.source)||names.has(key)||sources.has(e.source))throw failure("Playlist có kênh lỗi hoặc trùng lặp.");
    names.add(key);sources.add(e.source);
    const old=byName.get(key);
    // Retain matching IDs for clients, but discard old source metadata.
    const existing=old&&!usedIds.has(old.id)?{id:old.id}:{};
    const channel={...makeChannel({name:e.name,group:e.group,kind:"url",source:e.source,
      description:e.drmSuspected?"URL có nhãn DRM · chưa kiểm tra; không hỗ trợ giải mã DRM":"Nhập từ playlist · chưa kiểm tra nguồn"},existing),
      importedFrom:origin||"m3u",...(e.drmSuspected?{drmSuspected:true}:{})};
    usedIds.add(channel.id);
    if(existing.id)updated++;else added++;
    return channel;
  });
  return {channels:[...preserved,...imported],added,updated,removed:previous.length-updated,preserved:preserved.length,total:imported.length};
}
export async function fetchGistPlaylist(fetchFn=fetch){
  const signal=AbortSignal.timeout(12000);let url=GIST_RAW;
  try{
    for(let n=0;n<3;n++){
      const response=await fetchFn(url,{signal,redirect:"manual",headers:{Accept:"text/plain, application/vnd.apple.mpegurl, */*"}});
      if([301,302,303,307,308].includes(response.status)){
        const location=response.headers.get("location");
        await response.body?.cancel();
        const next=new URL(location,url);
        if(next.protocol!=="https:"||!["gist.github.com","gist.githubusercontent.com"].includes(next.hostname)||!next.pathname.startsWith("/quanghuyhh/"+GIST_ID+"/raw/"))throw failure("Gist redirect không hợp lệ.",502);
        url=next.href;continue;
      }
      if(!response.ok)throw failure("Không tải được Gist (HTTP "+response.status+"). Hãy tải Raw và nhập file.",502);
      const reader=response.body.getReader();let bytes=0;const decoder=new TextDecoder();let text="";
      try{while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>MAX_BYTES)throw failure("Gist vượt giới hạn 512 KB.",413);text+=decoder.decode(value,{stream:true})}text+=decoder.decode()}finally{await reader.cancel().catch(()=>{})}
      return text;
    }
    throw failure("Gist redirect quá nhiều lần.",502);
  }catch(e){if(e.status)throw e;throw failure("Không kết nối được Gist. Tải Raw bằng trình duyệt rồi nhập file.",502)}
}

// Only the fixed repository playlist text is fetched, never its stream URLs.
export async function fetchGithubPlaylist(fetchFn=fetch){
  try{
    const response=await fetchFn(GITHUB_RAW,{signal:AbortSignal.timeout(12000),redirect:"error",headers:{Accept:"text/plain, application/vnd.apple.mpegurl"}});
    if(!response.ok)throw failure("GitHub HTTP "+response.status+". Dùng bản có sẵn hoặc tải Raw.",502);
    const reader=response.body.getReader();let bytes=0;const decoder=new TextDecoder();let text="";
    try{while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>MAX_BYTES)throw failure("Playlist vượt giới hạn 512 KB.",413);text+=decoder.decode(value,{stream:true})}text+=decoder.decode()}finally{await reader.cancel().catch(()=>{})}
    return text;
  }catch(e){if(e.status)throw e;throw failure("Không kết nối được GitHub. Hãy dùng bản có sẵn.",502)}
}
