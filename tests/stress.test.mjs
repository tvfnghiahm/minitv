import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {spawn,spawnSync} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {performance} from "node:perf_hooks";

let proc,dir,base;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const json=async(p,m="GET",body)=>{const r=await fetch(base+p,{method:m,headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});return {status:r.status,data:await r.json()};};
const metrics=async()=>(await json("/api/system")).data;
const create=(channelId="demo-motion",profile="esp32-standard",extra={})=>json("/api/sessions","POST",{channelId,profile,...extra});
const stop=id=>json("/api/sessions/"+id,"DELETE");
async function until(fn,ms=5000){
  const end=Date.now()+ms;do{if(await fn())return;await delay(25);}while(Date.now()<end);assert.fail("Timed out waiting for cleanup");
}
async function noChildren(){
  await until(async()=>{const s=await metrics();return s.activeStreams===0&&s.activeProbes===0&&s.pendingStreams===0&&s.pendingProbes===0&&s.liveSessions===0;});
  if(process.platform==="linux"){
    const r=spawnSync("ps",["--ppid",String(proc.pid),"-o","comm="],{encoding:"utf8"});
    assert(!/ffmpeg|ffprobe/.test(r.stdout||""),r.stdout);
  }
}
async function open(s){const ac=new AbortController();const resp=await fetch(base+s.url,{signal:AbortSignal.any([ac.signal,AbortSignal.timeout(20000)])});assert.equal(resp.status,200);return {ac,resp,reader:resp.body.getReader()};}
async function firstFrame(stream){
  const chunks=[];let count=0;
  while(count<200000){
    const {done,value}=await stream.reader.read();assert(!done);chunks.push(Buffer.from(value));count+=value.length;
    if(Buffer.concat(chunks).includes(Buffer.from([255,217])))return;
  }
  assert.fail("No complete JPEG");
}
async function close(stream){stream.ac.abort();try{await stream.reader.cancel();}catch{}}
before(async()=>{
  dir=await mkdtemp(path.join(os.tmpdir(),"minitv-stress-"));
  const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
  base="http://127.0.0.1:"+port;
  proc=spawn(process.execPath,["server.mjs"],{env:{...process.env,DATA_DIR:dir,MEDIA_DIR:dir,PORT:String(port),HOST:"127.0.0.1",MAX_STREAMS:"2",MAX_PROBES:"1",MAX_PENDING:"4",READY_TTL_MS:"1000",PROBE_TIMEOUT_MS:"1200"},stdio:["ignore","ignore","pipe"]});
  proc.stderr.resume();
  await until(async()=>{try{return (await metrics()).maxStreams===2;}catch{return false;}});
});
after(async()=>{
  if(proc?.exitCode===null){proc.kill("SIGTERM");await once(proc,"close");}
  if(dir)await rm(dir,{recursive:true,force:true});
});
test("100 real channel switches: confirmed cleanup, no history-based 429", {timeout:180000},async()=>{
  const times=[];let previous=null;
  // Two synthetic channels; latest sequence supersedes the previous one.
  const clientId="stress-switch-client-0001";
  for(let i=1;i<=100;i++){
    const begin=performance.now(),r=await create(i%2?"demo-motion":"demo-bars","esp32-standard",{clientId,sequence:i});
    assert.equal(r.status,201,JSON.stringify(r.data));
    if(previous)await close(previous);
    previous=await open(r.data);await firstFrame(previous);
    times.push(performance.now()-begin);
  }
  await json("/api/playback/"+clientId+"?sequence=101","DELETE");
  await close(previous);await noChildren();
  times.sort((a,b)=>a-b);
  console.log("100 sequential real FFmpeg switches: p50="+Math.round(times[49])+"ms p95="+Math.round(times[94])+"ms peak="+(await metrics()).peakStreams);
});

test("20 racing selections: only highest generation survives, old requests rejected",async()=>{
  const clientId="stress-rapid-client-0001";
  const results=await Promise.all(Array.from({length:20},(_,i)=>create(i%2?"demo-motion":"demo-bars","esp32-standard",{clientId,sequence:i+1})));
  assert.equal(results[19].status,201);
  const latest=results[19].data;
  for(const r of results.slice(0,-1))if(r.status===201)assert.notEqual((await json("/api/sessions/"+r.data.id)).data.status,"ready");
  const s=await open(latest);await firstFrame(s);
  await json("/api/playback/"+clientId+"?sequence=21","DELETE");await close(s);await noChildren();
});

test("web and ESP32 stream concurrently; switching affects only owning client",async()=>{
  const a=await create("demo-motion","web",{clientId:"stress-web-client-0001",sequence:1});
  const b=await create("demo-bars");
  const web=await open(a.data),esp=await open(b.data);
  await firstFrame(esp);await until(async()=> (await metrics()).activeStreams===2);
  const replacement=await create("demo-bars","web",{clientId:"stress-web-client-0001",sequence:2});
  assert.equal(replacement.status,201);const newer=await open(replacement.data);
  assert.equal((await json("/api/sessions/"+b.data.id)).data.status,"streaming");
  await close(web);await close(newer);await close(esp);
  await stop(replacement.data.id);await stop(b.data.id);await noChildren();
});

test("legacy firmware disconnect and READY expiry free resources",async()=>{
  const r=await create();const s=await open(r.data);await firstFrame(s);await close(s);await noChildren();
  const idle=await create();assert.equal(idle.status,201);
  await until(async()=> (await json("/api/sessions/"+idle.data.id)).data.status==="expired",3500);
  await noChildren();
});

test("cancel a real hanging FFprobe, then handle timeout and release slot", {timeout:10000},async()=>{
  const upstream=http.createServer(()=>{});await new Promise(r=>upstream.listen(0,"127.0.0.1",r));
  try{
    const url="http://127.0.0.1:"+upstream.address().port+"/stall.m3u8";
    const c=(await json("/api/channels","POST",{name:"Synthetic stalled endpoint",kind:"url",source:url})).data;
    const ac=new AbortController();
    const request=fetch(base+"/api/sessions",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({channelId:c.id,profile:"web"}),signal:ac.signal});
    request.catch(()=>{});
    await until(async()=> (await metrics()).activeProbes===1);
    ac.abort();await assert.rejects(request);await noChildren();
    const r=await create(c.id,"web");assert.equal(r.status,504);
    await noChildren();
  }finally{upstream.closeAllConnections();await new Promise(r=>upstream.close(r));}
});

test("existing ESP32 PCM companion + X-PTS-Ms contract", {timeout:15000},async()=>{
  const r=await create("demo-sync","esp32-standard",{audio:"s16le"});assert.equal(r.status,201);assert.equal(r.data.audio.rate,16000);
  const video=await open(r.data);const ac=new AbortController();
  try{
    const audio=await fetch(base+r.data.audio.url,{signal:ac.signal});assert.equal(audio.status,200);
    const reader=audio.body.getReader();const {value}=await reader.read();assert(value.length>0);
    const {value:buf}=await video.reader.read();assert(Buffer.from(buf).includes(Buffer.from("X-PTS-Ms:")));
    await reader.cancel();
  }finally{ac.abort();await close(video);await stop(r.data.id);await noChildren();}
});

test("cancel queued third stream before FFmpeg starts; no slot leak",async()=>{
  const a=await create(),b=await create(),c=await create();
  const one=await open(a.data),two=await open(b.data);
  const ac=new AbortController();
  const third=fetch(base+c.data.url,{signal:ac.signal});third.catch(()=>{});
  await until(async()=> (await metrics()).pendingStreams===1);
  ac.abort();await assert.rejects(third);
  await until(async()=> (await metrics()).pendingStreams===0);
  assert.equal((await metrics()).activeStreams,2);
  await close(one);await close(two);await stop(a.data.id);await stop(b.data.id);await noChildren();
});

test("shutdown active FFmpeg releases every child", {timeout:10000},async()=>{
  const r=await create();const stream=await open(r.data);await firstFrame(stream);
  const pids=process.platform==="linux"?String(spawnSync("ps",["--ppid",String(proc.pid),"-o","pid="],{encoding:"utf8"}).stdout||"").trim().split(/\s+/).filter(Boolean).map(Number):[];
  const done=once(proc,"close");proc.kill("SIGTERM");await done;
  await close(stream);
  assert.equal(proc.exitCode,0);
  if(process.platform==="linux")for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
});
