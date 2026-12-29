// Google Apps Script (V8). GAS_SECRET はスクリプト プロパティだけに保存します。
function testMail(){
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'ONLY-FIVE 通知テスト', 'Gmailからのテスト送信です。');
}

function doPost(e){
  let ok=false;
  try{
    const secret=PropertiesService.getScriptProperties().getProperty('GAS_SECRET');
    if(!secret || !/^[A-Za-z0-9_-]{40,128}$/.test(secret) || e.postData.contents.length>16000)throw Error();
    const {payload,signature}=JSON.parse(e.postData.contents);
    if(typeof payload!=='string'||typeof signature!=='string')throw Error();
    const expected=Utilities.base64Encode(Utilities.computeHmacSha256Signature(payload,secret,Utilities.Charset.UTF_8));
    if(signature.length!==expected.length)throw Error();
    let diff=0;
    for(let i=0;i<expected.length;i++)diff|=signature.charCodeAt(i)^expected.charCodeAt(i);
    if(diff)throw Error();
    const {to,url,post,time,nonce}=JSON.parse(payload);
    const test=post==='test'&&url==='';
    if(typeof to!=='string'||!/^[-a-zA-Z0-9._+%]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(to)||
       (!test&&(typeof url!=='string'||!/^https:\/\/checkout\.stripe\.com\/(?:[\w-]+\/)?pay\/cs_(?:live|test)_[\w]+\/?(?:[?#][^\s\\]*)?$/.test(url)||
       typeof post!=='string'||!/^\d+$/.test(post)))||!Number.isSafeInteger(time)||Math.abs(Date.now()-time)>120000||
       typeof nonce!=='string'||!/^[-a-f0-9]{36}$/.test(nonce))throw Error();
    const lock=LockService.getScriptLock();
    lock.waitLock(3000);
    try{
      const cache=CacheService.getScriptCache();
      if(cache.get(nonce))throw Error();
      cache.put(nonce,'1',300);
    }finally{lock.releaseLock()}
    if(test)MailApp.sendEmail(to,'ONLY-FIVE-HELPER 通知テスト','通知の設定を確認しました。これはテストメールです。注文や決済は行われていません。');
    else MailApp.sendEmail(to,'ONLY-FIVE 投稿 '+post+' の決済URL',
      '支払いはまだ完了していません。商品・金額・期限を確認のうえ、手動で決済してください。\n\n'+url+'\n\nこのリンクは他の人に共有しないでください。');
    ok=true;
  }catch{}
  return ContentService.createTextOutput(JSON.stringify({ok})).setMimeType(ContentService.MimeType.JSON);
}
