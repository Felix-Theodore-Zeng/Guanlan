import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Readable} from 'node:stream';
import {createAIService} from '../ai-service.mjs';

async function example(t,fetcher=async()=>{throw Error('unexpected network')}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'gl-return-'));
 const storagePath=path.join(dir,'ai.json');
 let service=createAIService({storagePath,fetcher});
 t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true});});
 async function call(route,body,headers={}){
  const req=Readable.from(body?[JSON.stringify(body)]:[]);
  req.method=body?'POST':'GET';req.headers={host:'127.0.0.1:4174','content-type':'application/json',...headers};
  let status,value;const res={writeHead(n){status=n},end(s){value=JSON.parse(s)}};
  await service.handle(req,res,new URL('/api/ai/'+route,'http://127.0.0.1:4174'));
  return {status,...value};
 }
 async function start(){
  const {login}=await call('login',{provider:'chatgpt'});
  const params=new URL(login.url).searchParams;
  const body={state:params.get('state'),manualId:login.manualId,code:'demo-once',clientId:'oaiapp_demo'};
  return {body,params};
 }
 return {start,call,async reload(){await service.close();service=createAIService({storagePath,fetcher})}};
}
test('manual callback stays scoped to one login and follows cancellation',async t=>{
 const {start,call}=await example(t);const a=await start();
 const cb='login/callback';assert.equal((await call(cb)).status,404);
 for(const wrong of [{state:'unrelated'},{manualId:'another window'},{code:''},{clientId:'dynamic_agent_client'},{clientId:null}]){
  const reply=await call(cb,{...a.body,...wrong});assert.equal(reply.status,400);assert.ok(!JSON.stringify(reply).includes(a.body.code));
 }
 assert.equal((await call(cb,a.body,{origin:'https://elsewhere.invalid'})).status,403);
 assert.equal((await call(cb,a.body,{'content-type':'text/plain'})).status,415);
 assert.equal((await call('login/status')).login.pending,true);
 await call('login/cancel',{});assert.equal((await call(cb,a.body)).status,400);
 const b=await start();assert.equal((await call(cb,a.body)).status,400);
 assert.deepEqual(await call(cb,b.body),{status:200,ok:true});assert.equal((await call(cb,b.body)).status,400);
 await call('login/cancel',{});
});
test('manual completion exchanges once, validates identity, loads models, persists and reuses registration',async t=>{
 const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'test'};
 let nonce,redirect,count=0;
 const fetcher=async(url,o)=>{
  if(url.endsWith('/oauth/token')){
   ++count;const sent=new URLSearchParams(o.body);assert.equal(sent.get('redirect_uri'),redirect);assert.ok(sent.get('code_verifier'));assert.equal(sent.get('client_id'),'oaiapp_demo');
   const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
   const data=enc({alg:'RS256',kid:'test'})+'.'+enc({iss:'https://auth.openai.com',aud:'oaiapp_demo',sub:'demo',nonce,exp:Date.now()/1000+600});
   const sig=Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(data))).toString('base64url');
   return Response.json({access_token:'demo-only',token_type:'bearer',expires_in:3600,scope:'chatgpt.tokens.use.direct',id_token:data+'.'+sig});
  }
  if(url.endsWith('/models'))return Response.json({models:[{slug:'demo',visibility:'list'}]});
  return Response.json(url.endsWith('openid-configuration')?{issuer:'https://auth.openai.com',jwks_uri:'https://auth.openai.com/jwks'}:{keys:[jwk]});
 };
 const {start,call,reload}=await example(t,fetcher);
 for(let i=0;i<2;i++){
  const {body,params}=await start();nonce=params.get('nonce');redirect=params.get('redirect_uri');
  if(i){assert.equal(params.get('client_id'),'oaiapp_demo');delete body.clientId;}
  assert.equal((await call('login/callback',body)).status,200);
  const results=await Promise.all([call('login/status'),call('login/status')]);
  assert.ok(results.every(r=>r.login.sharing));assert.equal(count,i+1);
  assert.equal((await call('login/callback',body)).status,400);
  await reload();assert.equal((await call('models/chatgpt')).models[0].id,'demo');
 }
});
