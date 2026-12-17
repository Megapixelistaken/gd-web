(function(){
'use strict';
var WISP_POOL=[
  'wss://cyberacademy.forwarder-soft.com/wisp/',
  'wss://us-east.wisp.q13x.com/',
  'wss://eu-central.wisp.q13x.com/',
  'wss://se-asia.wisp.q13x.com/',
  'wss://fern.best/wisp/',
  'wss://holyunblocker.org/wisp/',
  'wss://wisp.webmc.xyz/',
  'wss://webmc.xyz/api/wisp/',
  'wss://wisp.mercurywork.shop/'
];
var WISP=WISP_POOL[0];
var clientPromises=new Array(WISP_POOL.length).fill(null);
var clientFailures=new Array(WISP_POOL.length).fill(0);
var clientCooldownUntil=new Array(WISP_POOL.length).fill(0);
var currentWispIndex=0;
function eligible(url){try{var h=new URL(url,document.baseURI).hostname.toLowerCase();return h==='boomlings.com'||h.endsWith('.boomlings.com')||h==='robtopgames.org'||h.endsWith('.robtopgames.org')||h==='ngfiles.com'||h.endsWith('.ngfiles.com')||h==='newgrounds.com'||h.endsWith('.newgrounds.com')||h==='geometrydashfiles.b-cdn.net'||h.endsWith('.geometrydashfiles.b-cdn.net')||h==='geometrydashfiles.com'||h.endsWith('.geometrydashfiles.com')||h==='audio.ngfiles.com'||h.endsWith('.audio.ngfiles.com')||h==='audio-download.ngfiles.com'||h.endsWith('.audio-download.ngfiles.com')||h==='api.geode-sdk.org'||h.endsWith('.api.geode-sdk.org');}catch(e){return false;}}
function headersObject(h){var o={};if(!h)return o;try{if(h.forEach)h.forEach(function(v,k){o[String(k)]=String(v);});else for(var k in h)o[k]=h[k];}catch(e){}return o;}
function headerObj(h){var o=headersObject(h);if(!o['User-Agent']&&!o['user-agent'])o['User-Agent']=' ';if(!o['Accept']&&!o['accept'])o['Accept']='*/*';return o;}
async function bodyOf(input,init,m){if(m==='GET'||m==='HEAD')return undefined;if(init&&Object.prototype.hasOwnProperty.call(init,'body')){var b=init.body;if(b instanceof URLSearchParams)return b.toString();return b;}if(input&&typeof input!=='string'&&input.body){try{return await input.clone().arrayBuffer();}catch(e){}}return undefined;}
function timeout(p,ms,label){var t;return Promise.race([p,new Promise(function(_,rej){t=setTimeout(function(){rej(new TypeError(label+' timed out'));},ms);})]).finally(function(){clearTimeout(t);});}
function rawPairs(resp){var a=[];try{if(resp.headers&&resp.headers.forEach)resp.headers.forEach(function(v,k){a.push([k,v]);});}catch(e){}return a;}
function respHeaders(resp){var h=new Headers();var a=rawPairs(resp);for(var i=0;i<a.length;i++)try{h.set(a[i][0],a[i][1]);}catch(e){}return h;}
function wispDebug(){return /[?&]debug(?:=|&|$)/i.test(location.search);}
function wispDiag(){if(!wispDebug())return false;try{console.info.apply(console,arguments);}catch(e){}return true;}
function markBad(idx,ms,why){clientCooldownUntil[idx]=Date.now()+ms;clientFailures[idx]++;if(wispDebug())wispDiag('[gd-wisp] cooling down '+WISP_POOL[idx]+' for '+Math.round(ms/1000)+'s:',why);}
function nextWispIndex(skipCurrent){var now=Date.now(),start=skipCurrent?((currentWispIndex+1)%WISP_POOL.length):currentWispIndex;for(var n=0;n<WISP_POOL.length;n++){var idx=(start+n)%WISP_POOL.length;if(clientCooldownUntil[idx]<=now)return idx;}return -1;}
async function createClient(idx){var url=WISP_POOL[idx];var c=new window.LibcurlTransport.LibcurlClient({wisp:url,websocket:url,transport:'wisp'});await timeout(c.init(),20000,'libcurl/WISP initialization');if(!c.ready)throw new Error('libcurl/WISP transport is not ready');return c;}
async function getClient(forceNext){if(!window.LibcurlTransport||typeof window.LibcurlTransport.LibcurlClient!=='function')throw new Error('LibcurlTransport.LibcurlClient unavailable');var idx=nextWispIndex(!!forceNext);if(idx<0){throw new Error('all WISP endpoints are temporarily cooling down');}currentWispIndex=idx;WISP=WISP_POOL[idx];window.__gdWispWispURL=WISP;window.__gdWispURL=WISP;var p=clientPromises[idx];if(!p){p=createClient(idx).then(function(c){window.__gdWispClient=c;window.__gdWispReady=true;wispDiag('[gd-wisp] libcurl/WISP ready:',WISP_POOL[idx]);return c;}).catch(function(e){clientPromises[idx]=null;window.__gdWispReady=false;markBad(idx,30000,e);throw e;});clientPromises[idx]=p;}var c=await p;wispDiag('[gd-wisp] using endpoint:',WISP_POOL[idx]);return {client:c,index:idx,url:WISP_POOL[idx]};}
async function doFetch(input,init,target){init=init||{};var m=String(init.method||(input&&input.method)||'GET').toUpperCase(),u=new URL(target||((typeof input==='string')?input:input.url),document.baseURI),b=await bodyOf(input,init,m),h=headerObj(init.headers!=null?init.headers:(input&&input.headers)),signal=init.signal;var lastErr=null;for(var hop=0;hop<WISP_POOL.length;hop++){var info;try{info=await getClient(hop>0);}catch(e){lastErr=e;continue;}var c=info.client;var idx=info.index;try{var p=await timeout(c.session.fetch(u.href,{method:m,headers:h,body:b,redirect:'manual',signal:signal}),25000,'WISP request'),a=rawPairs(p),st=Number(p.status)||0;if(st===403||st===429||st===502||st===503||st===504){var wait=st===403?180000:90000;markBad(idx,wait,'upstream HTTP '+st);lastErr=new TypeError('WISP upstream refused '+st);continue;}if(st>=300&&st<400){var loc=null;a.forEach(function(q){if(String(q[0]).toLowerCase()==='location')loc=q[1];});if(loc){u=new URL(loc,u);if(st!==307&&st!==308){m='GET';b=undefined;delete h['Content-Type'];delete h['content-type'];}continue;}}return new Response(st===204||st===304||m==='HEAD'?null:p.body,{status:st,statusText:p.statusText||'',headers:respHeaders(p)});}catch(e){if(e&&e.name==='AbortError')throw e;markBad(idx,30000,e);lastErr=e;}}
throw lastErr||new TypeError('all WISP endpoints failed');}
var nativeOpen=XMLHttpRequest.prototype.open,nativeSend=XMLHttpRequest.prototype.send,nativeSet=XMLHttpRequest.prototype.setRequestHeader,nativeGet=XMLHttpRequest.prototype.getResponseHeader,nativeAll=XMLHttpRequest.prototype.getAllResponseHeaders,nativeAbort=XMLHttpRequest.prototype.abort;
function ev(x,t){try{x.dispatchEvent(new Event(t));}catch(e){}}
function def(o,n,g,set){try{Object.defineProperty(o,n,{configurable:true,enumerable:true,get:g,set:set});}catch(e){}}
function hval(s,n){n=String(n).toLowerCase();for(var i=0;i<s.rh.length;i++)if(String(s.rh[i][0]).toLowerCase()===n)return String(s.rh[i][1]);return null;}
function hall(s){var z='';for(var i=0;i<s.rh.length;i++)z+=s.rh[i][0]+': '+s.rh[i][1]+'\r\n';return z;}
function install(x,s){def(x,'readyState',function(){return s.rs});def(x,'status',function(){return s.st});def(x,'statusText',function(){return s.stt});def(x,'responseURL',function(){return s.url});def(x,'responseType',function(){return s.rt},function(v){if(!s.sent)s.rt=String(v||'')});def(x,'responseText',function(){if(s.rt&&s.rt!=='text')throw new DOMException('responseText is unavailable for the responseType','InvalidStateError');return s.txt||''});def(x,'response',function(){return s.res});def(x,'responseXML',function(){return null});}
async function finish(x,s,b){try{var rr=await doFetch(s.url,{method:s.m,headers:Object.fromEntries(s.h),body:b,redirect:'manual',signal:s.ctrl.signal},s.url);if(s.ab)return;s.st=Number(rr.status)||0;s.stt=String(rr.statusText||'');s.rh=rawPairs(rr);s.rs=2;ev(x,'readystatechange');var bytes=await rr.arrayBuffer();if(s.ab)return;if(s.rt==='arraybuffer'){s.res=bytes;s.txt='';}else if(s.rt==='blob'){s.res=new Blob([bytes],{type:hval(s,'content-type')||'application/octet-stream'});s.txt='';}else if(s.rt==='json'){var jt=new TextDecoder().decode(bytes);s.txt='';try{s.res=jt?JSON.parse(jt):null;}catch(e){s.res=null;}}else{s.txt=new TextDecoder().decode(bytes);s.res=s.txt;}s.rs=3;ev(x,'readystatechange');s.rs=4;ev(x,'readystatechange');ev(x,'load');ev(x,'loadend');}catch(e){if(s.ab)return;try{if(typeof window.__gdWispXhrProxyFallback==='function'){var fallbackResponse=await window.__gdWispXhrProxyFallback(s.url,{method:s.m,headers:Object.fromEntries(s.h),body:b,redirect:'manual'},s.url);if(s.ab)return;s.st=Number(fallbackResponse.status)||0;s.stt=String(fallbackResponse.statusText||'');s.rh=rawPairs(fallbackResponse);s.rs=2;ev(x,'readystatechange');var fallbackBytes=await fallbackResponse.arrayBuffer();if(s.ab)return;if(s.rt==='arraybuffer'){s.res=fallbackBytes;s.txt='';}else if(s.rt==='blob'){s.res=new Blob([fallbackBytes],{type:hval(s,'content-type')||'application/octet-stream'});s.txt='';}else if(s.rt==='json'){var fallbackText=new TextDecoder().decode(fallbackBytes);s.txt='';try{s.res=fallbackText?JSON.parse(fallbackText):null;}catch(err){s.res=null;}}else{s.txt=new TextDecoder().decode(fallbackBytes);s.res=s.txt;}s.rs=3;ev(x,'readystatechange');s.rs=4;ev(x,'readystatechange');ev(x,'load');ev(x,'loadend');return;}var targetLower=String(s.url||'').toLowerCase();var gdServer=/^https?:\/\/(?:[^/]+\.)?(?:boomlings\.com|robtopgames\.org)(?:\/|$)/i.test(s.url||'');if(gdServer){s.st=500;s.stt='';s.rh=[['content-type','text/plain']];s.rs=2;ev(x,'readystatechange');s.txt='-1';s.res=(s.rt==='arraybuffer')?new TextEncoder().encode('-1').buffer:(s.rt==='blob'?new Blob(['-1'],{type:'text/plain'}):(s.rt==='json'?-1:'-1'));s.rs=3;ev(x,'readystatechange');s.rs=4;ev(x,'readystatechange');ev(x,'load');ev(x,'loadend');if(wispDebug())wispDiag('[gd-wisp] terminal -1 reply after exhausted transport:',s.url,e);return;}nativeOpen.apply(x,s.args);x.responseType=s.rt;for(var i=0;i<s.h.length;i++)nativeSet.call(x,s.h[i][0],s.h[i][1]);nativeSend.call(x,b);}catch(f){s.rs=4;ev(x,'readystatechange');ev(x,'error');ev(x,'loadend');if(wispDebug())wispDiag('[gd-wisp] XHR failed:',s.url,e);}} }
function wopen(m,url,async,user,password){if(async===false||typeof url!=='string'||!eligible(url)){this.__gdWispXhrState=null;return nativeOpen.apply(this,arguments);}var s={m:String(m||'GET').toUpperCase(),url:String(url),args:Array.prototype.slice.call(arguments),rs:1,st:0,stt:'',rt:'',txt:'',res:null,h:[],rh:[],sent:false,ab:false,ctrl:new AbortController()};this.__gdWispXhrState=s;install(this,s);ev(this,'readystatechange');}
function wsend(b){var s=this.__gdWispXhrState;if(!s)return nativeSend.apply(this,arguments);s.sent=true;if(b instanceof URLSearchParams){b=b.toString();if(!s.h.some(function(p){return p[0].toLowerCase()==='content-type';}))s.h.push(['Content-Type','application/x-www-form-urlencoded;charset=UTF-8']);}ev(this,'loadstart');finish(this,s,b);}
window.__gdWispEligible=eligible;
window.__gdWispFetch=doFetch;
window.__gdWispInit=getClient;
window.__gdWispWispURL=WISP;
window.__gdWispOpen=wopen;
window.__gdWispSend=wsend;
window.__gdWispPool=WISP_POOL.slice();
XMLHttpRequest.prototype.open=wopen;
XMLHttpRequest.prototype.setRequestHeader=function(n,v){var s=this.__gdWispXhrState;if(!s)return nativeSet.apply(this,arguments);s.h.push([String(n),String(v)]);};
XMLHttpRequest.prototype.getResponseHeader=function(n){var s=this.__gdWispXhrState;if(!s)return nativeGet.apply(this,arguments);return s.rs<2?null:hval(s,n);};
XMLHttpRequest.prototype.getAllResponseHeaders=function(){var s=this.__gdWispXhrState;if(!s)return nativeAll.apply(this,arguments);return s.rs<2?'':hall(s);};
XMLHttpRequest.prototype.abort=function(){var s=this.__gdWispXhrState;if(!s)return nativeAbort.apply(this,arguments);s.ab=true;try{s.ctrl.abort();}catch(e){}s.rs=0;ev(this,'abort');ev(this,'loadend');};
XMLHttpRequest.prototype.send=wsend;
window.__gdOnlineTransport='cyberacademy-libcurl-wisp-pool-v1';
})();

window.__gdScramjetOff=/[?&]noscramjet(=|&|$)/.test(location.search);
window.__gdProxyFallbackBases=["https://gdwasmproxy.sutinognic.workers.dev/proxy.php?url=","https://boomlings.1783206-8bb.workers.dev/?url=","https://boomlings.ivan-makarov12341.workers.dev/?url=","https://boomlings.c22622395.workers.dev/?url="];
window.__gdProxyBases=(function(){var d=["https://boomlings.hostless.app/?url=","https://boomlings-navy.vercel.app/?url=","https://boomlings.ale7208.workers.dev/?url=","https://boomlings.ale728.workers.dev/?url=","https://boomlings.ale720.workers.dev/?url="].concat(window.__gdProxyFallbackBases);try{var q=new URLSearchParams(location.search).get("proxy");if(q&&d.indexOf(q)>=0){try{localStorage.setItem("gdProxyBase",q);}catch(e){}}var s=localStorage.getItem("gdProxyBase");if(s&&d.indexOf(s)<0){try{localStorage.removeItem("gdProxyBase");}catch(e){}}}catch(e){}return d;})();
window.__gdProxyBase=window.__gdProxyBases[0];
window.__gdAccountProxyBases=["https://boomlings.hostless.app/?url=","https://boomlings-navy.vercel.app/?url=","https://boomlings.ale7208.workers.dev/?url=","https://boomlings.ale728.workers.dev/?url=","https://boomlings.ale720.workers.dev/?url="];
window.__gdProxyPass=["googletagmanager","cloudflareinsights","jsdelivr","raw.githubusercontent.com","gstatic","googleapis","corsfix","corsproxy","allorigins","workers.dev","google-analytics","analytics.google","doubleclick"];
window.__gdRawFallbackState={jsdelivrFailures:0,preferRaw:false};
function __gdToRawUrl(u){try{var url=new URL(u,document.baseURI);if(url.hostname==='cdn.jsdelivr.net'&&url.pathname.startsWith('/gh/Ale7208/geometry-dash-wasm/')){var path=url.pathname.slice('/gh/Ale7208/geometry-dash-wasm/'.length);return 'https://raw.githubusercontent.com/Ale7208/geometry-dash-wasm/main/'+path;}}catch(e){}return null;}
function __gdIsRetryableResponse(r){if(!r)return true;var st=r.status;return st===0||st===403||st===404||st===429||(st>=500&&st<600);}
async function __gdFetchWithRawFallback(originalUrl,init,attemptedRaw){var rawUrl=__gdToRawUrl(originalUrl);var state=window.__gdRawFallbackState;var useRawFirst=state.preferRaw&&rawUrl;var lastErr=null;var jsdFailed=false;if(useRawFirst&&!attemptedRaw){try{var r=await fetch(rawUrl,init);if(r.ok)return r;attemptedRaw=true;lastErr=null;}catch(e){if(e&&e.name==='AbortError')throw e;lastErr=e;attemptedRaw=true;}}try{var r=await fetch(originalUrl,init);if(r.ok){state.jsdelivrFailures=0;state.preferRaw=false;return r;}jsdFailed=true;lastErr=null;}catch(e){if(e&&e.name==='AbortError')throw e;jsdFailed=true;lastErr=e;}var retryable=lastErr!==null||__gdIsRetryableResponse(r)||!r.body;if(retryable&&rawUrl&&!attemptedRaw){var rawName=originalUrl;try{rawName=originalUrl.split('/').pop();}catch(e){}gdLogSafe('retrying from raw github user content: '+rawName);try{var r2=await fetch(rawUrl,init);if(r2.ok){if(jsdFailed){state.jsdelivrFailures++;if(state.jsdelivrFailures>=3)state.preferRaw=true;}return r2;}state.jsdelivrFailures++;if(state.jsdelivrFailures>=3)state.preferRaw=true;lastErr=null;}catch(e){if(e&&e.name==='AbortError')throw e;state.jsdelivrFailures++;if(state.jsdelivrFailures>=3)state.preferRaw=true;lastErr=e;}}else if(!retryable){state.jsdelivrFailures=0;state.preferRaw=false;}else{state.jsdelivrFailures++;if(state.jsdelivrFailures>=3)state.preferRaw=true;}if(lastErr)throw lastErr;return r;}
window.__gdProxyTarget=function(u){var k="/__proxy?url=";if(typeof u!=="string")return null;for(var b=0;b<window.__gdProxyBases.length;b++)if(u.indexOf(window.__gdProxyBases[b])===0)return null;var i=u.indexOf(k);if(i>=0){if(i>0){try{var o=new URL(u.slice(0,i)).origin;if(o!==location.origin&&o!==new URL(document.baseURI).origin)return null;}catch(e){return null;}}var s=u.slice(i+k.length);try{return decodeURIComponent(s);}catch(e){return s;}}if(/^https?:\/\//i.test(u)){try{var w=new URL(u);if(w.origin===location.origin)return null;for(var p=0;p<window.__gdProxyPass.length;p++)if(w.hostname.indexOf(window.__gdProxyPass[p])>=0)return null;return u;}catch(e){return null;}}return null;};
window.__gdProxyBuild=function(base,target){if(base.indexOf("corsfix")>=0)return base+target;return base+encodeURIComponent(target);};
(function(){
var nativeFetch=window.fetch.bind(window);
window.__gdNativeFetch=nativeFetch;
var nativeSetRequestHeader=XMLHttpRequest.prototype.setRequestHeader;
var workerCooldowns={};
var nextAccountProxy=0;
function retryable(st){return st===400||st===401||st===403||st===429||st===503;}
function secret(init){try{var b=init&&init.body;if(!b)return false;var t=typeof b==="string"?b:new TextDecoder().decode(b);return /(^|&)(gjp2?|password)=/.test(t);}catch(e){return false;}}
function accountRequest(target,method){return String(method).toUpperCase()==="POST"&&/GJAccount/i.test(target);}
function accountDebugEnabled(){return /[?&]debug(=|&|$)/.test(location.search);}
function accountDebug(base,response){if(!accountDebugEnabled())return;var worker;try{worker=new URL(base).hostname;}catch(e){worker=base;}console.log("[login] Worker: "+worker+" Response: "+response);}
function responseValue(response){return response.clone().text().then(function(text){return text;},function(){return "<response unavailable>";});}
function accountFetch(input,init,target){var first=nextAccountProxy;nextAccountProxy=(nextAccountProxy+1)%window.__gdAccountProxyBases.length;var template=typeof Request!=="undefined"&&input instanceof Request?input.clone():null;function tryWorker(offset){var base=window.__gdAccountProxyBases[(first+offset)%window.__gdAccountProxyBases.length],url=window.__gdProxyBuild(base,target),out=typeof input==="string"?url:(template?new Request(url,template.clone()):url);return nativeFetch(out,init).then(function(response){if(!accountDebugEnabled()){if(response.status>=200&&response.status<300||offset+1>=window.__gdAccountProxyBases.length)return response;return tryWorker(offset+1);}return responseValue(response).then(function(text){accountDebug(base,text);if(response.status>=200&&response.status<300||offset+1>=window.__gdAccountProxyBases.length)return response;return tryWorker(offset+1);});},function(error){accountDebug(base,"<network error>");if(offset+1<window.__gdAccountProxyBases.length)return tryWorker(offset+1);throw error;});}return tryWorker(0);}
function scoreUpdate(target,method){return String(method).toUpperCase()==="POST"&&/\/database\/updateGJUserScore22\.php(?:[?#]|$)/i.test(target);}
function scoreParams(body){if(typeof body==="string")return new URLSearchParams(body);if(typeof URLSearchParams!=="undefined"&&body instanceof URLSearchParams)return body;if(typeof FormData!=="undefined"&&body instanceof FormData)return body;if(typeof ArrayBuffer!=="undefined"&&body instanceof ArrayBuffer)return new URLSearchParams(new TextDecoder().decode(body));if(typeof ArrayBuffer!=="undefined"&&ArrayBuffer.isView(body))return new URLSearchParams(new TextDecoder().decode(body));return null;}
function missingScoreSession(body){if(body==null)return true;var params=scoreParams(body);if(!params)return false;return !String(params.get("accountID")||"").trim()||!String(params.get("gjp2")||"").trim();}
function fetchMissingScoreSession(input,init){if(init&&init.body!==undefined)return Promise.resolve(missingScoreSession(init.body));if(typeof Request!=="undefined"&&input instanceof Request){if(!input.body)return Promise.resolve(true);try{return input.clone().text().then(missingScoreSession,function(){return false;});}catch(e){return Promise.resolve(false);}}return Promise.resolve(true);}
function fallbackWorker(base){return window.__gdProxyFallbackBases.some(function(worker){return base.indexOf(worker.split("/?")[0])===0;});}
function coolDown(base){var until=Date.now()+120000;workerCooldowns[base]=until;try{localStorage.setItem("gdProxyCooldown:"+base,String(until));}catch(e){}}
function skipped(base,target){if(fallbackWorker(base)&&target.toLowerCase().indexOf("gjaccount")>=0)return true;var until=workerCooldowns[base]||0;try{until=Math.max(until,Number(localStorage.getItem("gdProxyCooldown:"+base))||0);}catch(e){}if(until<=Date.now()){delete workerCooldowns[base];return false;}workerCooldowns[base]=until;return true;}
function nextProxy(target,idx){for(var i=idx+1;i<window.__gdProxyBases.length;i++)if(!skipped(window.__gdProxyBases[i],target))return i;return -1;}
function cloudflareHtml(res){var type=(res.headers.get("content-type")||"").toLowerCase();if(type.indexOf("html")<0)return Promise.resolve(false);if((res.headers.get("server")||"").toLowerCase().indexOf("cloudflare")>=0||res.headers.get("cf-ray"))return Promise.resolve(true);return res.clone().text().then(function(body){return /cloudflare|cf-error|error\s*1027/i.test(body);});}
function attempt(input,init,target,idx){
if(idx>=0&&secret(init)&&window.__gdProxyBases[idx].indexOf("ale7208.workers.dev")<0)return Promise.reject(new TypeError("login data is only sent through the allowed proxy"));
var base=window.__gdProxyBases[idx];
if(skipped(base,target)){var next=nextProxy(target,idx);return next<0?Promise.reject(new TypeError("no eligible proxy available")):attempt(input,init,target,next);}
var url=window.__gdProxyBuild(base,target);
var out=(typeof input==="string")?url:((typeof Request!=="undefined")?new Request(url,input):url);
function advance(res){var next=nextProxy(target,idx);return next<0?res:attempt(input,init,target,next);}
return nativeFetch(out,init).then(function(res){
if(res.status===429||res.status===1027){coolDown(base);return advance(res);}
return cloudflareHtml(res).then(function(isCloudflare){if(isCloudflare){coolDown(base);return advance(res);}if(retryable(res.status))return advance(res);return res;});
},function(err){var next=nextProxy(target,idx);if(next>=0)return attempt(input,init,target,next);throw err;});
}
window.__gdWispXhrProxyFallback=function(input,init,target){
  target=String(target||input||'');
  var method=String((init&&init.method)||'GET').toUpperCase();
  if(accountRequest(target,method)) return accountFetch(input,init,target);
  if(scoreUpdate(target,method)) return fetchMissingScoreSession(init&&init.body).then(function(missing){
    if(missing) return new Response("1",{status:200,headers:{"Content-Type":"text/plain;charset=UTF-8"}});
    var firstScore=nextProxy(target,-1);
    if(firstScore<0) return Promise.reject(new TypeError("all Geometry Dash proxies are currently unavailable or blocked"));
    return attempt(input,init,target,firstScore);
  });
  var first=nextProxy(target,-1);
  if(first<0) return Promise.reject(new TypeError("all Geometry Dash proxies are currently unavailable or blocked"));
  return attempt(input,init,target,first);
};
window.fetch=function(input,init){var u=(typeof input==="string")?input:(input&&input.url);var target=window.__gdProxyTarget(u);if(target===null)return nativeFetch(input,init);var method=(init&&init.method)||(input&&input.method)||"GET";function send(){var first=nextProxy(target,-1);return first<0?Promise.reject(new TypeError("all Geometry Dash proxies are currently unavailable or blocked")):attempt(input,init,target,first);}if(window.__gdWispEligible&&window.__gdWispEligible(target))return window.__gdWispFetch(input,init,target).catch(function(err){if(window.__gdWispDebug&&window.__gdWispDebug())window.__gdWispDiag('[gd-wisp] fetch failed, using Ale proxy fallback:',err);return send();});if(accountRequest(target,method))return accountFetch(input,init,target);if(scoreUpdate(target,method))return fetchMissingScoreSession(input,init).then(function(missing){return missing?new Response("1",{status:200,headers:{"Content-Type":"text/plain;charset=UTF-8"}}):send();});return send();};
var nativeOpen=window.__gdWispNativeXhrOpen||XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(method,url){this.__gdProxyWorkerBase=null;this.__gdProxyState=null;this.__gdProxyScoreTarget=null;this.__gdAccountState=null;if(typeof url==="string"){var target=window.__gdProxyTarget(url);if(target!==null){if(window.__gdWispEligible&&window.__gdWispEligible(target)){return window.__gdWispOpen.apply(this,arguments);}if(accountRequest(target,method)){var first=nextAccountProxy;nextAccountProxy=(nextAccountProxy+1)%window.__gdAccountProxyBases.length;var args=Array.prototype.slice.call(arguments);this.__gdAccountState={target:target,method:method,openArgs:args,first:first,attempt:0,headers:[],body:null,inFlight:false,suppressLoadEnd:false};args[1]=window.__gdProxyBuild(window.__gdAccountProxyBases[first],target);return nativeOpen.apply(this,args);}if(scoreUpdate(target,method))this.__gdProxyScoreTarget=target;var base=window.__gdProxyBase||window.__gdProxyBases[0],idx=window.__gdProxyBases.indexOf(base);if(idx<0)idx=0;if(skipped(base,target)){var next=nextProxy(target,-1);if(next<0&&url.indexOf("/__proxy?url=")<0)return nativeOpen.apply(this,arguments);if(next>=0){idx=next;base=window.__gdProxyBases[idx];}}var openArgs=Array.prototype.slice.call(arguments);this.__gdProxyState={target:target,method:method,openArgs:openArgs,index:idx,headers:[],body:null,inFlight:false,suppressLoadEnd:false};arguments[1]=window.__gdProxyBuild(base,target);}}return nativeOpen.apply(this,arguments);};
XMLHttpRequest.prototype.setRequestHeader=function(name,value){var ws=this.__gdWispXhrState;if(ws){ws.h.push([String(name),String(value)]);return;}var account=this.__gdAccountState,state=this.__gdProxyState;if(account)account.headers.push([name,value]);else if(state)state.headers.push([name,value]);return nativeSetRequestHeader.apply(this,arguments);};
function localScoreXhr(xhr,target){var state=1;function define(name,get){Object.defineProperty(xhr,name,{configurable:true,get:get});}define("readyState",function(){return state;});define("status",function(){return state>=2?200:0;});define("statusText",function(){return state>=2?"OK":"";});define("responseURL",function(){return state>=2?target:"";});define("responseText",function(){if(xhr.responseType!==""&&xhr.responseType!=="text")throw new DOMException("responseText is unavailable for this responseType","InvalidStateError");return state>=3?"1":"";});define("response",function(){if(state<3)return null;switch(xhr.responseType){case "json":return 1;case "arraybuffer":return new TextEncoder().encode("1").buffer;case "blob":return new Blob(["1"],{type:"text/plain;charset=UTF-8"});case "document":return null;default:return "1";}});xhr.getResponseHeader=function(name){return String(name).toLowerCase()==="content-type"?"text/plain;charset=UTF-8":null;};xhr.getAllResponseHeaders=function(){return "content-type: text/plain;charset=UTF-8\r\n";};xhr.dispatchEvent(new Event("loadstart"));setTimeout(function(){state=2;xhr.dispatchEvent(new Event("readystatechange"));state=3;xhr.dispatchEvent(new Event("readystatechange"));state=4;xhr.dispatchEvent(new Event("readystatechange"));xhr.dispatchEvent(new Event("load"));xhr.dispatchEvent(new Event("loadend"));},0);}
function accountResponseValue(xhr){try{if(xhr.responseType===""||xhr.responseType==="text")return xhr.responseText;var value=xhr.response;return typeof value==="string"?value:JSON.stringify(value);}catch(e){return "<response unavailable>";}}
function retryAccountXhr(xhr,event){var state=xhr.__gdAccountState;if(!state)return false;if(event.type==="loadend"){if(state.suppressLoadEnd){state.suppressLoadEnd=false;event.stopImmediatePropagation();return true;}return false;}if(event.type==="readystatechange"){if(state.inFlight&&state.attempt+1<window.__gdAccountProxyBases.length&&xhr.readyState===4&&!(xhr.status>=200&&xhr.status<300))event.stopImmediatePropagation();return false;}if(!state.inFlight)return false;var base=window.__gdAccountProxyBases[(state.first+state.attempt)%window.__gdAccountProxyBases.length];accountDebug(base,event.type==="load"?accountResponseValue(xhr):"<network error>");if(event.type==="load"&&xhr.status>=200&&xhr.status<300){state.inFlight=false;return false;}if(state.attempt+1>=window.__gdAccountProxyBases.length){state.inFlight=false;return false;}event.stopImmediatePropagation();state.inFlight=false;state.suppressLoadEnd=true;state.attempt++;setTimeout(function(){var nextBase=window.__gdAccountProxyBases[(state.first+state.attempt)%window.__gdAccountProxyBases.length],args=state.openArgs.slice(),timeout=xhr.timeout,withCredentials=xhr.withCredentials,responseType=xhr.responseType;args[1]=window.__gdProxyBuild(nextBase,state.target);nativeOpen.apply(xhr,args);xhr.timeout=timeout;xhr.withCredentials=withCredentials;xhr.responseType=responseType;for(var i=0;i<state.headers.length;i++)nativeSetRequestHeader.call(xhr,state.headers[i][0],state.headers[i][1]);state.inFlight=true;nativeSend.call(xhr,state.body);},0);return true;}
function proxyXhrCloudflare(xhr){var type=(xhr.getResponseHeader("content-type")||"").toLowerCase();if(type.indexOf("html")<0)return false;if((xhr.getResponseHeader("server")||"").toLowerCase().indexOf("cloudflare")>=0||xhr.getResponseHeader("cf-ray"))return true;try{return (xhr.responseType===""||xhr.responseType==="text")&&/cloudflare|cf-error|error\s*1027/i.test(xhr.responseText);}catch(e){return false;}}
function proxyXhrShouldRetry(xhr){return retryable(xhr.status)||xhr.status===1027||proxyXhrCloudflare(xhr);}
function retryProxyXhr(xhr,event){var state=xhr.__gdProxyState;if(!state)return false;if(event.type==="loadend"){if(state.suppressLoadEnd){state.suppressLoadEnd=false;event.stopImmediatePropagation();return true;}return false;}var next=nextProxy(state.target,state.index);if(event.type==="readystatechange"){if(state.inFlight&&next>=0&&xhr.readyState===4&&proxyXhrShouldRetry(xhr))event.stopImmediatePropagation();return false;}if(!state.inFlight)return false;if(event.type==="load"&&!proxyXhrShouldRetry(xhr)){state.inFlight=false;return false;}if(event.type!=="load"&&event.type!=="error"&&event.type!=="timeout")return false;if(xhr.status===429||xhr.status===1027||proxyXhrCloudflare(xhr))coolDown(window.__gdProxyBases[state.index]);if(next<0){state.inFlight=false;return false;}event.stopImmediatePropagation();state.inFlight=false;state.suppressLoadEnd=true;state.index=next;setTimeout(function(){var args=state.openArgs.slice(),timeout=xhr.timeout,withCredentials=xhr.withCredentials,responseType=xhr.responseType;args[1]=window.__gdProxyBuild(window.__gdProxyBases[state.index],state.target);nativeOpen.apply(xhr,args);xhr.timeout=timeout;xhr.withCredentials=withCredentials;xhr.responseType=responseType;for(var i=0;i<state.headers.length;i++)nativeSetRequestHeader.call(xhr,state.headers[i][0],state.headers[i][1]);state.inFlight=true;nativeSend.call(xhr,state.body);},0);return true;}
XMLHttpRequest.prototype.send=function(){if(this.__gdWispXhrState)return window.__gdWispSend.apply(this,arguments);var xhr=this,account=this.__gdAccountState,state=this.__gdProxyState;if(account){account.body=arguments[0];account.inFlight=true;if(!account.listener){account.listener=true;["load","error","timeout","loadend","readystatechange"].forEach(function(type){xhr.addEventListener(type,function(event){retryAccountXhr(xhr,event);},true);});}return nativeSend.apply(this,arguments);}if(this.__gdProxyScoreTarget&&missingScoreSession(arguments[0])){localScoreXhr(this,this.__gdProxyScoreTarget);return;}if(state){state.body=arguments[0];state.inFlight=true;if(!xhr.__gdProxyRetryListener){xhr.__gdProxyRetryListener=true;["load","error","timeout","loadend","readystatechange"].forEach(function(type){xhr.addEventListener(type,function(event){retryProxyXhr(xhr,event);},true);});}}return nativeSend.apply(this,arguments);};
})();


/* gd-dynamic-ng-song-resolver */
(function(){
'use strict';

/*
 * 2.2091 custom-song resolver.
 *
 * The game can request the legacy Newgrounds route:
 *   https://www.newgrounds.com/audio/download/<songID>
 *
 * Modern Geometry Dash song-info responses contain the exact MP3 URL in
 * field 10. The verified browser-safe mirror is ngfiles-proxy.b-cdn.net,
 * which mirrors the audio.ngfiles.com path and returns CORS headers.
 *
 * We therefore prefer the exact song URL learned from the official song-info
 * response, replace only its host, and fetch it with the browser's native
 * fetch implementation (not WISP). The old Newgrounds-page resolver remains
 * as a fallback for cases where the song-info response is unavailable.
 */
if (window.__gdDynamicNgSongResolverInstalled) return;
window.__gdDynamicNgSongResolverInstalled = true;

if (!window.__gdWispFetch || typeof window.__gdWispFetch !== 'function') {
  console.warn('[gd-ng-resolver] WISP transport unavailable; resolver not installed.');
  return;
}

var __gdNgOriginalBeforeSongCapture = window.__gdWispFetch;
var __gdNgWispWithSongCapture = null;
var __gdNgSongInfoLinks = new Map();
var __gdNgSongInfoAt = new Map();
var __gdNgSongNames = new Map();
var __gdNgResolved = new Map();
var __gdNgResolvedAt = new Map();
var __gdNgInflight = new Map();
var __gdNgGeneration = new Map();
var __gdNgCacheTtl = 10 * 60 * 1000;
var __gdNgCacheMax = 128;

function __gdNgPruneCache() {
  var now = Date.now();
  __gdNgSongInfoAt.forEach(function(at, key) {
    if (!at || now - at >= __gdNgCacheTtl) {
      __gdNgSongInfoAt.delete(key);
      __gdNgSongInfoLinks.delete(key);
    }
  });
  __gdNgResolvedAt.forEach(function(at, key) {
    if (!at || now - at >= __gdNgCacheTtl) {
      __gdNgResolvedAt.delete(key);
      __gdNgResolved.delete(key);
    }
  });
  while (__gdNgResolved.size > __gdNgCacheMax) {
    var oldestKey = __gdNgResolved.keys().next().value;
    __gdNgResolved.delete(oldestKey);
    __gdNgResolvedAt.delete(oldestKey);
  }
  while (__gdNgSongInfoLinks.size > __gdNgCacheMax) {
    var oldestInfoKey = __gdNgSongInfoLinks.keys().next().value;
    __gdNgSongInfoLinks.delete(oldestInfoKey);
    __gdNgSongInfoAt.delete(oldestInfoKey);
  }
}

function __gdNgInvalidateResolved(songId) {
  __gdNgResolved.delete(songId);
  __gdNgResolvedAt.delete(songId);
}

function __gdNgInvalidateSongUrl(songId) {
  __gdNgInvalidateResolved(songId);
  __gdNgSongInfoLinks.delete(songId);
  __gdNgSongInfoAt.delete(songId);
}

function __gdNgTimeout(p, ms, label) {
  var timer;
  return Promise.race([
    p,
    new Promise(function(_, reject) {
      timer = setTimeout(function() {
        reject(new Error(label + ' timed out after ' + ms + 'ms'));
      }, ms);
    })
  ]).finally(function() {
    clearTimeout(timer);
  });
}

function __gdNgSongId(url) {
  try {
    var u = new URL(String(url || ''));
    var host = u.hostname.toLowerCase();
    if (host !== 'www.newgrounds.com' && host !== 'newgrounds.com') return null;
    var match = /^\/audio\/download\/(\d{1,12})\/?$/i.exec(u.pathname);
    return match ? match[1] : null;
  } catch (_) {
    return null;
  }
}

function __gdNgNormalizeUrl(raw) {
  var s = String(raw || '');
  s = s
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/gi, '&');
  return s;
}

function __gdNgCleanMp3Url(raw) {
  var s = __gdNgNormalizeUrl(raw).replace(/[\\),\]}>'".]+$/g, '');
  try {
    if (!/^https?:\/\//i.test(s)) s = decodeURIComponent(s);
  } catch (_) {}
  try {
    var u = new URL(s);
    var host = u.hostname.toLowerCase();
    if (host !== 'audio.ngfiles.com' && host !== 'audio-download.ngfiles.com') return null;
    if (!/\.mp3$/i.test(u.pathname)) return null;
    return u.href;
  } catch (_) {
    return null;
  }
}

function __gdNgProxyMp3Url(mp3Url) {
  try {
    var u = new URL(mp3Url);
    var host = u.hostname.toLowerCase();
    if (host === 'audio.ngfiles.com' || host === 'audio-download.ngfiles.com') {
      u.hostname = 'ngfiles-proxy.b-cdn.net';
      return u.href;
    }
  } catch (_) {}
  return mp3Url;
}

function __gdNgStoreSongInfo(text) {
  var raw = String(text || '').trim();
  if (!raw) return;

  /* Standard GD key/value response: 1~|~<songID>~|~...~|~10~|~<mp3>.
     IMPORTANT: field 10 can contain a literal https:// URL. Never use a
     parser that stops on ':' or the MP3 URL will be mistaken for a missing
     field. Split only on the actual GD delimiter instead. */
  var pairs = Object.create(null);
  var fields = raw.split('~|~');
  for (var i = 0; i + 1 < fields.length; i += 2) {
    var key = String(fields[i] || '').trim();
    if (/^\d+$/.test(key)) pairs[key] = fields[i + 1];
  }

  /* Also accept colon-delimited variants used by some webport/API paths. */
  if (!pairs['1'] || !pairs['10']) {
    var c = raw.split(':');
    for (var j = 0; j + 1 < c.length; j += 2) {
      if (/^\d+$/.test(c[j])) pairs[c[j]] = c[j + 1];
    }
  }

  var songId = String(pairs['1'] || '').trim();
  var songName = String(pairs['2'] || '').trim();
  var link = __gdNgCleanMp3Url(pairs['10'] || '');
  if (!/^\d{1,12}$/.test(songId)) return;

  if (songName) __gdNgSongNames.set(songId, songName);
  if (!link) {
    console.log('[gd-ng-resolver] captured song-info metadata for ' + songId + ' without field 10; retaining song name for filename fallback');
    return;
  }

  __gdNgSongInfoLinks.set(songId, link);
  __gdNgSongInfoAt.set(songId, Date.now());
  console.log('[gd-ng-resolver] captured song-info MP3 for ' + songId + ' -> ' + link);
}

/* Capture exact field-10 MP3 URLs from the game's existing song-info traffic. */
__gdNgWispWithSongCapture = async function(input, init, target) {
  var response = await __gdNgOriginalBeforeSongCapture.apply(this, arguments);
  var rawTarget = String(
    target ||
    (typeof input === 'string' ? input : (input && input.url)) ||
    ''
  );

  if (/\/database\/getGJSongInfo\.php(?:[?#]|$)/i.test(rawTarget)) {
    try {
      response.clone().text().then(__gdNgStoreSongInfo).catch(function(){});
    } catch (_) {}
  }

  return response;
};
window.__gdWispFetch = __gdNgWispWithSongCapture;

/* Capture song-info responses that arrive through the game's XHR path too.
   The WISP XHR implementation does not pass these responses through
   window.__gdWispFetch, so fetch-only capture can miss valid song links. */
(function installSongInfoXhrCapture(){
  if (XMLHttpRequest.prototype.__gdNgSongInfoCaptureV4) return;
  var currentSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function(){
    var xhr = this;
    try {
      var state = xhr.__gdWispXhrState;
      var target = String((state && state.url) || xhr.responseURL || '');
      if (/\/database\/getGJSongInfo\.php(?:[?#]|$)/i.test(target) && !xhr.__gdNgSongInfoCaptureAttached) {
        xhr.__gdNgSongInfoCaptureAttached = true;
        xhr.addEventListener('load', function(){
          try {
            var body = '';
            if (xhr.responseType === '' || xhr.responseType === 'text') body = xhr.responseText || '';
            else if (xhr.responseType === 'arraybuffer' && xhr.response) body = new TextDecoder().decode(xhr.response);
            if (body) __gdNgStoreSongInfo(body);
          } catch (_) {}
        }, true);
      }
    } catch (_) {}
    return currentSend.apply(this, arguments);
  };
  try { Object.defineProperty(XMLHttpRequest.prototype, '__gdNgSongInfoCaptureV4', {value:true, configurable:true}); } catch (_) {}
})();

async function __gdNgGetSongInfoLink(songId) {
  __gdNgPruneCache();
  var cached = __gdNgSongInfoLinks.get(songId);
  var cachedAt = __gdNgSongInfoAt.get(songId) || 0;
  if (cached && cachedAt && Date.now() - cachedAt < __gdNgCacheTtl) return cached;
  if (cached) {
    __gdNgSongInfoLinks.delete(songId);
    __gdNgSongInfoAt.delete(songId);
  }

  var body = 'secret=Wmfd2893gb&songID=' + encodeURIComponent(String(songId)) + '&gameVersion=22&binaryVersion=51&dvs=3';
  var response = await __gdNgOriginalBeforeSongCapture(
    'https://www.boomlings.com/database/getGJSongInfo.php',
    {
      method:'POST',
      headers:{
        'Accept':'text/plain,*/*',
        'Content-Type':'application/x-www-form-urlencoded',
        'User-Agent':' '
      },
      body:body,
      redirect:'manual'
    },
    'https://www.boomlings.com/database/getGJSongInfo.php'
  );

  if (!response || Number(response.status) < 200 || Number(response.status) >= 300) {
    throw new Error('song-info API returned HTTP ' + String(response && response.status || 0));
  }

  var text = '';
  try { text = await response.text(); } catch (_) {}
  __gdNgStoreSongInfo(text);
  return {
    link: __gdNgSongInfoLinks.get(songId) || null,
    name: __gdNgSongNames.get(songId) || null
  };
}

/* Newgrounds has a documented filename/path pattern for audio IDs >= 469775:
   audio.ngfiles.com/(ID rounded down to the nearest 1000)/
   (ID)_(sanitized song name).mp3
   Reconstruct only from the official song-info name; never invent a name. */
function __gdNgBuildPatternMp3Url(songId, songName) {
  var idNum = Number(songId);
  var name = String(songName || '').trim();
  if (!Number.isSafeInteger(idNum) || idNum < 469775 || !name) return null;

  name = name
    .replace(/ /g, '-')
    .replace(/&/g, 'amp')
    .replace(/</g, 'lt')
    .replace(/>/g, 'gt')
    .replace(/"/g, 'quot')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 26);
  if (!name) return null;

  var bucket = String(idNum - (idNum % 1000));
  return 'https://audio.ngfiles.com/' + bucket + '/' + String(idNum) + '_' + name + '.mp3';
}

function __gdNgExtractMp3(html, songId) {
  var text = __gdNgNormalizeUrl(html);
  var re = /https?:\/\/(?:audio|audio-download)\.ngfiles\.com\/[^\s"'<>\\]+?\.mp3(?:\?[^\s"'<>\\]*)?/gi;
  var matches = [];
  var match;
  while ((match = re.exec(text))) {
    var url = __gdNgCleanMp3Url(match[0]);
    if (url) matches.push(url);
  }

  var unique = [];
  var seen = Object.create(null);
  for (var i = 0; i < matches.length; i++) {
    var u = matches[i];
    if (!seen[u]) {
      seen[u] = true;
      unique.push(u);
    }
  }

  if (!unique.length) return null;

  for (var j = 0; j < unique.length; j++) {
    try {
      var p = new URL(unique[j]).pathname;
      if (new RegExp('(?:^|/)' + songId + '_', 'i').test(p)) return unique[j];
      if (new RegExp('(?:^|/)' + songId + '\\.', 'i').test(p)) return unique[j];
    } catch (_) {}
  }

  return unique[0];
}

async function __gdNgResolveSong(songId, forceRefresh) {
  __gdNgPruneCache();

  if (forceRefresh) {
    __gdNgInvalidateResolved(songId);
    __gdNgSongInfoLinks.delete(songId);
    __gdNgSongInfoAt.delete(songId);
  }

  var cached = __gdNgResolved.get(songId);
  var cachedAt = __gdNgResolvedAt.get(songId) || 0;
  if (!forceRefresh && cached && cachedAt && Date.now() - cachedAt < __gdNgCacheTtl) {
    return cached;
  }
  if (cached) __gdNgInvalidateResolved(songId);

  if (!forceRefresh && __gdNgInflight.has(songId)) return __gdNgInflight.get(songId);

  var generation = (__gdNgGeneration.get(songId) || 0) + 1;
  __gdNgGeneration.set(songId, generation);

  var promise = (async function() {
    var known = __gdNgSongInfoLinks.get(songId);
    var songName = __gdNgSongNames.get(songId) || null;

    if (!known) {
      /* Do not scrape /audio/listen/<id> through the shared WISP transport.
         The exact song URL is exposed by the official Geometry Dash song API
         (field 10) when available. If field 10 is absent but field 2 contains
         the official song name, use the documented Newgrounds filename pattern
         for IDs >= 469775 as a deterministic fallback. */
      var info = await __gdNgGetSongInfoLink(songId);
      if (info && typeof info === 'object') {
        known = info.link || null;
        songName = info.name || songName;
      } else if (info) {
        known = info;
      }
    }

    if (!known) {
      known = __gdNgBuildPatternMp3Url(songId, songName);
      if (known) {
        console.log('[gd-ng-resolver] reconstructed Newgrounds MP3 for ' + songId + ' from official song name: ' + known);
      }
    }

    if (!known) {
      throw new Error('official song-info response did not provide field 10 or a usable song name for song ' + songId);
    }

    var proxied = __gdNgProxyMp3Url(known);
    console.log('[gd-ng-resolver] song ' + songId + ' -> ' + proxied);
    if (__gdNgGeneration.get(songId) === generation) {
      __gdNgResolved.set(songId, proxied);
      __gdNgResolvedAt.set(songId, Date.now());
      __gdNgPruneCache();
    }
    return proxied;
  })().finally(function() {
    if (__gdNgInflight.get(songId) === promise) {
      __gdNgInflight.delete(songId);
      if (__gdNgGeneration.get(songId) === generation) __gdNgGeneration.delete(songId);
    }
  });

  __gdNgInflight.set(songId, promise);
  return promise;
}

function __gdNgBuildReplacementInput(input, url) {
  if (typeof input === 'string') return url;
  if (typeof Request !== 'undefined' && input instanceof Request) {
    try { return new Request(url, input); }
    catch (_) { return url; }
  }
  return url;
}

window.__gdResolveNgSongUrl = __gdNgResolveSong;
window.__gdNgResolvedSongUrls = __gdNgResolved;
window.__gdNgSongInfoLinks = __gdNgSongInfoLinks;
window.__gdNgSongNames = __gdNgSongNames;

/* Direct browser-native fetch is the key transport fix. WISP stays intact for
   all unrelated traffic, but Newgrounds song MP3s no longer go through its
   broken TLS path. */
window.__gdWispFetch = async function(input, init, target) {
  var raw = String(
    target ||
    (typeof input === 'string' ? input : (input && input.url)) ||
    ''
  );

  var songId = __gdNgSongId(raw);
  if (!songId) {
    return __gdNgWispWithSongCapture.apply(this, arguments);
  }

  var method = String(
    (init && init.method) ||
    (input && input.method) ||
    'GET'
  ).toUpperCase();

  if (method !== 'GET' && method !== 'HEAD') {
    return __gdNgWispWithSongCapture.apply(this, arguments);
  }

  try {
    var mp3Url = await __gdNgResolveSong(songId);
    var nativeFetch = window.__gdNativeFetch;
    if (typeof nativeFetch !== 'function') throw new Error('native browser fetch bridge unavailable');

    var replacementInput = __gdNgBuildReplacementInput(input, mp3Url);
    console.log('[gd-ng-resolver] native-proxy download for song ' + songId + ' -> ' + mp3Url);

    /* Never pass the game's AbortSignal into the actual MP3 transport.
       Downloads must be isolated from the shared WISP session. */
    var cleanHeaders = new Headers();
    try {
      if (init && init.headers) {
        var ih = new Headers(init.headers);
        ih.forEach(function(v, k) { cleanHeaders.set(k, v); });
      } else if (input && input.headers) {
        var qh = new Headers(input.headers);
        qh.forEach(function(v, k) { cleanHeaders.set(k, v); });
      }
    } catch (_) {}

    var songController = new AbortController();
    var songTimer = setTimeout(function() {
      try { songController.abort(); } catch (_) {}
    }, 60000);
    try {
      var firstResponse = null;
      var firstError = null;

      try {
        firstResponse = await nativeFetch(mp3Url, {
          method: method,
          headers: cleanHeaders,
          signal: songController.signal
        });
      } catch (error) {
        if (init && init.signal && init.signal.aborted) throw error;
        firstError = error;
      }

      if (!firstError && firstResponse && firstResponse.status !== 403 && firstResponse.status !== 404) {
        return firstResponse;
      }

      var firstStatus = firstResponse ? Number(firstResponse.status) || 0 : 0;
      console.warn(
        '[gd-ng-resolver] resolved MP3 failed for song ' + songId +
        (firstError ? ': ' + firstError.message : ' with HTTP ' + firstStatus) +
        '; refreshing once.'
      );

      __gdNgInvalidateSongUrl(songId);
      mp3Url = await __gdNgResolveSong(songId, true);

      firstResponse = await nativeFetch(mp3Url, {
        method: method,
        headers: cleanHeaders,
        signal: songController.signal
      });

      if (!firstResponse || firstResponse.status >= 400) {
        throw new Error(
          'Refreshed Newgrounds MP3 returned HTTP ' +
          String(firstResponse && firstResponse.status || 0)
        );
      }

      return firstResponse;
    } finally {
      clearTimeout(songTimer);
    }
  } catch (error) {
    /* Do not fall back into the known-broken Newgrounds/WISP transport.  A
       failed song must never poison the shared WISP session used by online
       features. */
    if (wispDebug()) wispDiag('[gd-ng-resolver] native-proxy download failed for song ' + songId + '; WISP fallback intentionally disabled:', error);
    throw error;
  }
};

console.log('[gd-ng-resolver] native NGFiles proxy song resolver v6 installed');
})();
