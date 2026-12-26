import {spawn as spawnProcess} from "node:child_process";
import {randomUUID} from "node:crypto";

export const httpError=(status,message)=>Object.assign(new Error(message),{status});
const cancelled=()=>httpError(409,"Phiên phát đã bị huỷ.");
const abortCheck=signal=>{if(signal?.aborted)throw cancelled();};
const terminal=new Set(["stopped","error","ended","expired"]);
export function envInt(name,fallback,min,max){
  const raw=process.env[name];if(raw===undefined)return fallback;
  const n=Number(raw);if(!Number.isSafeInteger(n)||n<min||n>max)throw Error("Invalid "+name);
  return n;
}

// Slots include starting and terminating children, never merely HTTP sessions.
export class ProcessPool {
  constructor({limit,maxPending=8,waitMs=5000}){
    this.limit=limit;this.maxPending=maxPending;this.waitMs=waitMs;
    this.active=0;this.queue=[];this.closed=false;this.peak=0;
  }
  take(signal){
    abortCheck(signal);
    if(this.closed)throw httpError(503,"Server đang dừng.");
    if(this.active<this.limit&&!this.queue.length)return Promise.resolve(this.lease());
    if(this.queue.length>=this.maxPending)throw httpError(429,"Hàng đợi đã đầy.");
    return new Promise((resolve,reject)=>{
      const entry={grant:()=>{clean();resolve(this.lease());},fail:error=>{clean();reject(error);}};
      const onAbort=()=>entry.fail(cancelled());
      const timer=setTimeout(()=>entry.fail(httpError(429,"Stream đang bận. Thử lại sau.")),this.waitMs);
      const clean=()=>{clearTimeout(timer);signal?.removeEventListener("abort",onAbort);const i=this.queue.indexOf(entry);if(i>=0)this.queue.splice(i,1);};
      this.queue.push(entry);signal?.addEventListener("abort",onAbort,{once:true});
      if(signal?.aborted)onAbort();
    });
  }
  lease(){
    this.active++;this.peak=Math.max(this.peak,this.active);let released=false;
    return ()=>{if(released)return;released=true;this.active--;if(!this.closed&&this.queue.length)this.queue[0].grant();};
  }
  shutdown(){this.closed=true;for(const item of [...this.queue])item.fail(httpError(503,"Server đang dừng."));}
}

// Never use child.killed as an exit indicator: it merely means a signal was sent.
export async function childProcess(pool,signal,command,args,stdio,{spawn=spawnProcess,killMs=1000}={}){
  const release=await pool.take(signal);
  let proc;try{abortCheck(signal);proc=spawn(command,args,{stdio});}catch(e){release();throw e;}
  let error=null,killTimer=null,closed=false;
  const terminate=()=>{
    if(closed||proc.exitCode!==null||proc.signalCode!==null||killTimer!==null)return;
    proc.kill("SIGTERM");
    killTimer=setTimeout(()=>{if(!closed&&proc.exitCode===null&&proc.signalCode===null)proc.kill("SIGKILL");},killMs);
  };
  const done=new Promise(resolve=>{
    proc.on("error",e=>{error=e;});
    proc.once("close",(code,signalCode)=>{
      closed=true;clearTimeout(killTimer);signal?.removeEventListener("abort",terminate);
      release();resolve({code,signal:signalCode,error});
    });
  });
  signal?.addEventListener("abort",terminate,{once:true});
  if(signal?.aborted)terminate();
  return {proc,done,terminate};
}

// Cache + coalesce successful probes, but cancel a shared probe when its last
// consumer leaves. The pool retains its slot until the actual child closes.
export class ProbeManager {
  constructor({pool,input,ttlMs=120000,maxEntries=128,timeoutMs=14000,spawn}){
    Object.assign(this,{pool,input,ttlMs,maxEntries,timeoutMs,spawn});
    this.cache=new Map();this.inflight=new Map();this.jobs=new Set();this.closed=false;
    this.metrics={hits:0,misses:0,coalesced:0};
  }
  async get(channel,signal){
    abortCheck(signal);
    if(this.closed)throw httpError(503,"Server đang dừng.");
    if(channel.kind==="demo")return {hasVideo:true,hasAudio:channel.source==="sync",width:channel.source==="sync"?320:640,height:channel.source==="sync"?240:360,codec:"synthetic"};
    const args=await this.input(channel,false);abortCheck(signal);
    if(this.closed)throw httpError(503,"Server đang dừng.");
    const key=JSON.stringify([channel.kind,channel.source,args]);
    const cached=this.cache.get(key);
    if(cached&&cached.until>Date.now()){this.metrics.hits++;return cached.info;}
    this.cache.delete(key);
    let entry=this.inflight.get(key);
    if(entry?.controller.signal.aborted)entry=null;
    if(!entry){
      if(this.jobs.size>=this.pool.limit+this.pool.maxPending)throw httpError(429,"Quá nhiều yêu cầu kiểm tra nguồn.");
      this.metrics.misses++;
      entry={controller:new AbortController(),users:0};
      const current=entry;
      this.inflight.set(key,current);this.jobs.add(current);
      current.task=this.run(args,current.controller.signal).then(info=>{
        if(!current.controller.signal.aborted){
          this.cache.set(key,{info,until:Date.now()+this.ttlMs});
          while(this.cache.size>this.maxEntries)this.cache.delete(this.cache.keys().next().value);
        }
        return info;
      }).finally(()=>{if(this.inflight.get(key)===current)this.inflight.delete(key);this.jobs.delete(current);});
      // A cancelled last waiter may leave a rejection with no consumer.
      current.task.catch(()=>{});
    }else this.metrics.coalesced++;
    entry.users++;
    let onAbort;
    try{return await Promise.race([entry.task,new Promise((_,reject)=>{
      onAbort=()=>reject(cancelled());signal?.addEventListener("abort",onAbort,{once:true});
      if(signal?.aborted)onAbort();
    })]);}
    finally{signal?.removeEventListener("abort",onAbort);if(--entry.users===0&&this.inflight.get(key)===entry)entry.controller.abort();}
  }
  async run(args,signal){
    const child=await childProcess(this.pool,signal,"ffprobe",["-v","error",...args,"-show_entries","stream=codec_type,codec_name,width,height","-of","json"],["ignore","pipe","pipe"],{spawn:this.spawn});
    let out="",overflow=false,timedOut=false;
    child.proc.stdout.on("data",b=>{if(out.length+b.length>100000){overflow=true;child.terminate();}else out+=b;});
    child.proc.stderr.resume();
    const timer=setTimeout(()=>{timedOut=true;child.terminate();},this.timeoutMs);
    const result=await child.done;clearTimeout(timer);
    abortCheck(signal);
    if(timedOut)throw httpError(504,"Nguồn không phản hồi.");
    if(result.error)throw httpError(503,"Không chạy được FFprobe.");
    if(overflow||result.code!==0)throw httpError(422,"Không đọc được nguồn video. Kiểm tra URL, quyền truy cập hoặc định dạng.");
    let parsed;try{parsed=JSON.parse(out);}catch{throw httpError(422,"Không phân tích được nguồn.");}
    const video=parsed.streams?.find(s=>s.codec_type==="video");
    if(!video)throw httpError(422,"Nguồn không có video.");
    return {hasVideo:true,hasAudio:parsed.streams.some(s=>s.codec_type==="audio"),width:video.width,height:video.height,codec:video.codec_name};
  }
  async shutdown(){this.closed=true;this.pool.shutdown();for(const e of this.jobs)e.controller.abort();await Promise.allSettled([...this.jobs].map(e=>e.task));}
}

export class StreamManager {
  constructor({pool,probes,input,args,connect,finishAudio,readyTtl=60000,historyTtl=60000,maxSessions=32,maxHistory=128,maxOwners=256,stallMs=18000,spawn,log=()=>{}}){
    Object.assign(this,{pool,probes,input,args,connect,finishAudio,readyTtl,historyTtl,maxSessions,maxHistory,maxOwners,stallMs,spawn,log});
    this.sessions=new Map();this.history=new Map();this.owners=new Map();this.closed=false;
    this.metrics={created:0,started:0,failed:0,stopped:0,lastStartupMs:null,lastExitCode:null,lastExitSignal:null};
    this.timer=setInterval(()=>this.sweep(),1000);this.timer.unref();
  }
  get(id){return this.sessions.get(id)||this.history.get(id);}
  owner(id,seq){
    if(typeof id!=="string"||!/^[a-zA-Z0-9_-]{16,80}$/.test(id)||!Number.isSafeInteger(seq)||seq<1)throw httpError(400,"Playback client không hợp lệ.");
    this.sweep();
    const old=this.owners.get(id);
    if(old&&seq<=old.seq)throw cancelled();
    if(!old&&this.owners.size>=this.maxOwners)throw httpError(429,"Quá nhiều playback client.");
    const next={seq,session:null,at:Date.now()};
    this.owners.set(id,next);
    return {old,next};
  }
  async create(channel,profile,{audio,clientId,sequence}={},signal){
    abortCheck(signal);
    if(this.closed)throw httpError(503,"Server đang dừng.");
    let owner,old;
    if(clientId!==undefined){({next:owner,old}=this.owner(clientId,sequence));}
    // Supersede before checking capacity, but count a starting/stopping
    // session until its work has actually completed.
    if(old?.session)await this.stop(old.session);
    abortCheck(signal);
    if(this.closed)throw httpError(503,"Server đang dừng.");
    if(owner&&this.owners.get(clientId)!==owner)throw cancelled();
    if(this.sessions.size>=this.maxSessions)throw httpError(429,"Quá nhiều phiên phát đang hoạt động.");
    const s={id:randomUUID(),channel:{...channel},profile:{...profile},clientId,sequence,
      status:"probing",createdAt:Date.now(),bytes:0,controller:new AbortController(),work:null};
    this.sessions.set(s.id,s);if(owner)owner.session=s;
    this.metrics.created++;this.log("created",s);
    const onAbort=()=>this.stop(s);signal?.addEventListener("abort",onAbort,{once:true});
    s.work=(async()=>{
      try{
        s.sourceInfo=await this.probes.get(s.channel,s.controller.signal);
        abortCheck(s.controller.signal);
        s.pcm=audio==="s16le"&&profile.format==="mjpeg"&&s.sourceInfo.hasAudio;
        s.status="ready";s.readyAt=Date.now();
        return s;
      }catch(e){if(!s.controller.signal.aborted)s.error=e.status?e.message:"Không kiểm tra được nguồn.";this.finalize(s,s.controller.signal.aborted?(s.stopState||"stopped"):"error");throw e;}
    })();
    try{return await s.work;}
    finally{signal?.removeEventListener("abort",onAbort);s.work=null;}
  }
  finalize(s,state){
    if(terminal.has(s.status))return;
    s.status=state;s.endedAt=Date.now();
    this.sessions.delete(s.id);this.history.set(s.id,s);
    while(this.history.size>this.maxHistory)this.history.delete(this.history.keys().next().value);
    const owner=this.owners.get(s.clientId);
    if(owner?.session===s){owner.session=null;owner.at=Date.now();}
    if(state==="error")this.metrics.failed++;else this.metrics.stopped++;
    this.log(state,s);
  }
  async stop(s,state="stopped"){
    if(!s||terminal.has(s.status))return;
    if(s.status!=="stopping"){
      s.status="stopping";s.stopState=state;s.controller.abort();
      this.finishAudio(s);
      if(s.proc){s.proc.stdout.unpipe();s.proc.stdout.resume();s.proc.stdio[3]?.unpipe();s.proc.stdio[3]?.resume();}
      s.transform?.destroy();
      if(s.res&&!s.res.writableEnded)s.res.destroy();
    }
    if(s.work)await s.work.catch(()=>{});
    this.finalize(s,s.stopState||state);
  }
  async stopOwner(id,seq){
    const existing=this.owners.get(id);
    if(existing&&seq<=existing.seq)return;
    const {old}=this.owner(id,seq);
    if(old?.session)await this.stop(old.session);
  }
  async stream(req,res,s){
    if(s.status!=="ready")throw httpError(409,"Session không còn sẵn sàng. Hãy phát lại.");
    s.status="starting";s.res=res;
    const disconnected=()=>{if(!res.writableFinished)this.stop(s);};
    res.once("close",disconnected);
    s.work=(async()=>{
      let child,timer,connected=false;
      const sig=s.controller.signal;
      try{
        const args=await this.input(s.channel);
        abortCheck(sig);
        if(s.pcm&&s.channel.kind==="url")args.unshift("-re");
        child=await childProcess(this.pool,sig,"ffmpeg",this.args(s,args),["ignore","pipe","pipe",s.pcm?"pipe":"ignore"],{spawn:this.spawn});
        s.proc=child.proc;
        // Drain stderr without exposing upstream URLs or credentials.
        child.proc.stderr.resume();
        const fail=()=>{s.error="Nguồn không nhận được dữ liệu hoặc bị gián đoạn.";this.stop(s,"error");};
        const reset=()=>{clearTimeout(timer);timer=setTimeout(fail,this.stallMs);};
        reset();
        child.proc.stdout.on("data",b=>{
          if(!s.firstByteAt){s.firstByteAt=Date.now();this.metrics.lastStartupMs=s.firstByteAt-s.createdAt;}
          s.bytes+=b.length;reset();
        });
        abortCheck(sig);
        s.status="streaming";s.startedAt=Date.now();this.metrics.started++;this.log("started",s);
        this.connect(s,res,child.proc,()=>{s.error="Lỗi truyền dữ liệu.";this.stop(s,"error");});
        connected=true;
        const result=await child.done;
        this.metrics.lastExitCode=result.code;this.metrics.lastExitSignal=result.signal;
        if(!sig.aborted&&result.code!==0)s.error=result.error?"Không chạy được FFmpeg.":"FFmpeg không thể phát nguồn video.";
        this.finalize(s,sig.aborted?(s.stopState||"stopped"):result.code===0?"ended":"error");
      }catch(e){
        if(child){child.terminate();child.proc.stdout.resume();child.proc.stdio[3]?.resume();await child.done;}
        this.finalize(s,sig.aborted?(s.stopState||"stopped"):"error");
        if(!sig.aborted){s.error=e.status?e.message:"Không chạy được FFmpeg.";throw e.status?e:httpError(503,s.error);}
      }finally{
        clearTimeout(timer);clearTimeout(s.audioTimer);
        this.finishAudio(s);
        res.removeListener("close",disconnected);
        if(connected&&!res.writableEnded&&!res.destroyed)res.end();
        s.proc=null;s.res=null;s.audio=null;s.transform=null;
      }
    })();
    try{return await s.work;}finally{s.work=null;}
  }
  sweep(){
    const now=Date.now();
    for(const s of this.sessions.values())if(s.status==="ready"&&now-s.readyAt>this.readyTtl)this.stop(s,"expired");
    for(const [id,s] of this.history)if(now-s.endedAt>this.historyTtl)this.history.delete(id);
    for(const [id,o] of this.owners)if(!o.session&&now-o.at>300000)this.owners.delete(id);
  }
  stats(){
    const states={};for(const s of this.sessions.values())states[s.status]=(states[s.status]||0)+1;
    return {activeStreams:this.pool.active,maxStreams:this.pool.limit,pendingStreams:this.pool.queue.length,
      activeProbes:this.probes.pool.active,maxProbes:this.probes.pool.limit,pendingProbes:this.probes.pool.queue.length,
      liveSessions:this.sessions.size,historySessions:this.history.size,sessionStates:states,
      peakStreams:this.pool.peak,peakProbes:this.probes.pool.peak,probeCache:{...this.probes.metrics},...this.metrics};
  }
  async shutdown(){
    this.closed=true;clearInterval(this.timer);this.pool.shutdown();
    await Promise.allSettled([this.probes.shutdown(),...[...this.sessions.values()].map(s=>this.stop(s))]);
  }
}
