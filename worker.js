import {seal,unlock} from './credentials.js';
import {checkout} from './checkout.js';
const site='https://only-five.jp';
export default {
 async fetch(req,env){
  const url=new URL(req.url), origin=req.headers.get('Origin');
  if(origin && origin!==url.origin && origin!==env.PAGES_ORIGIN)return new Response(null,{status:403});
  const headers={'Access-Control-Allow-Origin':origin||url.origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST','Cache-Control':'no-store','Vary':'Origin'};
  if(req.method==='OPTIONS')return new Response(null,{headers});
  if(req.method!=='POST'||!(env.CONTROL_KEY?.length>=32)||req.headers.get('Authorization')!=='Bearer '+env.CONTROL_KEY)return new Response(null,{headers,status:403});
  const r=await env.WATCH.get(env.WATCH.idFromName('owner')).fetch(req);
  return new Response(r.body,{status:r.status,headers:{...headers,'Content-Type':'application/json'}});
 }
};
async function scan(cid){
 const response=await fetch(site+'/creators/'+cid,{redirect:'manual',signal:AbortSignal.timeout(15000)});
 if(response.status===429)throw Error('rate-limit');
 if(!response.ok)throw Error();
 let anchor='',text='',seen=0,found='',bad=false;
 const reader=new HTMLRewriter().on('a[href]',{element(e){
  anchor=e.getAttribute('href');e.onEndTag(()=>{anchor=''});
 }}).on('.remains-count',{element(e){
  text='';const href=anchor;
  e.onEndTag(()=>{
   seen++;
   if(!/残り\s*[1-9]/.test(text.normalize('NFKC')))return;
   const u=new URL(href,site);
   if(u.origin!==site||!/^\/posts\/[0-9]+\/?$/.test(u.pathname))bad=true;
   else found ||= site+u.pathname.replace(/\/$/,'');
  });
 },text(chunk){text+=chunk.text}});
 await reader.transform(response).text();if(!seen||bad)throw Error();return found;
}
export class Watch{
 constructor(ctx,env){this.store=ctx.storage;this.kv=ctx.storage.kv;this.env=env}
 read(){
  const s=this.kv.get('job')||{active:false,message:'停止中',url:''};
  if(s.until&&s.until<=Date.now()){
   s.active=false;s.url='';delete s.until;s.message='45分経過。公式履歴を確認してください';this.save(s);
  }
  return s
 }
 save(s){this.kv.put('job',s)}
 async fetch(req){
  const {pathname,searchParams:p}=new URL(req.url);
  if(pathname==='/credentials'||pathname==='/forget'){
   if(this.read().active)return new Response(null,{status:409});
   let record;
   if(pathname==='/credentials'){
    try{record=await seal(req,this.env.CONTROL_KEY)}
    catch{return new Response(null,{status:400})}
   }
   if(this.read().active)return new Response(null,{status:409});
   this.kv.put('credentials',record||false);
  }
  let s=this.read();
  if(pathname==='/start'){
   if(s.active||s.until>Date.now())return new Response(null,{status:409});
   const creator=p.get('cid'),auto=p.get('auto')==='true',e=this.env;
   if(!/^[0-9]{1,10}$/.test(creator||'')||auto&&!this.hasLogin())return new Response(null,{status:400});
   s={id:crypto.randomUUID(),creator,auto,active:true,url:'',message:'監視開始'};
   this.save(s);await this.store.setAlarm(Date.now()+500);
  }else if(pathname==='/stop'&&s.active){
   if(s.sent)return Response.json({...s,login:this.hasLogin()});
   s.active=false;s.message='停止中';this.save(s);await this.store.deleteAlarm();
  }
  return Response.json({...this.read(),login:this.hasLogin()});
 }
 hasLogin(){
  const saved=this.kv.get('credentials');
  return saved===undefined ? (this.env.OF_LOGIN&&this.env.OF_PASSWORD?'legacy':null) : (saved?'saved':null);
 }
 async alarm(){
  const s=this.read(),e=this.env;
  if(!s.active)return;
  const current=()=>{const j=this.read();return j.active&&j.id===s.id};
  let step='在庫確認';
  try{
   if(s.sent){s.active=false;s.message='前の処理が中断されました。公式履歴を確認';this.save(s);await this.store.setAlarm(s.until);return}
   s.url=await scan(s.creator);
   if(!current())return;
   if(!s.url){
    s.message='監視中 ・ '+new Date().toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo'})+' JST';
    this.save(s);await this.store.setAlarm(Date.now()+3000);return;
   }
   s.message='在庫あり';
   if(s.auto){
    s.message='在庫あり ・ ログイン中';this.save(s);
    step='ログイン情報の復号（操作キー変更後は再登録してください）';
    const account=await unlock(this.kv.get('credentials'),e);
    if(!current())return;
    const payment=await checkout(account,s.url,async()=>{
     if(!current())return false;
     s.sent=true;s.until=Date.now()+45*60000;s.url='';s.message='確保処理を開始。停止不可';
     this.save(s);await this.store.setAlarm(s.until);await this.store.sync();return true;
    },name=>{step=name});
    if(!payment)return;
    s.url=payment;s.message='決済URL取得。支払いは未完了です。期限は公式画面で確認してください';
   }
  }catch(error){
   s.message=error.message==='rate-limit'?'アクセス制限（429）のため監視停止':step+'で停止。'+(s.sent?'確保済みの可能性あり。公式履歴を確認':'設定・ログイン・通信を確認');
  }
  if(!current())return;
  s.active=false;this.save(s);
  if(e.RESEND_KEY&&e.MAIL_FROM&&e.MAIL_TO){
   try{
    const r=await fetch('https://api.resend.com/emails',{redirect:'error',signal:AbortSignal.timeout(8000),method:'POST',headers:{Authorization:'Bearer '+e.RESEND_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:e.MAIL_FROM,to:[e.MAIL_TO],subject:'ONLY-FIVE 監視終了',text:s.message+'\n'+s.url})});
    if(!r.ok)throw Error();
    s.message+=' ・ メール受付済み';
   }catch{s.message+=' ・ メール送信失敗'}
   if(this.read().id===s.id)this.save(s);
  }
 }
}
