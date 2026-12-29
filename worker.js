import {createHmac,createHash,timingSafeEqual} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {seal,unlock} from './credentials.js';
import {checkout} from './checkout.js';
import {configured,notify} from './gas.js';
const site='https://only-five.jp';
// A replacement guest key must never inherit the previous user's data.
function users(env){
 const slots=[0,1,2,3,4].map(i=>({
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
  const headers={'Access-Control-Allow-Origin':origin||url.origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST','Cache-Control':'no-store','Vary':'Origin'};
  if(req.method==='OPTIONS')return new Response(null,{headers});
  const user=authorized(req,env);
  const admin=url.pathname==='/members'&&user?.i===0;
  const guest=/^Bearer OFH([1-4])-[a-f0-9]{64}$/.exec(req.headers.get('Authorization')||'');
  const slot=Number(admin?url.searchParams.get('slot'):guest?.[1]);
  const managed=Number.isInteger(slot)&&slot>=1&&slot<=4;
  const id=admin?(managed&&managedId(env,slot)):user?.id||(managed&&managedId(env,slot));
  if(!id||req.method!=='POST'||(!admin&&!['/start','/stop','/credentials','/forget','/status'].includes(url.pathname)))
   return new Response(null,{headers,status:403});
  const r=await env.WATCH.get(id).fetch(req);
  return new Response(r.body,{status:r.status,headers:{...headers,'Content-Type':'application/json'}});
 }
};
async function scan(cid){
 const response=await fetch(site+'/creators/'+cid,{redirect:'manual',signal:AbortSignal.timeout(15000)});
 if(response.status===429)throw Error('rate-limit');
 if(!response.ok)throw Error();
 let anchor='',text='',seen=0,found=new Set(),bad=false;
 const reader=new HTMLRewriter().on('a[href]',{element(e){
  anchor=e.getAttribute('href');e.onEndTag(()=>{anchor=''});
 }}).on('.remains-count',{element(e){
  text='';const href=anchor;
  e.onEndTag(()=>{
   seen++;
   if(!/残り\s*[1-9]/.test(text.normalize('NFKC')))return;
   const u=new URL(href,site);
   if(u.origin!==site||!/^\/posts\/[0-9]+\/?$/.test(u.pathname))bad=true;
   else found.add(site+u.pathname.replace(/\/$/,''));
  });
 },text(chunk){text+=chunk.text}});
 await reader.transform(response).text();if(!seen||bad)throw Error();return [...found];
}
export class Watch{
 constructor(ctx,env){this.id=ctx.id.toString();this.store=ctx.storage;this.kv=ctx.storage.kv;this.env=env}
 managedSlot(){
  return [1,2,3,4].find(i=>managedId(this.env,i).toString()===this.id);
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
 async members(req,p){
  if(authorized(req,this.env)?.i!==0)return denied();
  const slot=this.managedSlot();
  if(!slot)return denied();
  const op=p.get('op')||'list';
  let member=this.kv.get('member'),issued;
  const legacy=!!this.env['FRIEND_KEY_'+slot];
  if(legacy&&!member)return op==='list'?Response.json({slot,state:'legacy'}):conflict();
  if(op==='issue'){
   if(member)return conflict();
   issued='OFH'+slot+'-'+Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
   member={slot,hash:digest(issued),enabled:true,version:crypto.randomUUID()};
   this.kv.put('member',member);
  }else if(op!=='list'){
   if(!member||member.version!==p.get('version'))return conflict();
   if(!['disable','enable','delete'].includes(op)||legacy&&op==='enable')return conflict();
   const s=this.read();
   if(op==='delete'){
    if(s.active&&s.sent)return conflict();
    this.kv.delete('member');this.kv.delete('credentials');this.kv.delete('job');
    member=null;
    await this.store.deleteAlarm();
   }else{
    member.enabled=op==='enable';member.version=crypto.randomUUID();
    this.kv.put('member',member);
    if(!member.enabled&&s.active&&!s.sent){
     s.active=false;s.message='キー無効のため監視停止';this.save(s);await this.cleanup(s);
    }
   }
  }
  return Response.json({slot,state:!member?'empty':legacy?'conflict':member.enabled?'enabled':'disabled',version:member?.version,issued});
 }
 // Only public inventory enters this per-creator object. Never forward a user's request.
 async inventory(cid){
  if(!/^[1-9]\d{0,9}$/.test(cid)||this.env.WATCH.idFromName('inventory:'+cid).toString()!==this.id)
   return new Response(null,{status:403});
  if(!this.pending&&(!this.snapshot||Date.now()-this.snapshot.at>=3000)){
   this.pending=scan(cid).then(urls=>({urls}),err=>({error:err.message==='rate-limit'?'rate-limit':'scan'}))
    .then(data=>this.snapshot={...data,at:Date.now()}).finally(()=>{this.pending=null});
  }
  if(this.pending)await this.pending;
  return Response.json(this.snapshot);
 }
 read(){
  const s=this.kv.get('job')||{active:false,message:'停止中',url:''};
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
   const h=s.holds.find(h=>h.post===s.post);
   if(h)Object.assign(h,{url:s.url,message:s.message});
  }
  this.kv.put('job',s);
 }
 async cleanup(s){
  const next=s.holds[0]?.until||s.until;
  if(next)await this.store.setAlarm(next);
  else await this.store.deleteAlarm();
 }
 async fetch(req){
  const {pathname,searchParams:p}=new URL(req.url);
  if(pathname==='/inventory')return this.inventory(p.get('cid'));
  if(pathname==='/members')return this.members(req,p);
  const user=this.user(req);
  if(!user)return new Response(null,{status:403});
  if(pathname==='/credentials'||pathname==='/forget'){
   if(this.read().active)return new Response(null,{status:409});
   let record;
   if(pathname==='/credentials'){
    try{record=await seal(req,user.key)}
    catch{return new Response(null,{status:400})}
   }
   if(this.read().active)return new Response(null,{status:409});
   if(!this.user(req))return denied();
   this.kv.put('credentials',record||false);
  }
  let s=this.read();
  if(pathname==='/start'){
   if(s.active||(!s.post&&s.until>Date.now()))return new Response(null,{status:409});
   const creator=(p.get('cid')||'').replace(/^0+/,''),auto=p.get('auto')==='true';
   if(!/^[0-9]{1,10}$/.test(creator||'')||auto&&!this.hasLogin())return new Response(null,{status:400});
   s={holds:s.holds,id:crypto.randomUUID(),creator,auto,active:true,url:'',message:'監視開始'};
   this.save(s);await this.store.setAlarm(Date.now()+500);
  }else if(pathname==='/stop'&&s.active&&!s.sent){
   s.active=false;s.message='停止中';this.save(s);await this.cleanup(s);
  }
  if(!this.user(req))return denied();
  return Response.json({...this.read(),login:this.hasLogin(),slot:user.i,
   notify:!!(this.hasLogin()&&configured(this.env))});
 }
 hasLogin(){
  const saved=this.kv.get('credentials');
  return saved===undefined && this.user()?.i===0 ? (this.env.OF_LOGIN&&this.env.OF_PASSWORD?'legacy':null) : (saved?'saved':null);
 }
 async alarm(){
  const s=this.read(),e=this.env;
  if(!s.active)return this.cleanup(s);
  const user=this.user();
  if(!user){s.active=false;s.url='';s.message='キー無効のため監視停止';this.save(s);return this.cleanup(s)}
  const current=()=>{const j=this.read();return j.active&&j.id===s.id};
  let step='在庫確認',recipient;
  try{
   if(s.sent){s.active=false;s.message='前の処理が中断されました。公式履歴を確認';this.save(s);await this.cleanup(s);return}
   const inv=e.WATCH.get(e.WATCH.idFromName('inventory:'+s.creator));
   const stock=await (await inv.fetch('https://internal/inventory?cid='+s.creator)).json();
   if(stock.error)throw Error(stock.error);
   const urls=stock.urls||[stock.url].filter(Boolean);
   s.url=urls.find(url=>!s.auto||!s.holds.some(h=>h.post===url.split('/').pop()))||'';
   if(!current())return;
   if(!s.url){
    s.message='監視中 ・ '+new Date().toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo'})+' JST';
    this.save(s);await this.store.setAlarm(Math.max(Date.now()+100,stock.at+3000));return;
   }
   if(!s.auto)s.available=urls;
   s.message='在庫あり ・ '+urls.length+'件';
   if(s.auto){
    s.message='在庫あり ・ ログイン中';this.save(s);
    step='ログイン情報の復号（操作キー変更後は再登録してください）';
    const record=this.kv.get('credentials');
    if(user.i&&!record)throw Error();
    const account=await unlock(record,user.i?{CONTROL_KEY:user.key}:e);
    if(!current())return;
    const payment=await checkout(account,s.url,async()=>{
     if(!current())return false;
     s.post=s.url.split('/').pop();s.sent=true;s.until=Date.now()+45*60000;s.url='';s.message='確保処理を開始。停止不可';
     s.holds.push({post:s.post,creator:s.creator,until:s.until});
     this.save(s);await this.store.setAlarm(s.holds[0].until);await this.store.sync();return true;
    },name=>{step=name});
    if(!payment)return;
    recipient=account.OF_LOGIN;
    s.url=payment;s.message='決済URL取得。支払いは未完了です。期限は公式画面で確認してください';
   }
  }catch(error){
   s.message=error.message==='rate-limit'?'アクセス制限（429）のため監視停止':step+'で停止。'+(s.sent?'確保済みの可能性あり。公式履歴を確認':'設定・ログイン・通信を確認');
  }
  if(!current())return;
  if(configured(e)&&recipient){
   this.save(s);
   try{
    await notify(e,recipient,s.url,s.post);
    s.message+=' ・ メール送信済み';
   }catch{s.message+=' ・ メール送信を確認できません'}
  }
  s.active=false;this.save(s);
  await this.cleanup(this.read());
 }
}
