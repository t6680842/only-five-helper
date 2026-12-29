const encoder=new TextEncoder();
async function derive(secret,salt){
 const root=await crypto.subtle.importKey('raw',encoder.encode(secret),'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info:encoder.encode('only-five-login-v1')},
  root,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function seal(req,secret){
 if(req.headers.get('Content-Type')!=='application/json'||Number(req.headers.get('Content-Length'))>4096)throw Error();
 const raw=await req.text();
 if(raw.length>4096)throw Error();
 const {email,password}=JSON.parse(raw);
 if(typeof email!=='string'||email.length>254||!/^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(email)||
    typeof password!=='string'||!password.length||password.length>1024)throw Error();
 const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
 const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await derive(secret,salt),encoder.encode(JSON.stringify({OF_LOGIN:email,OF_PASSWORD:password})));
 return {salt,iv,data};
}
export async function unlock(record,env){
 if(!record)return {OF_LOGIN:env.OF_LOGIN,OF_PASSWORD:env.OF_PASSWORD};
 const {salt,iv,data}=record;
 const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv},await derive(env.CONTROL_KEY,salt),data);
 return JSON.parse(new TextDecoder().decode(bytes));
}
