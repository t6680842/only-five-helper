import {readLimited} from './limited.js';
import { CookieJar } from 'tough-cookie';
const site='https://only-five.jp';
function check(ok){if(!ok)throw Error('unexpected response')}
const options=()=>({redirect:'manual',signal:AbortSignal.timeout(8000),cache:'no-store'});
async function signIn(env,stage){
 const jar=new CookieJar();
 async function shop(url,init={}){
  check(new URL(url).origin===site);
  const cookie=jar.getCookieStringSync(url);
  const r=await fetch(url,{...options(),...init,headers:{...(cookie?{Cookie:cookie}:{}),...init.headers}});
  for(const line of r.headers.getSetCookie())jar.setCookieSync(line,url);
  return r;
 }
 stage('ログインフォーム取得');
 const login=site+'/login';
 const page=await shop(login);
 check(page.status===200);
 const fields=new Map();
 await new HTMLRewriter().on('form[action="/login"][method="post"] input',{element(el){
  fields.set(el.getAttribute('name'),el.getAttribute('value'));
 }}).transform(page).text();
 check(fields.get('authenticity_token')&&fields.has('session[email]')&&fields.has('session[password]'));
 stage('ログイン');
 const res=await shop(login,{method:'POST',headers:{Origin:site,Referer:login},body:new URLSearchParams({
  authenticity_token:fields.get('authenticity_token'),'session[email]':env.OF_LOGIN,
  'session[password]':env.OF_PASSWORD,commit:fields.get('commit')||'ログイン'})});
 const dest=res.headers.get('location');
 await res.body?.cancel();
 if([200,401,422].includes(res.status)||dest&&new URL(dest,login).pathname.startsWith('/login'))throw Error('login');
 if(res.status===429)throw Error('rate-limit');
 check([302,303].includes(res.status)&&dest&&new URL(dest,login).origin===site&&!new URL(dest,login).pathname.startsWith('/login'));
 return shop;
}
// Verify the session on the home page, then read only its own account name.
export async function verifyLogin(account){
 const shop=await signIn(account,()=>{});
 const home=await shop(site+'/');
 check(home.status===200);
 let mypage='',login=false;
 await new HTMLRewriter()
  .on('.header-right a.account-button[href]',{element(el){
   const href=el.getAttribute('href');
   if(/^\/accounts\/\d+\/mypage\/?$/.test(href))mypage=href;
  }})
  .on('.header-right a[href="/login"]',{element(){login=true}})
  .transform(home).text();
 if(login)throw Error('login');
 check(mypage);
 // A missing display name must not invalidate a confirmed login.
 try{
  let page=await shop(site+mypage);
  for(let i=0;i<2&&[301,302,303,307,308].includes(page.status);i++){
   const dest=new URL(page.headers.get('location')||'/',site+mypage);
   if(dest.origin!==site||dest.pathname.replace(/\/$/,'')!==mypage.replace(/\/$/,''))break;
   await page.body?.cancel();
   page=await shop(dest.href);
  }
  if(!page.ok)return {nameStatus:'HTTP '+page.status};
  const names=new Set();
  let cell;
  await new HTMLRewriter()
   .on('#account .info .info-cell',{element(el){
    cell={label:'',value:''};
    el.onEndTag(()=>{
     const name=cell?.value.trim();
     if(name)names.add(name);
     cell=null;
    });
   }})
   .on('#account .info .info-cell .info-cell-label',{text(t){if(cell)cell.label+=t.text}})
   .on('#account .info .info-cell .info-cell-title',{text(t){
    if(cell?.label.trim()==='アカウント名')cell.value+=t.text;
   }})
   .transform(page).text();
  if(names.size!==1)return {nameStatus:names.size?'候補が複数あります':'マイページに表示名が見つかりません'};
  const [name]=names;
  if(name.length>100||/[^\s@]+@[^\s@]+\.[^\s@]+/.test(name))return {nameStatus:'表示名を公開できません'};
  return {displayName:name,nameStatus:'ok'};
 }catch{return {nameStatus:'マイページの通信エラー'}}
}
export async function checkout(env,post,begin,stage,limited){
 check(/^https:\/\/only-five\.jp\/posts\/\d+$/.test(post));
 const shop=await signIn(env,stage);
 let target=post+'/charge_confirmation';
 if(limited){
  stage('限定投稿の再確認');
  check(limited.post===post);
  const {info,target:official}=await readLimited(await shop(limited.url),limited);
  check(info.creator===limited.creator);
  if(!info.available)return null;
  check(official);
  target=official;
 }
 if(!await begin())return;
 stage('購入確認');
 const confirm=await shop(target);
 check(confirm.status===200);
 let token='',label='',count=0,script='',keys=[];
 const expected=new URL(post).pathname+'/start_session';
 await new HTMLRewriter()
 .on('meta[name="csrf-token"]',{element(el){token=el.getAttribute('content')}})
 .on('button.pay-button',{element(el){count++;check(!el.hasAttribute('disabled'))},text(c){label+=c.text}})
 .on('script',{element(el){
  script='';
  el.onEndTag(()=>{
   if(!script.includes('redirectToCheckout')||!script.includes(expected))return;
   const m=script.match(/Stripe\(\s*["'](pk_(?:live|test)_[A-Za-z0-9_]+)["']/);
   if(m)keys.push(m[1]);
  });
 },text(c){script+=c.text}}).transform(confirm).text();
 check(count===1&&label.trim()==='決済に進む'&&token&&keys.length===1);
 stage('決済セッション作成');
 const start=await shop(site+expected,{method:'POST',headers:{'X-CSRF-Token':token,Origin:site,
  Referer:target,'X-Requested-With':'XMLHttpRequest',Accept:'application/json'}});
 check(start.status===200);
 const info=await start.json(),sid=info.stripe_session_id;
 check(typeof sid==='string'&&/^cs_(live|test)_[a-zA-Z0-9_]+$/.test(sid));
 function valid(raw){
  if(typeof raw!=='string'||!raw.startsWith('https://checkout.stripe.com/')||/[\s\\\x00-\x1f\x7f]/.test(raw))return false;
  const path=raw.slice('https://checkout.stripe.com'.length).split(/[?#]/)[0];
  return new RegExp('^/(?:[A-Za-z0-9_-]{1,128}/)?pay/'+sid+'/?$').test(path);
 }
 if(valid(info.url))return info.url;
 stage('Stripe URL取得');
 const response=await fetch('https://api.stripe.com/v1/payment_pages/'+sid+'/init',{
  ...options(),method:'POST',body:new URLSearchParams({key:keys[0],browser_locale:'ja-JP',browser_timezone:'Asia/Tokyo'})});
 check(response.status===200);
 const data=await response.json();
 check(valid(data.url)&&(!/^cs_(test|live)_/.test(data.id)||data.id===sid));
 return data.url;
}
