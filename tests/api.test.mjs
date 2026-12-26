import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile, readFile, mkdir } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";
let base, proc, dir;
async function api(p,method="GET",data){const r=await fetch(base+p,{method,headers:data?{"Content-Type":"application/json"}:{},body:data?JSON.stringify(data):undefined});return {status:r.status,data:await r.json()};}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
before(async()=>{
  dir=await mkdtemp(path.join(tmpdir(),"minitv-test-"));
  const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on("error",reject);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p))})});
  base="http://127.0.0.1:"+port;
  proc=spawn(process.execPath,["server.mjs"],{env:{...process.env,DATA_DIR:dir,MEDIA_DIR:dir,HOST:"127.0.0.1",PORT:String(port)},stdio:["ignore","pipe","pipe"]});
  proc.stderr.on("data",x=>process.stderr.write(x));
  for(let i=0;i<60;i++){try{if((await api("/api/system")).status===200)return}catch{}await delay(100)}
  throw Error("Server did not start");
});
after(async()=>{proc?.kill();await delay(200);if(dir)await rm(dir,{recursive:true,force:true})});
test("frontend and seeded channels",async()=>{const r=await fetch(base);assert.equal(r.status,200);assert.match(await r.text(),/MiniTV/);const {data}=await api("/api/channels");assert(data.some(x=>x.id==="demo-motion"));assert(data.some(x=>x.name==="VTV1"&&!x.source));});
test("CRUD and validation",async()=>{let r=await api("/api/channels","POST",{name:"Local clip",kind:"file",source:"missing.mp4"});assert.equal(r.status,201);const id=r.data.id;assert.equal((await api("/api/channels/"+id+"/validate","POST",{})).status,400);assert.equal((await api("/api/channels/"+id,"PUT",{name:"Renamed",kind:"url",source:""})).data.name,"Renamed");assert.equal((await api("/api/channels","POST",{name:"X",kind:"file",source:"../bad.mp4"})).status,400);assert.equal((await api("/api/channels/"+id,"DELETE")).status,200);assert.equal((await api("/api/channels/"+id)).status,404);assert.equal((await api("/api/channels/demo-motion","DELETE")).status,400);});
async function capture(profile,limit){
  const {status,data:s}=await api("/api/sessions","POST",{channelId:"demo-motion",profile});assert.equal(status,201);
  const ac=new AbortController();const timer=setTimeout(()=>ac.abort(),12000);
  let buffer=Buffer.alloc(0);
  try{const r=await fetch(base+s.url,{signal:ac.signal});assert.equal(r.status,200);const reader=r.body.getReader();while(buffer.length<limit){const {value,done}=await reader.read();if(done)break;buffer=Buffer.concat([buffer,Buffer.from(value)])}await reader.cancel();}finally{clearTimeout(timer);ac.abort();await api("/api/sessions/"+s.id,"DELETE");}
  for(let i=0;i<30;i++){if((await api("/api/system")).data.activeStreams===0)break;await delay(100)}
  assert.equal((await api("/api/system")).data.activeStreams,0);
  return buffer;
}
test("real FFmpeg fragmented MP4 output, valid H.264 640x360", {timeout:20000},async()=>{
  const b=await capture("web",70000);assert(b.includes(Buffer.from("ftyp")));assert(b.includes(Buffer.from("moov")));assert(b.includes(Buffer.from("moof")));
  const file=path.join(dir,"capture.mp4");await writeFile(file,b);const r=spawnSync("ffprobe",["-v","error","-show_entries","stream=codec_name,width,height,profile,level","-of","json",file],{encoding:"utf8"});assert.equal(r.status,0,r.stderr);const v=JSON.parse(r.stdout).streams[0];assert.equal(v.codec_name,"h264");assert.equal(v.width,640);assert.equal(v.height,360);assert.equal(v.level,31);
  // Real decode of at least one captured frame.
  const decode=spawnSync("ffmpeg",["-v","error","-i",file,"-frames:v","1","-f","null","-"],{encoding:"utf8"});assert.equal(decode.status,0,decode.stderr);
});
test("real multipart MJPEG output, 320x240 JPEG and cleanup",{timeout:20000},async()=>{
  const b=await capture("esp32-standard",100000);assert(b.includes(Buffer.from("--minitvframe")));assert(b.includes(Buffer.from("Content-type: image/jpeg")));const start=b.indexOf(Buffer.from([0xff,0xd8])),end=b.indexOf(Buffer.from([0xff,0xd9]),start);assert(start>=0&&end>start);
  const file=path.join(dir,"frame.jpg");await writeFile(file,b.subarray(start,end+2));const r=spawnSync("ffprobe",["-v","error","-show_entries","stream=width,height,codec_name","-of","json",file],{encoding:"utf8"});assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout).streams[0],{codec_name:"mjpeg",width:320,height:240});
});
test("unconfigured channel cannot create stream",async()=>{assert.equal((await api("/api/sessions","POST",{channelId:"vn-0",profile:"web"})).status,400)});

test("authorized local HLS input -> FFmpeg -> MP4", {timeout:25000},async()=>{
  const hls=path.join(dir,"hls");await mkdir(hls);
  const generated=spawnSync("ffmpeg",["-hide_banner","-loglevel","error","-f","lavfi","-i","testsrc2=size=320x180:rate=25","-t","4","-c:v","libx264","-threads","2","-g","25","-sc_threshold","0","-an","-f","hls","-hls_time","1","-hls_list_size","0",path.join(hls,"index.m3u8")],{encoding:"utf8"});assert.equal(generated.status,0,generated.stderr);
  const input=http.createServer(async(req,res)=>{const name=req.url.slice(1);if(!/^index(?:[0-9]+\.ts|\.m3u8)$/.test(name)){res.writeHead(404);return res.end()}try{const data=await readFile(path.join(hls,name));res.writeHead(200,{"Content-Type":name.endsWith(".ts")?"video/mp2t":"application/vnd.apple.mpegurl"});res.end(data)}catch{res.writeHead(404);res.end()}});
  await new Promise(r=>input.listen(0,"127.0.0.1",r));
  try{
    const c=(await api("/api/channels","POST",{name:"Authorized HLS test",kind:"url",source:"http://127.0.0.1:"+input.address().port+"/index.m3u8"})).data;
    const check=await api("/api/channels/"+c.id+"/validate","POST",{});assert.equal(check.status,200);assert.equal(check.data.width,320);
    const s=await api("/api/sessions","POST",{channelId:c.id,profile:"web"});assert.equal(s.status,201);
    const resp=await fetch(base+s.data.url,{signal:AbortSignal.timeout(15000)});assert.equal(resp.status,200);
    const b=Buffer.from(await resp.arrayBuffer());assert(b.includes(Buffer.from("moof")));const output=path.join(dir,"hlsout.mp4");await writeFile(output,b);
    const probe=spawnSync("ffprobe",["-v","error","-show_entries","stream=codec_name,width,height","-of","json",output],{encoding:"utf8"});assert.equal(probe.status,0,probe.stderr);assert.equal(JSON.parse(probe.stdout).streams[0].width,640);
    await api("/api/sessions/"+s.data.id,"DELETE");
  }finally{input.closeAllConnections();await new Promise(r=>input.close(r))}
});
test("playlist API preview/import, authorization, fill and duplicate preservation",async()=>{
  const playlist="#EXTM3U\n#EXTINF:-1 group-title=\"VTV\",VTV1\nhttps://example.test/vtv1.m3u8\n#EXTINF:-1 group-title=\"Local\",Test channel\nhttps://example.test/local.m3u8\n#EXTINF:-1,Missing\n";
  const prev=await api("/api/playlists/preview","POST",{mode:"paste",text:playlist});assert.equal(prev.status,200);assert.equal(prev.data.total,3);assert.equal(prev.data.skipped.missingUrl,1);assert.deepEqual(prev.data.entries.map(x=>x.action),["fill","add"]);
  const ids=prev.data.entries.map(x=>x.id);
  assert.equal((await api("/api/playlists/import","POST",{previewId:prev.data.id,selected:ids,authorized:false})).status,400);
  assert.equal((await api("/api/playlists/import","POST",{previewId:prev.data.id,selected:["not-present"],authorized:true})).status,400);
  const imported=await api("/api/playlists/import","POST",{previewId:prev.data.id,selected:ids,authorized:true});assert.equal(imported.status,200);assert.deepEqual(imported.data,{added:1,filled:1,updated:0,skipped:0});
  const channel=(await api("/api/channels/vn-0")).data;assert.equal(channel.source,"https://example.test/vtv1.m3u8");assert.equal(channel.importedFrom,"m3u");
  const again=await api("/api/playlists/preview","POST",{mode:"paste",text:playlist});assert.deepEqual(again.data.entries.map(x=>x.action),["skip","skip"]);
  assert.equal((await api("/api/playlists/preview","POST",{mode:"paste",text:"#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nx.ts"})).status,400);
});

test("bundled public playlist loads offline and updates opted-in imported links",async()=>{
  const p=await api("/api/playlists/preview","POST",{mode:"preset",replaceImported:true});assert.equal(p.status,200);
  assert.equal(p.data.total,76);assert.equal(p.data.entries.length,76);assert.equal(p.data.skipped.drm,0);assert.equal(p.data.entries.filter(e=>e.drmSuspected).length,11);assert.equal(p.data.entries.filter(e=>e.group==="VTV").length,12);
  const vtv1=p.data.entries.find(e=>e.name==="VTV1");assert(vtv1);assert.equal(vtv1.action,"update");
  const r=await api("/api/playlists/import","POST",{previewId:p.data.id,selected:[vtv1.id],authorized:true});
  assert.equal(r.status,200);assert.equal(r.data.updated,1);const c=(await api("/api/channels/vn-0")).data;assert.equal(c.source,vtv1.source);assert.equal(c.importedFrom,"user-playlist-2026-12-27");
});

test("explicit replace-all imports the full 76-channel preset atomically, preserves local media/demo and writes backup",async()=>{
  const custom=await api("/api/channels","POST",{name:"Obsolete test URL",kind:"url",source:"https://example.test/obsolete.m3u8"});
  assert.equal(custom.status,201);
  const local=await api("/api/channels","POST",{name:"Local media test",kind:"file",source:"local.mp4"});
  assert.equal(local.status,201);
  const before=(await api("/api/channels")).data;
  const p=await api("/api/playlists/preview","POST",{mode:"preset",replaceAll:true});
  assert.equal(p.status,200);assert.equal(p.data.replaceAll,true);
  const ids=p.data.entries.map(e=>e.id);
  const payload={previewId:p.data.id,selected:ids,authorized:true,replaceAll:true};
  assert.equal((await api("/api/playlists/import","POST",{...payload,authorized:false})).status,400);
  assert.equal((await api("/api/playlists/import","POST",{...payload,replaceAll:false})).status,400);
  assert.equal((await api("/api/playlists/import","POST",{...payload,selected:ids.slice(1)})).status,400);
  assert.deepEqual((await api("/api/channels")).data,before);
  const r=await api("/api/playlists/import","POST",payload);
  assert.equal(r.status,200);assert.equal(r.data.total,76);assert(r.data.backup.startsWith("channels-backup-"));
  const backup=JSON.parse(await readFile(path.join(dir,r.data.backup),"utf8"));assert.deepEqual(backup,before);
  const after=(await api("/api/channels")).data,iptv=after.filter(c=>c.kind==="url");
  assert.equal(iptv.length,76);assert.equal(iptv.filter(c=>c.group==="VTV").length,12);
  assert.equal(iptv.filter(c=>c.drmSuspected).length,11);
  assert.equal(iptv.find(c=>c.name==="VTV1").id,"vn-0");
  assert(!after.some(c=>c.id===custom.data.id));assert(after.some(c=>c.id===local.data.id));
  assert(after.some(c=>c.id==="demo-sync"));assert(after.some(c=>c.id==="demo-motion"));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,"channels.json"),"utf8")),after);
  assert.deepEqual(iptv.map(c=>c.source),p.data.entries.map(e=>e.source));
  assert.equal((await api("/api/playlists/import","POST",payload)).status,404);
});

test("replace-all rejects stale preview and incomplete playlist before mutation",async()=>{
  const partial=await api("/api/playlists/preview","POST",{mode:"paste",replaceAll:true,text:"#EXTM3U\n#EXTINF:-1,Missing"});
  assert.equal(partial.status,400);
  const p=await api("/api/playlists/preview","POST",{mode:"preset",replaceAll:true});
  const c=await api("/api/channels","POST",{name:"Concurrent edit",kind:"url",source:"https://example.test/concurrent.m3u8"});
  assert.equal(c.status,201);
  const r=await api("/api/playlists/import","POST",{previewId:p.data.id,selected:p.data.entries.map(e=>e.id),authorized:true,replaceAll:true});
  assert.equal(r.status,409);
  assert.equal((await api("/api/channels/"+c.data.id)).status,200);
  await api("/api/channels/"+c.data.id,"DELETE");
});
