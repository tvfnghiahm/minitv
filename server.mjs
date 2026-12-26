import { Transform } from "node:stream";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { parsePlaylist, annotateEntries, mergeSelected, fetchGistPlaylist, GIST_PAGE, fetchGithubPlaylist, GITHUB_PAGE } from "./playlist.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root,"data"));
const mediaDir = path.resolve(process.env.MEDIA_DIR || path.join(root,"media"));
const dbFile = path.join(dataDir,"channels.json");
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 3000);
const MAX_STREAMS = 2;
const profiles = {
  web: { name:"Web · 640 × 360", width:640, height:360, fps:25, format:"mp4" },
  "esp32-mini": {name:"ESP32 · 240 × 240",width:240,height:240,fps:15,format:"mjpeg"},
  "esp32-standard": {name:"ESP32 · 320 × 240",width:320,height:240,fps:20,format:"mjpeg"},
  "esp32-large": {name:"ESP32 · 480 × 320",width:480,height:320,fps:15,format:"mjpeg"}
};
const seeds = [
  {id:"demo-motion",name:"Motion test",group:"Demo",kind:"demo",source:"testsrc2",description:"Animated color pattern · synthetic · silent",locked:true},
  {id:"demo-bars",name:"Color bars",group:"Demo",kind:"demo",source:"smptebars",description:"Broadcast color calibration · synthetic · silent",locked:true},
  ...["VTV1","VTV2","VTV3","VTV4","VTV5","VTV7","VTV8","VTV9","HTV7","HTV9","Hà Nội TV"].map((name,i)=>({id:"vn-"+i,name,group:name.startsWith("VTV")?"VTV":name.startsWith("HTV")?"HTV":"Địa phương",kind:"url",source:"",description:"Chưa cấu hình nguồn phát"}))
];
await fs.mkdir(dataDir,{recursive:true});
await fs.mkdir(mediaDir,{recursive:true});
let channels;
try { channels=JSON.parse(await fs.readFile(dbFile,"utf8")); if(!Array.isArray(channels)) throw Error("Invalid channels database"); }
catch(e) { if(e.code!=="ENOENT") throw e; channels=seeds; await save(); }
async function save(){await fs.writeFile(dbFile+".tmp",JSON.stringify(channels,null,2));await fs.rename(dbFile+".tmp",dbFile);}
// Calibration channel, available even for existing databases.
if(!channels.some(c=>c.id==="demo-sync"))channels.push({
  id:"demo-sync",name:"Flash + beep",group:"Demo",kind:"demo",source:"sync",locked:true
});
let writeQueue=Promise.resolve();
function change(fn){const result=writeQueue.then(async()=>{const value=fn();await save();return value});writeQueue=result.catch(()=>{});return result;}
const sessions=new Map();
const playlistPreviews=new Map();
let active=0;
const staticFiles={"/": ["index.html","text/html; charset=utf-8"],"/app.js":["app.js","text/javascript; charset=utf-8"],"/style.css":["style.css","text/css; charset=utf-8"]};
function json(res,status,value){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});res.end(JSON.stringify(value));}
function err(status,message){return Object.assign(new Error(message),{status});}
function channelFor(id){const channel=channels.find(x=>x.id===id);if(!channel)throw err(404,"Không tìm thấy kênh.");return channel;}
function validateChannel(body,existing={}){
  if(existing.locked)throw err(400,"Không thể chỉnh sửa kênh demo.");
  const name=String(body.name||"").trim(),group=String(body.group||"Khác").trim().slice(0,60);
  const kind=body.kind||"url",source=String(body.source||"").trim();
  if(!name||name.length>80)throw err(400,"Tên kênh phải từ 1–80 ký tự.");
  if(!["url","file"].includes(kind))throw err(400,"Loại nguồn không hợp lệ.");
  if(source.length>2048)throw err(400,"Nguồn quá dài.");
  if(source&&kind==="url"){let url;try{url=new URL(source)}catch{throw err(400,"URL không hợp lệ.")}if(!["http:","https:"].includes(url.protocol)||url.username||url.password)throw err(400,"Chỉ hỗ trợ HTTP(S) không chứa thông tin đăng nhập.");}
  if(source&&kind==="file"&&(!/^[^/\\]+\.(mp4|mkv|mov|webm|m4v|ts)$/i.test(source)||source.startsWith(".")))throw err(400,"Nhập tên file trong thư mục media, ví dụ clip.mp4.");
  return {id:existing.id||randomUUID(),name,group,kind,source,description:String(body.description||"").trim().slice(0,160),...(source===existing.source&&existing.importedFrom?{importedFrom:existing.importedFrom,lastValidatedAt:existing.lastValidatedAt}:{} )};
}
async function body(req,limit=65536){let chunks=[],bytes=0; for await(const c of req){bytes+=c.length;if(bytes>limit)throw err(413,"Dữ liệu quá lớn");chunks.push(c);}try{return JSON.parse(Buffer.concat(chunks).toString()||"{}")}catch{throw err(400,"JSON không hợp lệ")}}
async function input(channel, realtime=true){
  if(!channel.source)throw err(400,"Kênh chưa có nguồn. Hãy cấu hình URL phát hợp lệ hoặc file cá nhân.");
  if(channel.kind==="demo"&&channel.source==="sync")return [
    "-re","-f","lavfi","-i",
    "color=black:s=320x240:r=30,drawbox=color=white:t=fill:enable='lt(mod(t,1),0.10)'[out0];"+
    "aevalsrc='0.2*sin(2*PI*440*t)*lt(mod(t,1),0.10)':s=16000[out1]"
  ];
  if(channel.kind==="demo")return [...(realtime?["-re"]:[]),"-f","lavfi","-i",channel.source+"=size=640x360:rate=25"];
  if(channel.kind==="file"){
    const filename=await fs.realpath(path.join(mediaDir,channel.source)).catch(()=>{throw err(400,"Không tìm thấy file trong media/")});
    const real=await fs.realpath(mediaDir);if(!filename.startsWith(real+path.sep))throw err(400,"File không hợp lệ.");
    if(!(await fs.stat(filename)).isFile())throw err(400,"Nguồn không phải file.");
    return [...(realtime?["-re","-stream_loop","-1"]:[]),"-i",filename];
  }
  return ["-rw_timeout","10000000","-protocol_whitelist","http,https,tcp,tls,crypto","-i",channel.source];
}
async function probe(channel){
  if(channel.kind==="demo")return {hasVideo:true,hasAudio:channel.source==="sync",width:channel.source==="sync"?320:640,height:channel.source==="sync"?240:360,codec:"synthetic"};
  const args=await input(channel,false);
  const result=await new Promise((resolve,reject)=>{
    const proc=spawn("ffprobe",["-v","error",...args,"-show_entries","stream=codec_type,codec_name,width,height","-of","json"],{stdio:["ignore","pipe","pipe"]});
    let out="",error="",timedOut=false;
    proc.stdout.on("data",b=>{if(out.length<100000)out+=b});
    proc.stderr.on("data",b=>{if(error.length<10000)error+=b});
    const timer=setTimeout(()=>{timedOut=true;proc.kill("SIGKILL")},14000);
    proc.on("error",e=>{clearTimeout(timer);reject(err(503,"Không chạy được ffprobe: "+e.code))});
    proc.on("close",code=>{clearTimeout(timer);if(timedOut)reject(err(504,"Nguồn không phản hồi trong 14 giây."));else if(code!==0)reject(err(422,"Không đọc được nguồn video. Kiểm tra URL, quyền truy cập hoặc định dạng."));else{try{resolve(JSON.parse(out))}catch{reject(err(422,"Không phân tích được nguồn."))}}});
  });
  const video=result.streams?.find(s=>s.codec_type==="video");
  if(!video)throw err(422,"Nguồn không có video.");
  return {hasVideo:true,hasAudio:result.streams.some(s=>s.codec_type==="audio"),width:video.width,height:video.height,codec:video.codec_name};
}
function publicSession(s){return {
  audio:s.pcm?{url:"/stream/"+s.id+"/audio.pcm",format:"s16le",rate:16000,channels:1}:undefined,
  id:s.id,channelId:s.channel.id,profile:s.profile,sourceInfo:s.sourceInfo,status:s.status,bytes:s.bytes,startedAt:s.startedAt,error:s.error||null,url:"/stream/"+s.id+(s.profile.format==="mp4"?"/video.mp4":"/video.mjpeg"),mime:s.profile.format==="mp4"?'video/mp4; codecs="avc1.42C01F'+(s.sourceInfo.hasAudio?', mp4a.40.2':'')+'"':"multipart/x-mixed-replace"};}
function finishPCM(s){
  if(s.audio&&!s.audio.writableEnded)s.audio.end();
}
function stop(s){finishPCM(s);if(s.status==="stopped")return;s.status="stopped";s.endedAt=Date.now();if(s.proc&&!s.proc.killed){s.proc.kill("SIGTERM");const p=s.proc;setTimeout(()=>{if(p.exitCode===null&&p.signalCode===null)p.kill("SIGKILL")},1500).unref();}if(s.res&&!s.res.writableEnded)s.res.end();}
// FFmpeg emits constant-rate frames starting at zero. Parse by length so
// a JPEG containing header-like bytes cannot acquire a second timestamp.
function timestamp(fps){
  let pending=Buffer.alloc(0),frame=0;
  return new Transform({transform(chunk,encoding,done){
    pending=Buffer.concat([pending,chunk]);
    while(true){
      const end=pending.indexOf("\r\n\r\n");
      if(end<0){
        if(pending.length>512)return done(Error("multipart header"));
        break;
      }
      const header=pending.subarray(0,end).toString("ascii");
      const length=Number(header.match(/content-length: *(\d+)/i)?.[1]);
      if(!length||length>131072)return done(Error("multipart length"));
      if(pending.length<end+4+length)break;
      this.push(header+"\r\nX-PTS-Ms: "+Math.round(frame++*1000/fps)+"\r\n\r\n");
      this.push(pending.subarray(end+4,end+4+length));
      pending=pending.subarray(end+4+length);
    }
    done();
  }});
}
function attachPCM(res,s){
  if(!s.pcm||s.status!=="streaming"||s.audio||s.expired)throw err(404,"PCM unavailable");
  s.audio=res;
  res.writeHead(200,{"Content-Type":"audio/pcm","Cache-Control":"no-store","X-Accel-Buffering":"no"});
  res.flushHeaders();
  const pipe=s.proc.stdio[3];
  const detach=()=>{pipe.unpipe(res);pipe.resume();};
  res.on("close",detach);
  res.on("timeout",()=>res.destroy());
  res.setTimeout(3000);
  pipe.pipe(res);
}
function streamArgs(s,args){
  const p=s.profile;
  const filter="scale="+p.width+":"+p.height+":force_original_aspect_ratio=decrease:force_divisible_by=2,pad="+p.width+":"+p.height+":(ow-iw)/2:(oh-ih)/2,fps="+p.fps+(s.pcm?":start_time=0":"");
  const base=["-hide_banner","-loglevel","warning","-nostdin",...args,"-map","0:v:0","-vf",filter,"-threads","2"];
  if(p.format==="mjpeg")return [...base,"-an","-c:v","mjpeg","-q:v","7","-pix_fmt","yuvj420p","-f","mpjpeg","-boundary_tag","minitvframe","pipe:1",
    ...(s.pcm?["-map","0:a:0","-af","aresample=16000:async=1:first_pts=0",
      "-ac","1","-ar","16000","-c:a","pcm_s16le","-f","s16le","pipe:3"]:[])];
  return [...base,...(s.sourceInfo.hasAudio?["-map","0:a:0","-c:a","aac","-b:a","96k","-ac","2","-ar","44100"]:["-an"]),"-c:v","libx264","-preset","veryfast","-tune","zerolatency","-profile:v","baseline","-level","3.1","-pix_fmt","yuv420p","-g",String(p.fps),"-keyint_min",String(p.fps),"-sc_threshold","0","-movflags","+frag_keyframe+empty_moov+default_base_moof","-frag_duration","1000000","-f","mp4","pipe:1"];
}
async function stream(req,res,s,extension){
  if(extension==="audio.pcm")return attachPCM(res,s);
  if(s.status!=="ready")throw err(409,"Session không còn sẵn sàng. Hãy phát lại.");
  if(extension!==(s.profile.format==="mp4"?"video.mp4":"video.mjpeg"))throw err(404,"Định dạng không tồn tại.");
  if(active>=MAX_STREAMS)throw err(429,"Đã đạt giới hạn 2 stream đồng thời.");
  const args=await input(s.channel);
  if(s.pcm&&s.channel.kind==="url")args.unshift("-re");
  if(s.status!=="ready"||active>=MAX_STREAMS)throw err(409,"Session đã thay đổi.");
  active++;s.status="streaming";s.startedAt=Date.now();s.res=res;
  let released=false;const release=()=>{if(!released){active--;released=true;}};
  const proc=spawn("ffmpeg",streamArgs(s,args),{stdio:["ignore","pipe","pipe",s.pcm?"pipe":"ignore"]});s.proc=proc;
  if(s.pcm&&proc.stdio?.[3]){
    const pipe=proc.stdio[3];
    pipe.on("error",()=>finishPCM(s));
    // Keep sample zero until the companion GET. Abandon it on timeout.
    setTimeout(()=>{
      if(!s.audio){s.expired=true;pipe.resume();}
    },4000).unref();
  }
  let timer=setTimeout(()=>{s.error="Không nhận được frame trong 18 giây.";stop(s)},18000);
  let logs="";
  proc.stderr.on("data",b=>{logs=(logs+b).slice(-2000)});
  proc.stdout.on("data",b=>{s.bytes+=b.length;clearTimeout(timer);timer=setTimeout(()=>{s.error="Nguồn bị gián đoạn.";stop(s)},18000).unref();});
  proc.on("error",()=>{s.error="Không chạy được FFmpeg.";clearTimeout(timer);release();stop(s);});
  proc.on("close",code=>{finishPCM(s);clearTimeout(timer);release();if(s.status!=="stopped"&&code!==0){s.status="error";s.error="FFmpeg không thể phát nguồn video.";s.endedAt=Date.now();console.warn("Stream failed",s.id,logs.replace(/https?:\/\/[^\s]+/g,"[URL]"));}else if(s.status!=="stopped"){s.status="ended";s.endedAt=Date.now();}if(!res.writableEnded)res.end();});
  res.on("close",()=>{clearTimeout(timer);stop(s)});
  res.writeHead(200,{"Content-Type":s.profile.format==="mp4"?"video/mp4":"multipart/x-mixed-replace; boundary=minitvframe","Cache-Control":"no-store, no-cache, must-revalidate","X-Accel-Buffering":"no","Connection":"keep-alive"});
  res.flushHeaders();
  if(s.pcm){
    const timed=timestamp(s.profile.fps);
    timed.on("error",()=>stop(s));
    proc.stdout.pipe(timed).pipe(res);
  }else proc.stdout.pipe(res);
}
const cleanup=setInterval(()=>{const now=Date.now();for(const [id,preview] of playlistPreviews){if(now-preview.createdAt>600000)playlistPreviews.delete(id);}for(const [id,s] of sessions){if(s.status==="ready"&&now-s.createdAt>60000){stop(s);}if(s.endedAt&&now-s.endedAt>60000)sessions.delete(id);}},15000);cleanup.unref();
let cpu=0;let prev=os.cpus().reduce((a,c)=>[a[0]+c.times.idle,a[1]+Object.values(c.times).reduce((x,y)=>x+y,0)],[0,0]);
setInterval(()=>{const next=os.cpus().reduce((a,c)=>[a[0]+c.times.idle,a[1]+Object.values(c.times).reduce((x,y)=>x+y,0)],[0,0]);cpu=Math.round(100*(1-(next[0]-prev[0])/Math.max(1,next[1]-prev[1])));prev=next;},1000).unref();
const server=http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,"http://localhost"),p=u.pathname,m=req.method;
    if(m==="GET"&&staticFiles[p]){const [f,t]=staticFiles[p];res.writeHead(200,{"Content-Type":t,"Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"});return res.end(await fs.readFile(path.join(root,"public",f)));}
    // Same-origin browser requests only. This prototype is for trusted LAN/localhost, not public deployment.
    if(!["GET","HEAD"].includes(m)&&req.headers.origin&&req.headers.origin!==("http://"+req.headers.host)&&req.headers.origin!==("https://"+req.headers.host))throw err(403,"Origin không được phép.");
    if(m==="POST"&&p==="/api/playlists/preview"){
      const b=await body(req,1024*1024);
      if(!["gist","paste","preset","github"].includes(b.mode))throw err(400,"Chọn nguồn playlist hợp lệ.");
      if(playlistPreviews.size>=20)throw err(429,"Có quá nhiều preview. Đợi preview hết hạn.");
      const isGist=b.mode==="gist",isRepo=b.mode==="github"||b.mode==="preset";
      const parsed=b.mode==="preset"
        ?JSON.parse(await fs.readFile(path.join(root,"presets","all-in-one-iptv.json"),"utf8"))
        :parsePlaylist(isGist?await fetchGistPlaylist():isRepo?await fetchGithubPlaylist():b.text,{gist:isGist,publicSource:isRepo});
      const id=randomUUID(),origin=isGist?GIST_PAGE:isRepo?GITHUB_PAGE:"m3u";
      const replaceImported=isRepo&&b.replaceImported===true;
      playlistPreviews.set(id,{entries:parsed.entries,origin,replaceImported,createdAt:Date.now()});
      return json(res,200,{id,total:parsed.total,skipped:parsed.skipped,entries:annotateEntries(parsed.entries,channels,{replaceImported}),origin});
    }
    if(m==="POST"&&p==="/api/playlists/import"){
      const b=await body(req);
      const preview=playlistPreviews.get(b.previewId);
      if(!preview||Date.now()-preview.createdAt>600000)throw err(404,"Preview đã hết hạn. Hãy tải lại.");
      if(b.authorized!==true)throw err(400,"Cần xác nhận quyền sử dụng nguồn đã chọn.");
      if(!Array.isArray(b.selected)||!b.selected.length||b.selected.length>1000||b.selected.some(id=>typeof id!=="string"||!preview.entries.some(e=>e.id===id)))throw err(400,"Danh sách kênh đã chọn không hợp lệ.");
      const result=await change(()=>{const r=mergeSelected(channels,preview.entries,b.selected,validateChannel,{origin:preview.origin,replaceImported:preview.replaceImported});channels=r.channels;return {added:r.added,filled:r.filled,updated:r.updated,skipped:r.skipped};});
      playlistPreviews.delete(b.previewId);
      return json(res,200,result);
    }
    if(m==="GET"&&p==="/api/channels")return json(res,200,channels);
    if(m==="GET"&&p==="/api/profiles")return json(res,200,profiles);
    if(m==="GET"&&p==="/api/system")return json(res,200,{cpu,ramUsed:os.totalmem()-os.freemem(),ramTotal:os.totalmem(),uptime:Math.floor(os.uptime()),activeStreams:active,maxStreams:MAX_STREAMS});
    if(m==="POST"&&p==="/api/channels"){const b=await body(req);const c=validateChannel(b);await change(()=>channels.push(c));return json(res,201,c);}
    let match=p.match(/^\/api\/channels\/([^/]+)(\/validate)?$/);
    if(match){
      const c=channelFor(match[1]);
      if(m==="POST"&&match[2]){const info=await probe(c);if(c.importedFrom)await change(()=>{channels=channels.map(x=>x.id===c.id&&x.source===c.source?{...x,lastValidatedAt:new Date().toISOString()}:x)});return json(res,200,info);}
      if(m==="PUT"&&!match[2]){const b=await body(req),updated=validateChannel(b,c);await change(()=>channels=channels.map(x=>x.id===c.id?updated:x));return json(res,200,updated);}
      if(m==="DELETE"&&!match[2]){if(c.locked)throw err(400,"Không thể xóa demo.");await change(()=>channels=channels.filter(x=>x.id!==c.id));return json(res,200,{ok:true});}
      if(m==="GET"&&!match[2])return json(res,200,c);
    }
    if(m==="POST"&&p==="/api/sessions"){const b=await body(req),c=channelFor(b.channelId),profile=profiles[b.profile];if(!profile)throw err(400,"Profile không hợp lệ.");if(active>=MAX_STREAMS)throw err(429,"Đã đạt giới hạn stream.");if(sessions.size>50)throw err(429,"Quá nhiều session.");const sourceInfo=await probe(c);const s={id:randomUUID(),channel:{...c},profile:{...profile,key:b.profile},pcm:b.audio==="s16le"&&profile.format==="mjpeg"&&sourceInfo.hasAudio,sourceInfo,status:"ready",createdAt:Date.now(),bytes:0};sessions.set(s.id,s);return json(res,201,publicSession(s));}
    match=p.match(/^\/api\/sessions\/([^/]+)$/);
    if(match){const s=sessions.get(match[1]);if(!s)throw err(404,"Session không tồn tại.");if(m==="DELETE"){stop(s);return json(res,200,{ok:true});}if(m==="GET")return json(res,200,publicSession(s));}
    match=p.match(/^\/stream\/([^/]+)\/(video\.mp4|video\.mjpeg|audio\.pcm)$/);
    if(m==="GET"&&match){const s=sessions.get(match[1]);if(!s)throw err(404,"Session không tồn tại.");return await stream(req,res,s,match[2]);}
    throw err(404,"Không tìm thấy endpoint.");
  }catch(e){if(res.headersSent){res.end();return;}if(!e.status)console.error(e);json(res,e.status||500,{error:e.status?e.message:"Lỗi server."});}
});
server.listen(PORT,HOST,()=>console.log("MiniTV: http://"+HOST+":"+PORT));
for(const sig of ["SIGINT","SIGTERM"])process.on(sig,()=>{for(const s of sessions.values())stop(s);server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),2500).unref()});
