import assert from 'node:assert/strict';
import {Scheduler,PERIOD,RENEW} from './scheduler.js';
let now=0;
Date.now=()=>now;
function harness(scan){
 let jobs={},alarm=null,writes=0;
 const hits=[];
 const store={
  kv:{get:()=>structuredClone(jobs),put:(_,v)=>{jobs=structuredClone(v);writes++}},
  getAlarm:async()=>alarm,setAlarm:async t=>{alarm=t;writes++}
 };
 const env={WATCH:{idFromString:id=>id,get:user=>({fetch:async (_,req)=>{
  hits.push([user,JSON.parse(req.body)]);return {ok:true};
 }})}};
 const q=new Scheduler(store,env,scan);
 const join=(i,creator,excluded=[])=>q.handle({json:async()=>({op:'join',user:'u'+i,id:'j'+i,creator,excluded})});
 return {q,hits,join,writes:()=>writes,alarm:()=>alarm};
}
for(const creators of [1,5]){
 now=0;
 let pages=0,refreshes=0,ticks=0;
 const h=harness(async()=>{pages++;return []});
 for(;now<86400000;now+=PERIOD){
  if(now%RENEW===0){
   for(let i=0;i<5;i++){await h.join(i,String(i%creators+1));refreshes++}
  }
  await h.q.tick();ticks++;
  assert.equal(h.alarm(),now+3000);
 }
 assert.equal(ticks,28800);
 assert.equal(pages,ticks*creators);
 assert.equal(h.hits.length,0);
 const requests=ticks+2*refreshes+5*2*86400/30;
 const writes=h.writes()+refreshes;
 assert(requests<100000&&writes<100000);
 console.log({creators,ticks,pages,requests,writes});
}
now=0;
const h=harness(async id=>{if(id==='2')throw Error('rate-limit');return ['https://only-five.jp/posts/10']});
await h.join(1,'1',[{post:'10',until:3000}]);
await h.join(2,'1');
await h.join(3,'2');
await h.q.tick();
assert.deepEqual(h.hits.map(([u])=>u).sort(),['u2','u3']);
assert.equal(h.hits.find(([u])=>u==='u3')[1].stock.error,'rate-limit');
now=3000;
await h.q.tick();
assert.equal(h.hits.at(-1)[0],'u1');
assert.deepEqual(h.q.jobs(),{});
