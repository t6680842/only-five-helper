set -eu
node gas.test.mjs
node scheduler.test.mjs
export HOME=/tmp WRANGLER_SEND_METRICS=false
sed 's/await fetch(/await fake(/g' gas.js > testgas.js
cat mock.txt >> testgas.js
sed "s@./gas.js@./testgas.js@;s@./checkout.js@./testcheckout.js@;s/await fetch(/await fake(/g" worker.js > mock.js
# Only the local Worker uses an accelerated cooldown.
grep -Fq 'const RESUME_DELAY=40*60*1000;' worker.js
sed -i 's/const RESUME_DELAY=40\*60\*1000;/const RESUME_DELAY=5000;/' mock.js
cat mock.txt >> mock.js
sed 's/await fetch(/await fake(/g' checkout.js > testcheckout.js
cat mock.txt >> testcheckout.js
sed 's/worker.js/mock.js/' wrangler.jsonc > mock.jsonc
node_modules/.bin/wrangler dev -c mock.jsonc --local --persist-to /tmp/test-$$ --port 8791 --var CONTROL_KEY:zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz --var FRIEND_KEY_1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --var FRIEND_KEY_2:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --var GAS_URL:https://script.google.com/macros/s/test/exec --var GAS_SECRET:tttttttttttttttttttttttttttttttttttttttt >/tmp/loghttp 2>&1 &
pid=$!
trap 'kill "$pid" || true' EXIT
sleep 5
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const call=(path,k='z'.repeat(40))=>fetch('http://localhost:8791/'+path,{method:'POST',headers:{Authorization:'Bearer '+k}});
assert.equal((await call('start?cid=105','wrong')).status,403);
const search=q=>fetch('http://localhost:8791/search',{method:'POST',body:q,headers:{Authorization:'Bearer '+'z'.repeat(40)}});
assert.equal((await search('  ')).status,400);
assert.deepEqual(await (await search('テスト')).json(),[{id:'107',name:'検索テスト',photo:'https://only-five.jp/uploads/creator/profile/107/example.png'}]);
const save=(k='z'.repeat(40),email='example@example.com',password='testpassword')=>fetch('http://localhost:8791/credentials',{method:'POST',headers:{Authorization:'Bearer '+k,'Content-Type':'application/json'},body:JSON.stringify({email,password})});
assert.equal((await call('start?cid=105&auto=true')).status,400);
const saved=await save();assert.equal(saved.status,200);
const status=await saved.text();assert(!status.includes('example@')&&!status.includes('testpassword'));
assert.equal(JSON.parse(status).login,'saved');
assert.equal(JSON.parse(status).verified,true);
assert.equal((await call('test-mail')).status,200);
assert.equal((await call('test-mail')).status,429);
assert.equal((await call('test-mail','a'.repeat(40))).status,403);
assert.deepEqual((await (await call('favorite?op=add&cid=107')).json()).favorites,['107']);
assert.deepEqual((await (await call('status','a'.repeat(40))).json()).favorites,[]);
assert.deepEqual((await (await call('favorite?op=remove&cid=107')).json()).favorites,[]);
const account=await (await call('account')).json();
assert.deepEqual(account,{email:'example@example.com',revision:JSON.parse(status).revision});
assert.equal((await call('account','a'.repeat(40))).status,409);
assert.equal((await save(undefined,'bad@example.com','wrong')).status,422);
assert.equal((await save(undefined,'bad@example.com','offline')).status,502);
assert.equal((await (await call('status')).json()).verified,true);
assert.equal((await call('hit')).status,403);
assert.equal((await call('schedule')).status,403);
assert.equal((await call('forget')).status,200);
assert.equal((await (await call('status')).json()).login,null);
assert.equal((await save()).status,200);
const a='a'.repeat(40),b='b'.repeat(40);
const statusOf=async k=>(await call('status',k)).json();
async function waitStopped(k){
 for(let i=0;i<40;i++){
  if(!(await statusOf(k)).active)return;
  await new Promise(r=>setTimeout(r,250));
 }
 throw Error('monitor still running');
}
assert.equal((await statusOf(a)).slot,1);
assert.equal((await statusOf(a)).login,null);
assert.equal((await call('start?cid=105&auto=true',a)).status,400);
assert.equal((await call('inventory?cid=105',a)).status,403);
assert.equal((await call('start?cid=105&auto=false')).status,400);
assert.equal((await call('start?cid=105',a)).status,400);
assert.equal((await save(a)).status,200);
assert.equal((await save(b,'guest@example.com')).status,200);
assert.equal((await call('start?cid=105&auto=true')).status,200);
assert.equal((await save()).status,409);
assert.equal((await call('start?cid=105&auto=true',a)).status,200);
assert.equal((await call('start?cid=105&auto=true',b)).status,200);
await call('stop',b);
assert(!(await statusOf(b)).active);
assert.equal((await call('start?cid=106&auto=true',b)).status,200);
assert((await statusOf(a)).active);

assert.match((await statusOf(a)).message,/監視中/);
assert.match((await (await call('status')).json()).message,/監視中/);
await waitStopped();
await waitStopped(a);await waitStopped(b);
const s=await(await call('status')).json();console.log(s.message);
assert.equal(s.url,'https://checkout.stripe.com/g/pay/cs_test_dummy#keep');
assert.equal((await statusOf(a)).url,s.url);
assert.deepEqual(await (await call('post?id=1')).json(),{title:'テスト投稿',photo:'https://only-five.jp/uploads/post/image/1/mock.jpeg'});
assert.equal((await call('post?id=1',b)).status,403);
assert.equal((await call('post?id=1','bad')).status,403);
assert.equal((await statusOf(a)).notify,true);
const guest=await statusOf(b);
assert(guest.url.endsWith('#guest')&&guest.message.includes('メール送信済み'));
assert(!JSON.stringify(guest).includes('@example.com'));
assert((await statusOf(a)).message.includes('メール'));
assert(s.message.includes('メール送信済み'));
assert.equal((await call('start?cid=105&auto=true')).status,200);
await new Promise(r=>setTimeout(r,1200));
assert((await statusOf()).active);
await call('stop');
assert.equal((await statusOf()).holds.length,1);
assert.equal((await call('start?cid=107&auto=true')).status,200);
await waitStopped();
const second=await statusOf();
assert.deepEqual(second.holds.map(h=>h.post),['1','2']);
assert.equal(second.holds[0].url,s.url);
assert.equal(second.holds[1].url,guest.url);
assert.match(second.message,/メール送信を確認できません/);
assert.equal((await statusOf(b)).holds.length,1);
assert.equal((await statusOf(a)).holds.length,1);
assert.deepEqual(await (await call('profile?cid=3130')).json(),{name:'テスト',photo:'https://only-five.jp/uploads/creator/profile/3130/test.png'});
assert.equal((await call('profile?cid=xxx')).status,400);
console.log('同一投稿の除外、別投稿の確保、通知、履歴の分離 OK');
const member=(op='list',version='',k,slot=3)=>call('members?slot='+slot+'&op='+op+'&version='+version,k);
assert.equal((await member('issue','',a)).status,403);
assert.equal((await member('issue','',undefined,1)).status,409);
assert.equal((await member('list','',undefined,6)).status,403);
const fifth=await (await member('issue','',undefined,5)).json();
assert.match(fifth.issued,/^OFH5-[a-f0-9]{64}$/);
assert.equal((await statusOf(fifth.issued)).slot,5);
assert.equal((await member('list','',fifth.issued,5)).status,403);
assert.equal((await member('delete',fifth.version,undefined,5)).status,200);
assert.equal((await call('status',fifth.issued)).status,403);
const first=await (await member('issue')).json();
const k=first.issued;
assert.match(k,/^OFH3-[0-9a-f]{64}$/);
assert.equal((await member('issue')).status,409);
assert.equal((await member('list','',k)).status,403);
assert.equal((await member('issue','',k,4)).status,403);
assert.equal((await (await member()).json()).issued,undefined);
assert.equal((await (await member()).json()).used,false);
assert.equal((await statusOf(k)).slot,3);
assert.equal((await (await member()).json()).used,true);
assert.equal((await call('activity',k)).status,403);
assert.equal((await save(k,'guest@example.com')).status,200);
assert.equal((await call('start?cid=106&auto=true',k)).status,200);
await waitStopped(k);
assert.equal((await statusOf(k)).holds.length,1);
assert.equal((await call('start?cid=106&auto=true',k)).status,200);
await new Promise(r=>setTimeout(r,4200));
const activity=await (await member()).json();
assert.equal(activity.phase,'watching');
assert.equal(activity.displayName,'利用テスト名');
assert(!JSON.stringify(activity).includes('@example.com'));
assert.equal(activity.creator,'106');
assert(activity.lastUse&&activity.at);
assert(!activity.url&&!activity.holds&&!activity.login&&!activity.hash);
await call('stop',k);
const refreshed=await statusOf(k);
assert.equal(refreshed.nameStatus,'ok');
assert.equal(refreshed.displayName,activity.displayName);
assert.equal((await call('start?cid=109&auto=true',k)).status,200);
await waitStopped(k);
assert.match((await statusOf(k)).message,/投稿一覧の形式/);
for(const [cid,reason] of [[110,'HTTP 503'],[112,'通信エラー']]){
 assert.equal((await call('start?cid='+cid+'&auto=true',k)).status,200);
 await new Promise(r=>setTimeout(r,4200));
 const retry=await statusOf(k);
 assert(retry.active&&retry.message.includes(reason)&&retry.message.includes('再確認'));
 const report=await (await member()).json();
 assert.equal(report.phase,'retrying');
 assert(report.retryMessage.includes(reason)&&!report.empty);
 await call('stop',k);
 assert(!(await statusOf(k)).active);
}
assert.equal((await call('start?cid=111&auto=true',k)).status,200);
await waitStopped(k);
assert.match((await statusOf(k)).message,/アクセス制限（429）/);
assert.equal((await call('start?cid=108&auto=true',k)).status,200);
await new Promise(r=>setTimeout(r,4300));
const empty=await statusOf(k);
assert(empty.active&&!empty.sent);
assert.match(empty.message,/監視中 ・ 在庫なし/);
assert.equal((await (await member()).json()).empty,true);
assert.equal((await call('refresh-name',k)).status,403);
const disabled=await (await member('disable',first.version)).json();
assert.equal(disabled.state,'disabled');
assert.equal((await call('status',k)).status,403);
assert.equal((await member('delete',first.version)).status,409);
const enabled=await (await member('enable',disabled.version)).json();
assert.equal((await statusOf(k)).active,false);
assert.equal((await statusOf(k)).login,'saved');
assert.equal((await member('delete',enabled.version)).status,200);
assert.equal((await call('status',k)).status,403);
const fresh=await (await member('issue')).json();
assert.equal((await (await member()).json()).used,false);
assert.equal((await statusOf(fresh.issued)).login,null);
assert.equal((await statusOf(fresh.issued)).holds.length,0);
assert.equal((await call('status',k)).status,403);
console.log('Guest management OK');
const testKey=fresh.issued;
assert.equal((await save(testKey,'guest@example.com')).status,200);
assert.equal((await call('start?cid=106&auto=true&repeat=true',testKey)).status,200);
async function cooldown(n){
 for(let i=0;i<60;i++){
  const job=await statusOf(testKey);
  if(job.holds.length===n&&job.resumeAt)return job;
  await new Promise(r=>setTimeout(r,250));
 }
 throw Error('no cooldown');
}
const one=await cooldown(1);
assert(one.active&&!one.sent&&one.resumeAt>Date.now());
assert.equal((await (await member()).json()).phase,'cooldown');
assert.equal((await call('start?cid=106&auto=true&repeat=true',testKey)).status,409);
assert.equal((await call('forget',testKey)).status,409);
const two=await cooldown(2);
assert.deepEqual(two.holds.map(h=>h.post),['2','2']);
assert.notEqual(two.holds[0].id,two.holds[1].id);
assert.deepEqual(one.holds[0],two.holds[0]);
assert(two.holds[1].until-45*60000>=one.resumeAt);
assert(two.holds.every(h=>h.url.endsWith('#guest')));
await call('stop',testKey);
await new Promise(r=>setTimeout(r,6500));
const halted=await statusOf(testKey);
assert(!halted.active&&!halted.resumeAt);
assert.deepEqual(halted.holds,two.holds);
const forgotten=await (await call('forget',testKey)).json();
assert(!forgotten.login&&!forgotten.url&&!forgotten.post&&!forgotten.resumeAt);
assert.deepEqual(forgotten.holds,[]);
assert.equal((await call('post?id=2',testKey)).status,403);
assert.equal((await save(testKey,'example@example.com')).status,200);
assert.deepEqual((await statusOf(testKey)).holds,[]);
assert.equal((await statusOf(b)).holds.length,1);
const limitedCall=(url,start=false)=>fetch('http://localhost:8791/'+(start?'start-limited?auto=true&repeat=true&cid=106':'limited'),{method:'POST',body:JSON.stringify({url}),headers:{'Content-Type':'application/json',Authorization:'Bearer '+testKey}});
const prefix='https://only-five.jp/posts/';
for(const url of ['https://other.example/posts/1?t=demoSecret',prefix+'1',prefix+'1?t=a&t=b',prefix+'../1?t=a']){
 assert.equal((await limitedCall(url)).status,400);
}
assert.equal((await limitedCall(prefix+'1?t=emptySecret',true)).status,200);
await new Promise(r=>setTimeout(r,4300));
const sold=await statusOf(testKey);
assert(sold.active&&sold.message.includes('在庫なし')&&!sold.holds.length);
assert(!JSON.stringify(sold).includes('emptySecret'));
await call('stop',testKey);
const preview=await (await limitedCall(prefix+'2?t=demoSecret')).json();
assert(preview.available&&preview.creator==='106'&&preview.title==='リンク専用テスト');
assert.equal((await limitedCall(prefix+'2?t=demoSecret',true)).status,200);
const restricted=await cooldown(1);
assert.equal(restricted.holds[0].post,'2');
assert(!restricted.route&&!JSON.stringify(restricted).includes('demoSecret'));
assert.equal((await (await call('post?id=2',testKey)).json()).title,preview.title);
assert(!JSON.stringify(await (await member()).json()).includes('demoSecret'));
const nextLink=await cooldown(2);
assert.equal(nextLink.holds[1].post,'2');
await call('stop',testKey);
console.log('Limited post scope, sold-out, checkout, privacy and resume OK');
console.log('Fifth slot, deletion and re-registration OK');
console.log('Automatic same-post restart, independent history and cancellation OK');
JS
