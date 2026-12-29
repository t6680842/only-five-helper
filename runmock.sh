set -eu
export HOME=/tmp WRANGLER_SEND_METRICS=false
sed "s@./checkout.js@./testcheckout.js@;s/await fetch(/await fake(/g" worker.js > mock.js
cat mock.txt >> mock.js
sed 's/await fetch(/await fake(/g' checkout.js > testcheckout.js
cat mock.txt >> testcheckout.js
sed 's/worker.js/mock.js/' wrangler.jsonc > mock.jsonc
node_modules/.bin/wrangler dev -c mock.jsonc --local --persist-to /tmp/test-$$ --port 8791 --var CONTROL_KEY:zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz --var OF_LOGIN:test --var OF_PASSWORD:test --var RESEND_KEY:test --var MAIL_FROM:test --var MAIL_TO:test >/tmp/loghttp 2>&1 &
pid=$!
trap 'kill "$pid" || true' EXIT
sleep 5
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
const call=(path,k='z'.repeat(40))=>fetch('http://localhost:8791/'+path,{method:'POST',headers:{Authorization:'Bearer '+k}});
assert.equal((await call('start?cid=105','wrong')).status,403);
assert.equal((await call('start?cid=105&auto=true')).status,200);
await new Promise(r=>setTimeout(r,2400));
const s=await(await call('status')).json();console.log(s.message);
assert.equal(s.url,'https://checkout.stripe.com/g/pay/cs_test_dummy#keep');
assert(s.message.includes('メール受付済み'));
assert.equal((await call('start?cid=105&auto=true')).status,409);
JS
