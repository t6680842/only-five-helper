// One alarm for all public creator pages. Private account data stays in each Watch.
export const PERIOD=3000;
export const RENEW=10*60*1000;
export const schedulerId=env=>env.WATCH.idFromName('shared-poll-v1');

export function eligible(urls,excluded,now){
 return urls.filter(url=>!excluded.some(h=>h.until>now&&h.post===url.split('/').pop()));
}

export class Scheduler {
 constructor(store,env,scan){
  this.store=store;
  this.env=env;
  this.scan=scan;
  this.last=new Map();
 }
 jobs(){return this.store.kv.get('jobs')||{}}
 remove(user,id){
  const jobs=this.jobs();
  if(jobs[user]?.id===id){
   delete jobs[user];
   this.store.kv.put('jobs',jobs);
  }
 }
 // Only persist changes on failure or recovery, never on ordinary polls.
 setRetry(creator,retry){
  const jobs=this.jobs();
  let changed=false;
  for(const job of Object.values(jobs)){
   if(job.creator!==creator)continue;
   if(retry)job.retry=retry;
   else delete job.retry;
   changed=true;
  }
  if(changed)this.store.kv.put('jobs',jobs);
 }
 async handle(req){
  const {op,user,id,creator,excluded}=await req.json();
  const jobs=this.jobs();
  if(op==='leave')this.remove(user,id);
  if(op==='join'){
   // A finite lease also retires abandoned registrations after a failed stop.
   const peer=Object.values(jobs).find(j=>j.creator===creator&&j.expires>Date.now());
   jobs[user]={id,creator,excluded,expires:Date.now()+3*RENEW};
   if(peer?.retry)jobs[user].retry=peer.retry;
   if(!peer)this.last.delete(creator);
   this.store.kv.put('jobs',jobs);
   if(await this.store.getAlarm()===null&&!this.running){
    await this.store.setAlarm(Date.now()+500);
   }
  }
  const joined=op!=='leave'&&jobs[user]?.id===id;
  if(joined&&jobs[user].retry)return Response.json({joined,retry:jobs[user].retry});
  return Response.json({joined,...(joined?this.last.get(creator):{})});
 }
 async dispatch(user,job,stock){
  if(this.jobs()[user]?.id!==job.id)return;
  const dest=this.env.WATCH.get(this.env.WATCH.idFromString(user));
  const r=await dest.fetch('https://internal/hit',{method:'POST',
   body:JSON.stringify({id:job.id,creator:job.creator,stock})});
  if(r.ok)this.remove(user,job.id);
 }
 async tick(){
  this.running=true;
  const start=Date.now();
  try{
   const groups=new Map();
   for(const [user,job] of Object.entries(this.jobs())){
    if(start>=job.expires){this.remove(user,job.id);continue}
    if(!groups.has(job.creator))groups.set(job.creator,[]);
    groups.get(job.creator).push([user,job]);
   }
   for(const cid of this.last.keys())if(!groups.has(cid))this.last.delete(cid);
   await Promise.all([...groups].map(async ([cid,entries])=>{
    const prior=entries[0][1].retry;
    if(prior?.next>start)return;
    let stock;
    try{
     stock={urls:await this.scan(cid)};
     this.last.set(cid,{at:Date.now(),empty:stock.urls.length===0});
    }catch(e){
     const code=e?.message;
     if(/^(timeout|network|http-(408|500|502|503|504))$/.test(code)){
      const count=(prior?.count||0)+1;
      const delay=Math.min(60000,PERIOD*2**Math.min(count-1,5));
      const at=Date.now();
      this.setRetry(cid,{code,count,at,next:Math.max(at+delay,e.retryAt||0)});
      return;
     }
     stock={error:/^(?:rate-limit|structure|http-\d{3})$/.test(code)?code:'scan'};
    }
    if(prior)this.setRetry(cid,null);
    await Promise.allSettled(entries.map(async ([user,job])=>{
     if(stock.error||eligible(stock.urls,job.excluded,Date.now()).length)
      await this.dispatch(user,job,stock);
    }));
   }));
  }finally{
   this.running=false;
   if(Object.keys(this.jobs()).length)
    await this.store.setAlarm(Math.max(Date.now()+50,start+PERIOD));
  }
 }
}
