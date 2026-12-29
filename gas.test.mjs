import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {notify} from './gas.js';

const sent=[],cache=new Map(),secret='k'.repeat(40);
const doPost=runInNewContext(readFileSync('Code.gs','utf8')+'\ndoPost',{
 PropertiesService:{getScriptProperties:()=>({getProperty:()=>secret})},
 Utilities:{Charset:{UTF_8:'utf8'},computeHmacSha256Signature:(p,k)=>createHmac('sha256',k).update(p).digest(),base64Encode:b=>b.toString('base64')},
 CacheService:{getScriptCache:()=>({get:k=>cache.get(k),put:(k,v)=>cache.set(k,v)})},
 LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
 MailApp:{sendEmail:(...args)=>sent.push(args)},
 ContentService:{MimeType:{JSON:1},createTextOutput:value=>({setMimeType:()=>value})}
});
const post=contents=>JSON.parse(doPost({postData:{contents}})).ok;
globalThis.fetch=async (_,options)=>{
 const body=options.body;
 assert.equal(post(body.replace('example.com','evil.com')),false);
 const ok=post(body);
 assert.equal(post(body),false);
 return Response.json({ok});
};
const env={GAS_SECRET:secret,GAS_URL:'https://script.google.com/macros/s/test/exec'};
const url='https://checkout.stripe.com/g/pay/cs_test_demo#fragment';
await notify(env,'test@example.com',url,'123');
assert.equal(sent[0][0],'test@example.com');
assert(sent[0][2].includes(url));
await assert.rejects(notify(env,'test@example.com,extra@example.com',url,'123'));
await assert.rejects(notify(env,'test@example.com','https://example.com','123'));
assert.equal(sent.length,1);
console.log('GAS mock OK');

await notify(env,'test@example.com','','test');
assert.equal(sent.length,2);
assert.match(sent[1][1],/通知テスト/);
assert(!sent[1][2].includes('https://'));
await assert.rejects(notify(env,'test@example.com',url,'test'));
