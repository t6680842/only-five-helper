import {readLimited,parseLimited} from './limited.js';
import {Scheduler,schedulerId,RENEW} from './scheduler.js';
import {createHmac,createHash,timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {seal,unlock,sealLink,openLink} from './credentials.js';
import {checkout,verifyLogin} from './checkout.js';
import {configured,notify} from './gas.js';
const RESUME_DELAY=40*60*1000;
function excludeUntil(h){return h.retryAt??h.until}
function watching(creator,holds,repeat){
 return {holds,id:crypto.randomUUID(),creator,repeat,auto:true,active:true,url:'',message:'監視中'};
}
const site='https://only-five.jp';
// A replacement guest key must never inherit the previous user's data.
const guestSlots=[1,2,3,4,5];
function users(env){
 const slots=[0,...guestSlots].map(i=>({
  i,key:i?env['FRIEND_KEY_'+i]:env.CONTROL_KEY
 }));
 return slots.filter(({key})=>typeof key==='string'&&key.length>=32&&
  slots.filter(x=>x.key===key).length===1).map(({key,i})=>({
   key,i,id:env.WATCH.idFromName(i?'guest:'+i+':'+createHash('sha256').update(key).digest('hex'):'owner')
  }));
}
function authorized(req,env){
 const input=Buffer.from(req.headers.get('Authorization')||'');
 return users(env).find(({key})=>{
  const expected=Buffer.from('Bearer '+key);
  return expected.length===input.length&&timingSafeEqual(expected,input);
 });
}
const managedId=(env,i)=>env.WATCH.idFromName('managed-guest:'+i);
const digest=key=>createHash('sha256').update(key).digest('hex');
const denied=()=>new Response(null,{status:403});
const conflict=()=>new Response(null,{status:409});
export default {
 async fetch(req,env){
  const url=new URL(req.url), origin=req.headers.get('Origin');
  if(origin && origin!==url.origin && origin!==(env.PAGES_ORIGIN||'https://t6680842.github.io'))return new Response(null,{status:403});
  const headers={'Access-Control-Allow-Origin':origin||url.origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST','Access-Control-Max-Age':'7200','Cache-Control':'no-store','Vary':'Origin'};
  if(req.method==='OPTIONS')return new Response(null,{headers});
  const user=authorized(req,env);
  const admin=url.pathname==='/members'&&user?.i===0;
  const guest=/^Bearer OFH([1-5])-[a-f0-9]{64}$/.exec(req.headers.get('Authorization')||'');
  const slot=Number(admin?url.searchParams.get('slot'):guest?.[1]);
  const managed=guestSlots.includes(slot);
  const id=admin?(managed&&managedId(env,slot)):user?.id||(managed&&managedId(env,slot));
  if(!id||req.method!=='POST'||(!admin&&!['/start','/start-limited','/stop','/credentials','/forget','/status','/profile','/account','/search','/post','/favorite','/test-mail','/limited'].includes(url.pathname)))
   return new Response(null,{headers,status:403});
  const r=await env.WATCH.get(id).fetch(req);
  return new Response(r.body,{status:r.status,headers:{...headers,'Content-Type':'application/json'}});
 }
};
async function searchCreators(req){
 if(Number(req.headers.get('Content-Length'))>500)return new Response(null,{status:400});
 const q=(await req.text()).trim();
 if(!q||q.length>60||/[\x00-\x1f]/.test(q))return new Response(null,{status:400});
 try{
  const page=await fetch(site+'/search?'+new URLSearchParams({q}),{redirect:'manual',signal:AbortSignal.timeout(10000)});
  if(!page.ok)return new Response(null,{status:page.status===429?429:502});
  const creators=new Map();
  let item=null,recognized=false;
  await new HTMLRewriter()
   .on('.search-form,.search-results',{element(){recognized=true}})
   .on('.search-results a.creator-info[href]',{element(el){
    const id=/^\/creators\/([1-9]\d{0,9})\/?$/.exec(el.getAttribute('href'))?.[1];
    item=id?{id,name:'',photo:''}:null;
    el.onEndTag(()=>{
     if(item&&item.name.trim())creators.set(id,{...item,name:item.name.trim()});
     item=null;
    });
   }})
   .on('.creator-info .creator-name',{text(t){if(item)item.name+=t.text}})
   .on('.creator-info .profile-image',{element(el){
    const src=/url\(\s*["']?([^"')\s]+)/.exec(el.getAttribute('style')||'')?.[1];
    if(!item||!src)return;
    const path='/uploads/creator/profile/'+item.id+'/';
    if(src.startsWith(site+path)||src.startsWith(path))item.photo=new URL(src,site).href;
   }}).transform(page).text();
  if(!recognized)throw Error();
  return Response.json([...creators.values()]);
 }catch{return new Response(null,{status:502})}
}
async function postDetails(id){
 try{
  const page=await fetch(site+'/posts/'+id,{redirect:'manual',signal:AbortSignal.timeout(8000)});
  if(!page.ok)return new Response(null,{status:502});
  let title='',og='',photo='',first=true,price='',priceDone=false;
  function image(src){
   if(!src)return;
   const url=new URL(src,site);
   if(url.origin===site&&url.pathname.startsWith('/uploads/post/image/'+id+'/'))photo=url.href;
  }
  await new HTMLRewriter()
   .on('meta[property="og:title"]',{element(el){og=(el.getAttribute('content')||'').replace(/\s*\|\s*only[ -]?five\s*$/i,'')}})
   .on('meta[property="og:image"]',{element(el){image(el.getAttribute('content'))}})
   .on('img.post-image',{element(el){if(!photo)image(el.getAttribute('src'))}})
   .on('.post-container .post-price',{element(el){el.onEndTag(()=>{priceDone=true})},text(t){if(!priceDone)price+=t.text}})
   .on('.post-title',{element(el){el.onEndTag(()=>{first=false})},text(t){if(first)title+=t.text}})
   .transform(page).text();
  price=price.normalize('NFKC').trim();
  return Response.json({price:/^(?:¥[0-9,]+|[0-9,]+円)$/.test(price)?price:undefined,title:(title.trim()||og.trim()).slice(0,300),photo});
 }catch{return new Response(null,{status:502})}
}
async function profile(cid){
 if(!/^[1-9]\d{0,9}$/.test(cid||''))return new Response(null,{status:400});
 const r=await fetch(site+'/creators/'+cid,{redirect:'manual',signal:AbortSignal.timeout(8000)});
 if(!r.ok)return new Response(null,{status:r.status===404?404:502});
 let name='',photo='';
 await new HTMLRewriter()
  .on('.profile-main .creator-name',{text(t){name+=t.text}})
  .on('meta[property="og:image"]',{element(el){
   const src=el.getAttribute('content')||'';
   if(src.startsWith(site+'/uploads/creator/profile/'+cid+'/'))photo=src;
  }}).transform(r).text();
 if(!name.trim())return new Response(null,{status:404});
 return Response.json({name:name.trim(),photo});
}
async function inspectLink(link){
 const signal=AbortSignal.timeout(15000);
 try{
  const page=await fetch(link.url,{redirect:'manual',cache:'no-store',signal});
  return (await readLimited(page,link)).info;
 }catch(e){
  if(signal.aborted)throw Error('timeout');
  if(e instanceof TypeError)throw Error('network');
  throw e;
 }
}
async function scan(cid){
 const signal=AbortSignal.timeout(15000);
 let response;
 try{response=await fetch(site+'/creators/'+cid,{redirect:'manual',signal})}
 catch{throw Error(signal.aborted?'timeout':'network')}
 if(!response.ok){
  const error=Error(response.status===429?'rate-limit':'http-'+response.status);
  const after=response.headers.get('Retry-After');
  if(after)error.retryAt=/^\d+$/.test(after)?Date.now()+Number(after)*1000:Date.parse(after);
  await response.body?.cancel().catch(()=>{});
  throw error;
 }
 let empty=false,anchor='',text='',seen=0,found=new Set(),bad=false;
 const reader=new HTMLRewriter()
 .on('.latest-posts .empty-post-grid',{element(){empty=true}})
 .on('a[href]',{element(e){
  anchor=e.getAttribute('href');e.onEndTag(()=>{anchor=''});
 }}).on('.remains-count',{element(e){
  text='';const href=anchor;
  e.onEndTag(()=>{
   seen++;
   if(!/残り\s*[1-9]/.test(text.normalize('NFKC')))return;
   if(!URL.canParse(href,site)){bad=true;return}
   const u=new URL(href,site);
   if(u.origin!==site||!/^\/posts\/[0-9]+\/?$/.test(u.pathname))bad=true;
   else found.add(site+u.pathname.replace(/\/$/,''));
  });
 },text(chunk){text+=chunk.text}});
 try{await reader.transform(response).text()}
 catch(e){
  if(signal.aborted)throw Error('timeout');
  if(e instanceof TypeError)throw Error('network');
  throw e;
 }
 if(bad||(!seen&&!empty))throw Error('structure');
 return [...found];
}
function retryMessage({code,count,at,next}){
 const reason=code==='timeout'?'15秒でタイムアウト':code==='network'?'通信エラー':code.replace('http-','HTTP ');
 const time=t=>new Date(t).toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo'});
 return '監視中 ・ '+time(at)+' '+reason+'（連続'+count+'回） ・ '+time(next)+' 以降に再確認（日本時間）';
}
export class Watch{
 constructor(ctx,env){this.id=ctx.id.toString();this.store=ctx.storage;this.kv=ctx.storage.kv;this.env=env}
 managedSlot(){
  return guestSlots.find(i=>managedId(this.env,i).toString()===this.id);
 }
 user(req){
  const fixed=users(this.env).find(u=>u.id.toString()===this.id);
  if(fixed)return fixed;
  const member=this.kv.get('member');
  if(!member?.enabled||!this.env.CONTROL_KEY)return;
  const i=member.slot;
  if(this.env['FRIEND_KEY_'+i]||managedId(this.env,i).toString()!==this.id)return;
  if(req){
   const auth=req.headers.get('Authorization')||'';
   if(!auth.startsWith('Bearer ')||!timingSafeEqual(Buffer.from(digest(auth.slice(7))),Buffer.from(member.hash)))return;
  }
  return {i,key:createHmac('sha256',this.env.CONTROL_KEY).update('member:'+member.hash).digest('hex')};
 }
 recordUse(){
  const now=Date.now();
  this.lastUse=now;
  if(now-(this.kv.get('lastUse')||0)>=300000)this.kv.put('lastUse',now);
 }
 async activity(){
  const job=this.kv.get('job');
  const lastUse=this.lastUse||this.kv.get('lastUse')||null;
  const saved=this.kv.get('credentials');
  const identity={registered:!!saved,displayName:saved?.displayName||null};
  const used=!!(lastUse||job||saved);
  if(!job?.active||!job.auto)return {...identity,lastUse,used,phase:'stopped'};
  const result={...identity,lastUse,used,creator:job.creator,phase:'processing'};
  if(job.resumeAt)return {...result,phase:"cooldown",resumeAt:job.resumeAt};
  if(job.sent||job.pending||job.message.includes('ログイン中'))return result;
  try{
   const {at,joined,empty,retry}=await this.schedule('status',job);
   if(retry)return {...result,phase:'retrying',retryMessage:retryMessage(retry)};
   result.empty=empty;
   result.at=at;
   result.phase=!joined||!at?'waiting':Date.now()-at>30000?'delayed':'watching';
  }catch{result.phase='unknown'}
  return result;
 }
 async members(req,p){
  if(authorized(req,this.env)?.i!==0)return denied();
  const slot=this.managedSlot();
  if(!slot)return denied();
  const op=p.get('op')||'list';
  let member=this.kv.get('member'),issued;
  const legacy=!!this.env['FRIEND_KEY_'+slot];
  if(op==='note'){
   if((!member&&!legacy)||(member&&member.version!==p.get('version')))return conflict();
   if(Number(req.headers.get('Content-Length'))>2048)return new Response(null,{status:400});
   const data=await req.json().catch(()=>null);
   if(typeof data?.alias!=='string'||typeof data.note!=='string'||data.alias.length>32||data.note.length>240)
    return new Response(null,{status:400});
   if(member?.version!==this.kv.get('member')?.version)return conflict();
   this.kv.put('annotation',{alias:data.alias.trim(),note:data.note.trim()});
   return Response.json({ok:true});
  }
  const annotation=op==='list'?this.kv.get('annotation'):undefined;
  if(legacy&&!member){
   if(op!=='list')return conflict();
   const fixed=users(this.env).find(u=>u.i===slot);
   if(!fixed)return Response.json({slot,state:'legacy',phase:'unknown'});
   const info=await this.env.WATCH.get(fixed.id).fetch('https://internal/activity');
   return Response.json({slot,state:'legacy',annotation,...await info.json()});
  }
  if(op==='issue'){
   if(member)return conflict();
   issued='OFH'+slot+'-'+Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
   member={slot,issuedAt:Date.now(),hash:digest(issued),enabled:true,version:crypto.randomUUID()};
   this.kv.put('member',member);
  }else if(op!=='list'){
   if(!member||member.version!==p.get('version'))return conflict();
   if(!['disable','enable','delete'].includes(op)||legacy&&op==='enable')return conflict();
   const s=this.read();
   if(op==='delete'){
    if(s.active&&s.sent)return conflict();
    for(const field of ['annotation','favorites','recent'])this.kv.delete(field);
    this.lastUse=null;this.kv.delete('lastUse');
    this.kv.delete('member');this.kv.delete('credentials');this.kv.delete('job');
    member=null;
    await this.store.deleteAlarm();
    if(s.active)await this.schedule('leave',s);
   }else{
    member.enabled=op==='enable';member.version=crypto.randomUUID();
    this.kv.put('member',member);
    if(!member.enabled&&s.active&&s.sent){s.repeat=false;this.save(s)}
    if(!member.enabled&&s.active&&!s.sent){
     delete s.resumeAt;
     s.active=false;delete s.pending;s.message='キー無効のため監視停止';this.save(s);await this.cleanup(s);await this.schedule('leave',s);
    }
   }
  }
  return Response.json({slot,annotation,state:!member?'empty':legacy?'conflict':member.enabled?'enabled':'disabled',version:member?.version,issued,
   ...(member&&op==='list'?{tracked:!!member.issuedAt,...await this.activity()}:{})});
 }
 scheduler(){
  return this.shared??=new Scheduler(this.store,this.env,async route=>{
   if(!route.startsWith('link:'))return scan(route);
   const link=parseLimited(await openLink(route,this.env.CONTROL_KEY));
   const info=await inspectLink(link);
   return info.available?[link.post]:[];
  });
 }
 async schedule(op,s){
  const stub=this.env.WATCH.get(schedulerId(this.env));
  const excluded=s.holds.map(h=>({post:h.post,until:excludeUntil(h)}));
  const r=await stub.fetch('https://internal/schedule',{method:'POST',
   body:JSON.stringify({op,user:this.id,id:s.id,creator:s.route||s.creator,excluded})});
  if(!r.ok)throw Error();
  return r.json();
 }
 async hit(req){
  const {id,creator,stock}=await req.json();
  const s=this.read();
  if(s.active&&!s.resumeAt&&s.id===id&&(s.route||s.creator)===creator&&!s.sent&&!s.pending){
   // Queue checkout locally so a slow login cannot stall other users' scans.
   s.pending=stock;
   s.message=stock.error?'在庫確認でエラー':'在庫あり ・ 処理中';
   this.save(s);
   await this.store.setAlarm(Date.now());
  }
  return new Response(null,{status:204});
 }
 read(){
  let s=this.kv.get('job');
  // Old versions could retain checkout links after credentials were removed.
  if(s&&!s.active&&this.kv.get('credentials')===false){
   this.kv.delete('job');
   s=null;
  }
  if(!s)return {active:false,message:'停止中',url:'',holds:[]};
  const now=Date.now();
  const holds=(s.holds||[]).filter(h=>h.until>now);
  const changed=holds.length!==(s.holds||[]).length;
  s.holds=holds;
  // Existing jobs before this update have no post ID. Keep their original deadline.
  if(s.until&&s.until<=now){
   if(!s.post)s.active=false;
   s.url='';delete s.until;s.message='決済リンクの表示期限が過ぎました。公式履歴を確認してください';this.save(s);
  }else if(changed)this.save(s);
  return s
 }
 save(s){
  if(s.sent&&s.post&&s.until){
   const h=s.holds.find(h=>h.id?h.id===s.id:h.post===s.post&&h.until===s.until);
   if(h)Object.assign(h,{url:s.url,message:s.message});
  }
  const stored={...s};
  if(!stored.active){delete stored.route;if(stored.limited)stored.limited={id:s.limited.id}}
  this.kv.put('job',stored);
 }
 async cleanup(s){
  const next=Math.min(s.holds[0]?.until??Infinity,s.until??Infinity,s.resumeAt??Infinity);
  if(Number.isFinite(next))await this.store.setAlarm(next);
  else await this.store.deleteAlarm();
 }
 async fetch(req){
  const {pathname,searchParams:p}=new URL(req.url);
  if(pathname==='/activity')return Response.json(await this.activity());
  if(pathname==='/schedule'&&this.id===schedulerId(this.env).toString())return this.scheduler().handle(req);
  if(pathname==='/hit')return this.hit(req);
  if(pathname==='/members')return this.members(req,p);
  const user=this.user(req);
  if(!user)return new Response(null,{status:403});
  if(user.i)this.recordUse();
  if(pathname==='/test-mail'){
   if(user.i)return denied();
   const record=this.kv.get('credentials');
   if(!record?.verified||!configured(this.env))return conflict();
   if(this.kv.get('mailAfter')>Date.now())return new Response(null,{status:429});
   this.kv.put('mailAfter',Date.now()+60000);
   try{
    const account=await unlock(record,this.env);
    if(this.kv.get('credentials')?.revision!==record.revision)return conflict();
    await notify(this.env,account.OF_LOGIN,'','test');
    return Response.json({ok:true});
   }catch{return new Response(null,{status:502})}
  }
  if(pathname==='/favorite'){
   const cid=p.get('cid'),op=p.get('op');
   if(!/^[1-9]\d{0,9}$/.test(cid)||!['add','remove'].includes(op))return new Response(null,{status:400});
   const ids=(this.kv.get('favorites')||[]).filter(id=>id!==cid);
   if(op==='add')ids.unshift(cid);
   if(ids.length>30)return conflict();
   this.kv.put('favorites',ids);
   return Response.json({favorites:ids});
  }
  if(pathname==='/account'){
   const record=this.kv.get('credentials');
   if(!this.hasLogin())return conflict();
   try{
    const account=await unlock(record,user.i?{CONTROL_KEY:user.key}:this.env);
    if(!this.user(req))return denied();
    return Response.json({email:account.OF_LOGIN,revision:record?.revision||'legacy'});
   }catch{return conflict()}
  }
  // Backfill old accounts only on the user's own connection. Never block polling with sign-in.
  if(pathname==='/status'&&!this.verifying&&!this.read().active){
   const record=this.kv.get('credentials');
   if(record?.verified&&!record.displayName&&!(record.retryNameAt>Date.now())){
    this.verifying=true;
    try{
     let info;
     try{info=await verifyLogin(await unlock(record,user.i?{CONTROL_KEY:user.key}:this.env))}
     catch{info={nameStatus:'ログイン名を取得できませんでした'}}
     if(!this.user(req)||this.kv.get('credentials')?.revision!==record.revision)return denied();
     Object.assign(record,info,{retryNameAt:Date.now()+3600000});
     this.kv.put('credentials',record);
    }finally{this.verifying=false}
   }
  }
  let limited,route;
  if(pathname==='/limited'||pathname==='/start-limited'){
   if(Number(req.headers.get('Content-Length'))>512)return new Response(null,{status:400});
   const link=parseLimited((await req.json().catch(()=>null))?.url);
   if(!link||!this.hasLogin())return new Response(null,{status:400});
   try{
    limited=await inspectLink(link);
    if(pathname==='/start-limited')route=await sealLink(link.url,this.env.CONTROL_KEY);
   }catch(e){return new Response(null,{status:e.message==='rate-limit'?429:422})}
   if(!this.user(req))return denied();
   if(pathname==='/limited')return Response.json(limited);
  }
  if(pathname==='/post'){
   const post=p.get('id');
   if(!/^\d+$/.test(post)||!this.read().holds.some(h=>h.post===post))return denied();
   const details=this.read().holds.find(h=>h.post===post&&h.details)?.details;
   return details?Response.json(details):postDetails(post);
  }
  if(pathname==='/search')return searchCreators(req);
  if(pathname==='/profile')return profile(p.get('cid'));
  if(pathname==='/credentials'||pathname==='/forget'){
   if(this.read().active)return new Response(null,{status:409});
   if(this.verifying)return conflict();
   let record;
   if(pathname==='/credentials'){
    this.verifying=true;
    try{
     try{record=await seal(req,user.key)}
     catch{return new Response(null,{status:400})}
     Object.assign(record,await verifyLogin(await unlock(record,{CONTROL_KEY:user.key})));
     if(!record.displayName)record.retryNameAt=Date.now()+3600000;
     record.verified=true;record.revision=crypto.randomUUID();
    }catch(err){
     return new Response(null,{status:err.message==='login'?422:err.message==='rate-limit'?429:502});
    }finally{this.verifying=false}
   }
   if(this.read().active)return new Response(null,{status:409});
   if(!this.user(req))return denied();
   this.kv.put('credentials',record||false);
   if(pathname==='/forget'){
    this.kv.delete('job');
    await this.store.deleteAlarm();
   }
  }
  let s=this.read();
  if(pathname==='/start'||pathname==='/start-limited'){
   if(this.verifying||s.active||(!s.post&&s.until>Date.now()))return new Response(null,{status:409});
   const creator=(p.get('cid')||'').replace(/^0+/,''),auto=p.get('auto')==='true';
   if(!/^[0-9]{1,10}$/.test(creator||'')||!auto||!this.hasLogin())return new Response(null,{status:400});
   if(limited&&limited.creator!==creator)return conflict();
   if(!limited)this.kv.put('recent',[creator,...(this.kv.get('recent')||[]).filter(id=>id!==creator)].slice(0,5));
   s=watching(creator,s.holds,p.get('repeat')==='true');
   if(limited)Object.assign(s,{limited,route});
   this.save(s);await this.store.setAlarm(Date.now());
  }else if(pathname==='/stop'&&s.active&&s.sent){
   // A submitted checkout cannot be recalled, but its next cycle can be cancelled.
   s.repeat=false;this.save(s);
  }else if(pathname==='/stop'&&s.active&&!s.sent){
   delete s.resumeAt;
   s.active=false;delete s.pending;s.message='停止中';this.save(s);await this.cleanup(s);await this.schedule('leave',s);
  }
  let at,empty,retry;
  if(pathname==='/status'&&s.active&&!s.resumeAt&&!s.pending&&!s.sent){
   try{({at,empty,retry}=await this.schedule('status',s))}catch{}
  }
  if(!this.user(req))return denied();
  const view=this.read();
  delete view.pending;delete view.route;
  if(view.active&&view.id===s.id&&retry&&view.message==='監視中')view.message=retryMessage(retry);
  if(view.active&&view.id===s.id&&at&&view.message==='監視中')
   view.message+=(empty?' ・ 在庫なし':'')+' ・ 最終確認 '+new Date(at).toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo'})+' JST';
  const saved=this.kv.get('credentials');
  return Response.json({...view,favorites:this.kv.get('favorites')||[],recent:this.kv.get('recent')||[],displayName:saved?.displayName||null,nameStatus:saved?.nameStatus,revision:saved?.revision,verified:!!saved?.verified,login:this.hasLogin(),slot:user.i,
   notify:!!(this.hasLogin()&&configured(this.env))});
 }
 hasLogin(){
  const saved=this.kv.get('credentials');
  return saved===undefined && this.user()?.i===0 ? (this.env.OF_LOGIN&&this.env.OF_PASSWORD?'legacy':null) : (saved?'saved':null);
 }
 async alarm(){
  if(this.id===schedulerId(this.env).toString())return this.scheduler().tick();
  let s=this.read();
  const e=this.env;
  if(!s.active)return this.cleanup(s);
  if(!s.auto){
   s.active=false;s.message='旧監視を停止しました';this.save(s);return this.cleanup(s);
  }
  const user=this.user();
  if(!user){delete s.resumeAt;s.active=false;s.url='';s.message='キー無効のため監視停止';this.save(s);return this.cleanup(s)}
  if(s.resumeAt){
   if(!this.hasLogin()||!s.repeat){
    delete s.resumeAt;s.active=false;s.message='監視停止 ・ ログイン設定を確認';this.save(s);return this.cleanup(s);
   }
   if(Date.now()<s.resumeAt)return this.cleanup(s);
   s={...watching(s.creator,s.holds,true),limited:s.limited,route:s.route};
   this.save(s);
  }
  const current=()=>{const j=this.read();return j.active&&j.id===s.id};
  let step='在庫確認',recipient,resumeAt;
  try{
   if(s.sent){s.active=false;s.message='前の処理が中断されました。公式履歴を確認';this.save(s);await this.cleanup(s);return}
   if(!s.pending){
    // Existing per-user alarms migrate here on their next invocation.
    if(s.message!=='監視中'){s.message='監視中';this.save(s)}
    const renew=Math.min(Date.now()+RENEW,s.holds[0]?.until??Infinity);
    await this.store.setAlarm(renew);
    if(!current())return;
    await this.schedule('join',s);
    if(!current())await this.schedule('leave',s);
    return;
   }
   const stock=s.pending;
   delete s.pending;
   if(stock.error){
    const reason=stock.error==='structure'?'投稿一覧の形式を確認できません':
     /^http-\d{3}$/.test(stock.error)?'一覧取得 HTTP '+stock.error.slice(5):
     stock.error==='rate-limit'?'アクセス制限（429）':'公開ページの処理エラー';
    s.message='在庫確認で停止 ・ '+reason;
    s.active=false;this.save(s);await this.cleanup(s);return;
   }
   const urls=stock.urls||[stock.url].filter(Boolean);
   s.url=urls.find(url=>!s.holds.some(h=>excludeUntil(h)>Date.now()&&h.post===url.split('/').pop()))||'';
   if(!current())return;
   if(!s.url){this.save(s);await this.store.setAlarm(Date.now());return}
   s.message='在庫あり ・ '+urls.length+'件';
   {
    s.message='在庫あり ・ ログイン中';this.save(s);
    step='ログイン情報の復号（操作キー変更後は再登録してください）';
    const record=this.kv.get('credentials');
    if(user.i&&!record)throw Error();
    const account=await unlock(record,user.i?{CONTROL_KEY:user.key}:e);
    if(!current())return;
    let link;
    if(s.limited){
     link=parseLimited(await openLink(s.route,e.CONTROL_KEY));
     if(!link||link.post!==s.url||link.id!==s.limited.id)throw Error();
     link.creator=s.creator;
    }
    const payment=await checkout(account,s.url,async()=>{
     if(!current())return false;
     s.post=s.url.split('/').pop();s.sent=true;s.until=Date.now()+45*60000;s.url='';s.message='確保処理を開始。停止不可';
     s.holds.push({id:s.id,details:s.limited,post:s.post,creator:s.creator,until:s.until});
     this.save(s);await this.store.setAlarm(s.holds[0].until);await this.store.sync();return true;
    },name=>{step=name},link);
    if(payment===null&&current()){
     s.url='';s.message='監視中';this.save(s);await this.store.setAlarm(Date.now());return;
    }
    if(!payment)return;
    if(s.repeat){
     resumeAt=Date.now()+RESUME_DELAY;
     s.holds.find(h=>h.id===s.id).retryAt=resumeAt;
    }
    recipient=account.OF_LOGIN;
    s.url=payment;s.message='決済URL取得。支払いは未完了です。期限は公式画面で確認してください';
   }
  }catch(error){
   s.message=error.message==='rate-limit'?'アクセス制限（429）のため監視停止':step+'で停止。'+(s.sent?'確保済みの可能性あり。公式履歴を確認':'設定・ログイン・通信を確認');
  }
  if(!current())return;
  if(!this.read().repeat)s.repeat=false;
  if(configured(e)&&recipient){
   this.save(s);
   try{
    await notify(e,recipient,s.url,s.post);
    s.message+=' ・ メール送信済み';
   }catch{s.message+=' ・ メール送信を確認できません'}
  }
  if(!current())return;
  const again=resumeAt&&this.read().repeat&&this.user();
  s.active=false;this.save(s);
  if(again){
   // History is kept for 45 minutes, independently of the next scan.
   s.active=true;s.sent=false;s.resumeAt=resumeAt;
   this.save(s);
  }
  await this.cleanup(this.read());
 }
}
