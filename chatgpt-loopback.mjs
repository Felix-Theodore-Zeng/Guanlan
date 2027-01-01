import {randomUUID} from 'node:crypto';
import http from 'node:http';
/** OAuth is completed by the user's system browser. Only loopback can reach the
 * HTTP listener. Manual completion is scoped to the initiating panel and state. */
export function createChatGPTLoopback(){
 let server=null,attempt=null,url='',deadline;
 const expire=()=>{clearTimeout(deadline);deadline=null;};
 async function close(){expire();const old=server;server=null;attempt=null;url='';if(old){old.closeAllConnections();await new Promise(resolve=>old.close(resolve));}}
 return {
  get authorizationURL(){return url;},get callbackPort(){return server?.address()?.port||null;},
  async oauthListen({state}){
   await close();if(!/^[A-Za-z0-9_-]{30,100}$/.test(state))throw Error('授权状态无效');
   const current={state,callback:null,manualId:randomUUID(),expires:Date.now()+600000};attempt=current;
   server=http.createServer((req,res)=>{const parsed=new URL(req.url,'http://127.0.0.1');res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');
    if(req.headers.host!==new URL(current.redirectUri).host||req.method!=='GET'||parsed.pathname!=='/auth/callback'||parsed.searchParams.getAll('state').length!==1||parsed.searchParams.get('state')!==current.state||attempt!==current||current.callback){res.writeHead(400);res.end('Invalid or expired callback');return;}
    current.callback=current.redirectUri+parsed.search;res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<p>授权已返回，请回到观澜。</p>');
   });
   await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
   current.redirectUri=`http://127.0.0.1:${server.address().port}/auth/callback`;deadline=setTimeout(()=>void close(),600000);deadline.unref();return {redirectUri:current.redirectUri};
  },
  get manualId(){return attempt?.manualId;},
  // Accept only the pending request's fields. Never fetch a pasted URL.
  acceptManual({manualId,state,code,clientId}={}){
   const a=attempt;
   if(!a || !a.redirectUri || a.callback || Date.now()>=a.expires ||
      a.manualId!==manualId || a.state!==state || !url) return false;
   const expected=new URL(url).searchParams.get('client_id');
   if(typeof code!=='string'||!code||code.length>8192||/[\s\x00-\x1f]/.test(code))return false;
   if(clientId!==undefined && (typeof clientId!=='string'||!/^[A-Za-z0-9._-]{1,256}$/.test(clientId)))return false;
   if(expected==='dynamic_agent_client'?(!clientId||clientId===expected):(clientId!==undefined&&clientId!==expected))return false;
   const query=new URLSearchParams({state,code});
   if(clientId)query.set('client_id',clientId);
   a.callback=a.redirectUri+'?'+query;
   return true;
  },
  async openExternal({url:target}){if(new URL(target).origin!=='https://auth.openai.com')throw Error('不是官方授权地址');url=target;},
  async oauthState({state}){if(!attempt||attempt.state!==state)return {state:'expired'};return attempt.callback?{state:'complete',callback:attempt.callback}:{state:'pending'};},
  oauthClose:close,
 };
}
