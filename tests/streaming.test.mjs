import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {ProcessPool,childProcess,ProbeManager,StreamManager} from "../streaming.mjs";

const delay=ms=>new Promise(r=>setTimeout(r,ms));
test("pool bounds pending requests and releases exactly once",async()=>{
  const p=new ProcessPool({limit:1,maxPending:1,waitMs:100});
  const release=await p.take();
  const ac=new AbortController(),waiting=p.take(ac.signal);
  assert.equal(p.active,1);assert.equal(p.queue.length,1);
  assert.throws(()=>p.take(),{status:429});
  ac.abort();await assert.rejects(waiting,{status:409});assert.equal(p.queue.length,0);
  const timeout=p.take();await assert.rejects(timeout,{status:429});
  const next=p.take();release();release();const release2=await next;assert.equal(p.active,1);
  release2();assert.equal(p.active,0);
});

test("SIGTERM-resistant child retains slot until SIGKILL / actual close", {timeout:5000},async()=>{
  const p=new ProcessPool({limit:1,maxPending:1});
  const ac=new AbortController();
  const child=await childProcess(p,ac.signal,process.execPath,["-e","process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)"],["ignore","pipe","pipe"],{killMs:150});
  await once(child.proc.stdout,"data");
  ac.abort();assert.equal(p.active,1);const result=await child.done;
  assert.equal(result.signal,"SIGKILL");assert.equal(p.active,0);
});

test("spawn failure releases process slot exactly once",async()=>{
  const p=new ProcessPool({limit:1,maxPending:1});
  const child=await childProcess(p,undefined,"/nonexistent/minitv-executable",[],["ignore","pipe","pipe"]);
  const result=await child.done;
  assert(result.error);assert.equal(p.active,0);
});

test("probe coalesces concurrent requests, caches and invalidates changed source",async()=>{
  const p=new ProcessPool({limit:1,maxPending:2});
  const pm=new ProbeManager({pool:p,input:async c=>[c.source],ttlMs:1000});
  let calls=0;
  pm.run=async()=>{calls++;await delay(30);return {hasVideo:true};};
  const c={kind:"url",source:"http://example.test/a"};
  try{
    const [a,b]=await Promise.all([pm.get(c),pm.get(c)]);assert.deepEqual(a,b);
    assert.equal(calls,1);await pm.get(c);assert.equal(calls,1);
    await pm.get({...c,source:"http://example.test/b"});assert.equal(calls,2);
    assert.deepEqual(pm.metrics,{hits:1,misses:2,coalesced:1});
  }finally{await pm.shutdown();}
});

test("only last consumer cancellation aborts a shared probe",async()=>{
  const p=new ProcessPool({limit:1,maxPending:2});
  const pm=new ProbeManager({pool:p,input:async c=>[c.source]});
  let signal;
  pm.run=(_,sig)=>{signal=sig;return new Promise((_,reject)=>sig.addEventListener("abort",()=>reject(Error("aborted")),{once:true}));};
  const a=new AbortController(),b=new AbortController(),c={kind:"url",source:"local"};
  const first=pm.get(c,a.signal),second=pm.get(c,b.signal);
  await delay(10);a.abort();await assert.rejects(first,{status:409});assert.equal(signal.aborted,false);
  b.abort();await assert.rejects(second,{status:409});assert.equal(signal.aborted,true);
  await pm.shutdown();assert.equal(pm.jobs.size,0);
});
