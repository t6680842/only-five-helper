import {createHmac} from 'node:crypto';

export function configured(env){
 return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(env.GAS_URL)
  && /^[A-Za-z0-9_-]{40,128}$/.test(env.GAS_SECRET);
}
export async function notify(env,to,url,post){
 const payload=JSON.stringify({to,url,post,time:Date.now(),nonce:crypto.randomUUID()});
 const signature=createHmac('sha256',env.GAS_SECRET).update(payload).digest('base64');
 const options={redirect:'manual',signal:AbortSignal.timeout(20000)};
 let r=await fetch(env.GAS_URL,{...options,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({payload,signature})});
 // ContentService serves the result at a temporary URL. Never resend the POST.
 if([302,303].includes(r.status)){
  const next=new URL(r.headers.get('Location'));
  if(next.origin!=='https://script.googleusercontent.com')throw Error();
  r=await fetch(next.href,options);
 }
 if(!r.ok||(await r.json()).ok!==true)throw Error();
}
