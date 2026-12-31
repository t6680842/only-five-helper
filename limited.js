// A private post is never resolved through a creator's public feed.
const site='https://only-five.jp';
export function parseLimited(raw){
 if(typeof raw!=='string'||raw.length>256)return null;
 const m=raw.match(/^https:\/\/only-five\.jp\/posts\/([1-9]\d{0,15})\/?\?t=([A-Za-z0-9_-]{1,192})$/);
 if(!m)return null;
 const post=site+'/posts/'+m[1];
 return {id:m[1],post,url:post+'?t='+m[2]};
}
export async function readLimited(response,link){
 if(response.status===429)throw Error('rate-limit');
 if(response.status!==200){
  const error=Error('http-'+response.status);
  const after=response.headers.get('Retry-After');
  if(after)error.retryAt=/^\d+$/.test(after)?Date.now()+Number(after)*1000:Date.parse(after);
  throw error;
 }
 let creator='',title='',price='',remaining='',buttons=0,counts=0,href='',photo='';
 await new HTMLRewriter()
  .on('a.profile-link',{element(el){
   const match=el.getAttribute('href')?.match(/^\/creators\/([1-9]\d{0,9})$/);
   if(match&&!creator)creator=match[1];
  }})
  .on('.post-container .post-title',{text(t){title+=t.text}})
  .on('.post-container .post-price',{text(t){price+=t.text}})
  .on('.post-container img.post-image',{element(el){
   const u=new URL(el.getAttribute('src')||'/',site);
   if(u.origin===site&&u.pathname.startsWith('/uploads/post/image/'+link.id+'/'))photo=site+u.pathname;
  }})
  .on('.post-container .remains-count',{element(){counts++},text(t){remaining+=t.text}})
  .on('.post-container a.buy-button',{element(el){
   buttons++;
   if(!el.hasAttribute('disabled')&&!el.getAttribute('class').split(/\s+/).includes('disabled'))href=el.getAttribute('href')||'';
  }})
  .transform(response).text();
 remaining=remaining.normalize('NFKC').trim();
 const count=remaining.match(/^残り\s*(\d+)\s*枚/);
 if(!creator||counts!==1||(!count&&!/^(完売|売り切れ|販売終了)$/.test(remaining)))throw Error('structure');
 const available=!!count&&Number(count[1])>0;
 price=price.normalize('NFKC').trim();
 const info={id:link.id,creator,title:title.trim().slice(0,200),photo,available,
  price:/^(?:¥[0-9,]+|[0-9,]+円)$/.test(price)?price:''};
 let target='';
 if(available&&buttons===1&&href){
  const path=link.post+'/charge_confirmation';
  const candidate=new URL(href,site).href;
  if(candidate===path||candidate===path+new URL(link.url).search)target=candidate;
 }
 return {info,target};
}
