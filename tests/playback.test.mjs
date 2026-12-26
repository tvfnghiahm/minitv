import {test} from "node:test";
import assert from "node:assert/strict";
import {PlaybackController} from "../public/playback.js";
const tick=()=>new Promise(r=>setImmediate(r));
const pending=signal=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(Error("aborted")),{once:true}));
test("20 rapid channel selections: stale response never opens playback",async()=>{
  const requests=[],opened=[],deleted=[];
  const p=new PlaybackController({clientId:"test-client-0123456789",maxRetries:0,notify(){},clear(){},
    api:(url,method,data,options)=>{
      if(method==="DELETE"){deleted.push(url);return Promise.resolve({ok:true});}
      return new Promise(resolve=>requests.push({data,resolve,signal:options.signal}));
    },
    open:(s,signal)=>{opened.push(s.channelId);return pending(signal);}
  });
  const tasks=Array.from({length:20},(_,i)=>p.start("channel-"+i,"web"));
  assert.equal(requests.length,20);assert(requests.slice(0,-1).every(r=>r.signal.aborted));
  for(let i=0;i<20;i++)requests[i].resolve({id:"session-"+i,channelId:"channel-"+i});
  await tick();assert.deepEqual(opened,["channel-19"]);assert.equal(p.session.id,"session-19");
  assert(deleted.includes("/api/sessions/session-0"));
  await p.stop();await Promise.all(tasks);assert.equal(p.phase,"idle");assert.equal(p.session,null);
});

test("recoverable 429 retries with a higher sequence; permanent failure does not",async()=>{
  const calls=[],states=[];
  const p=new PlaybackController({clientId:"test-client-0123456789",maxRetries:2,backoff:()=>1,clear(){},notify:s=>states.push(s.phase),
    api:async(_,method,data)=>{if(method==="DELETE")return;calls.push(data.sequence);throw Object.assign(Error("busy"),{status:calls.length===1?429:422});},
    open(){throw Error("should not open");}
  });
  await p.start("demo","web");
  assert.deepEqual(calls,[1,2]);assert(states.includes("reconnecting"));assert.equal(p.phase,"error");
});

test("stop cancels backoff and prevents any later retry",async()=>{
  let calls=0;let reconnect;
  const ready=new Promise(r=>reconnect=r);
  const p=new PlaybackController({clientId:"test-client-0123456789",maxRetries:2,backoff:()=>10000,clear(){},notify:s=>{if(s.phase==="reconnecting")reconnect();},
    api:async(_,method)=>{if(method==="DELETE")return;calls++;throw Object.assign(Error("busy"),{status:429});},open(){}});
  const task=p.start("demo","web");await ready;await p.stop();await task;
  assert.equal(calls,1);assert.equal(p.phase,"idle");
});
