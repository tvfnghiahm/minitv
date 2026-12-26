// Independent per-tab playback ownership; works on trusted LAN HTTP as well
// as HTTPS (getRandomValues is available without a secure context).
export function makeClientId(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
}
function sleep(ms,signal){
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(new Error("Cancelled"));
    const timer=setTimeout(()=>{signal.removeEventListener("abort",cancel);resolve();},ms);
    function cancel(){clearTimeout(timer);reject(new Error("Cancelled"));}
    signal.addEventListener("abort",cancel,{once:true});
  });
}
export class PlaybackController {
  constructor({api,open,clear,notify=()=>{},clientId=makeClientId(),maxRetries=2,backoff=(n)=>350*2**n+Math.random()*250}){
    Object.assign(this,{api,open,clear,notify,clientId,maxRetries,backoff});
    this.sequence=0;this.generation=0;this.request=null;this.session=null;this.phase="idle";this.remoteFailure=null;
  }
  get active(){return Boolean(this.request);}
  emit(phase,extra={}){
    this.phase=phase;this.notify({phase,session:this.session,...extra});
  }
  reset(){
    ++this.generation;this.request?.abort();this.request=null;this.remoteFailure=null;this.session=null;this.clear();
  }
  async remove(id){
    if(!id)return;
    try{await this.api("/api/sessions/"+id,"DELETE",undefined,{signal:AbortSignal.timeout(5000)});}catch{}
  }
  async cancelOwner({keepalive=false}={}){
    const seq=++this.sequence;
    try{await this.api("/api/playback/"+this.clientId+"?sequence="+seq,"DELETE",undefined,{keepalive,signal:AbortSignal.timeout(5000)});}catch{}
  }
  async stop(options={}){this.reset();this.emit("idle");await this.cancelOwner(options);}
  async start(channelId,profile){
    const switching=this.active;
    this.reset();const generation=this.generation;
    const controller=new AbortController(),signal=controller.signal;
    this.request=controller;
    const current=()=>generation===this.generation&&!signal.aborted;
    this.emit(switching?"switching":"connecting");
    for(let attempt=0;attempt<=this.maxRetries&&current();attempt++){
      let session=null,media=null,relayAbort=null;
      try{
        session=await this.api("/api/sessions","POST",{channelId,profile,clientId:this.clientId,sequence:++this.sequence},{signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
        if(!current()){await this.remove(session.id);return;}
        this.session=session;this.emit("buffering");
        media=new AbortController();
        relayAbort=()=>media.abort();signal.addEventListener("abort",relayAbort,{once:true});
        if(signal.aborted)media.abort();
        const markPlaying=()=>{if(current()&&this.session===session&&this.phase!=="playing")this.emit("playing");};
        // Polling may find a terminal state while an <img> is still waiting.
        const remote=new Promise((resolve,reject)=>{
          this.remoteFailure=error=>{if(error)reject(error);else resolve();};
        });
        await Promise.race([this.open(session,media.signal,markPlaying),remote]);
        if(!current())return;
        this.reset();this.emit("idle",{message:"Nguồn đã kết thúc."});await this.remove(session.id);return;
      }catch(error){
        if(!current()){if(session)await this.remove(session.id);return;}
        this.remoteFailure=null;media?.abort();this.clear();this.session=null;
        await this.remove(session?.id);
        if(!current())return;
        const retryable=error.retryable??(!error.status||[429,503,504].includes(error.status));
        if(!retryable||attempt===this.maxRetries){
          this.reset();this.emit("error",{error:error.message});await this.cancelOwner();return;
        }
        this.emit("reconnecting",{attempt:attempt+1,error:error.message});
        try{await sleep(this.backoff(attempt),signal);}catch{return;}
      }finally{
        if(relayAbort)signal.removeEventListener("abort",relayAbort);media?.abort();
      }
    }
  }
  observe(s){
    if(!this.session||s.id!==this.session.id)return;
    if(s.bytes>0&&this.phase==="buffering"&&s.profile?.format==="mjpeg")this.emit("playing");
    if(["stopped","expired","ended","error"].includes(s.status)){
      // An upstream error can retry; deliberate stop/expiry or normal EOF does not.
      this.remoteFailure?.(s.status==="error"?Object.assign(new Error(s.error||"Nguồn phát bị lỗi."),{retryable:true}):null);
    }
  }
}
