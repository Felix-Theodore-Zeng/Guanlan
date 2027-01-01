import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createAccountManager} from '../account-manager.mjs';
import {selectServerKdf} from '../server-kdf.mjs';
import {createAccount,credentialKey,unlockAccount,recoverAccount} from '../prototype/account-crypto.js';

const password='compatibility-synthetic-case';
const native = {skip: typeof crypto.argon2 !== 'function' && 'runtime without native Argon2'};
async function select(){
  const f=await selectServerKdf({enabled:true});
  assert.equal(typeof f,'function');
  return f;
}
async function fixture(t,opts){
  const directory=await mkdtemp(path.join(os.tmpdir(),'gl-derive-'));
  const mgr=await createAccountManager({directory,startWorker:false,...opts});
  t.after(async()=>{await mgr.close();await rm(directory,{recursive:true,force:true});});
  return mgr;
}

test('native self-test selects the portable path before login on disabled, absent, incorrect or failing implementations',async()=>{
  const warnings=[];
  const warn=s=>warnings.push(s);
  assert.equal(await selectServerKdf({enabled:false,warn}),undefined);
  for(const argon2 of [null,()=>{throw Error('sensitive')},(a,p,cb)=>cb(Error('sensitive')),(a,p,cb)=>cb(null,Buffer.alloc(32))]){
    assert.equal(await selectServerKdf({enabled:true,argon2,warn}),undefined);
  }
  assert.equal(warnings.length,4);
  assert.ok(!warnings.join('').includes('sensitive'));
});

test('legacy and native password bytes agree at length boundaries, non-ASCII, whitespace and NUL',native,async()=>{
  const derive=await select();
  for(const name of ['Alice.Example','  Ｔest_User-01 ']){
    for(const p of ['x'.repeat(14),'y'.repeat(256),'中文密码🌏'+password,'e\u0301é\0'+password,' '.repeat(18),password]){
      const a=await credentialKey(name,p);
      const b=await credentialKey(name,p,derive);
      assert.ok(crypto.timingSafeEqual(a,b));
    }
  }
  for(const p of ['x'.repeat(13),'x'.repeat(257)])await assert.rejects(credentialKey('test',p,derive));
});

test('existing accounts, recovery and authentication errors interoperate in both directions',native,async()=>{
  const nativeDerive=await select();
  for(const [write,read] of [[undefined,nativeDerive],[nativeDerive,undefined]]){
    const v=await createAccount('legacy-user',password,write);
    const u=await unlockAccount(v.descriptor,password,read);
    const r=await recoverAccount(v.descriptor,v.recoveryKey);
    assert.ok(crypto.timingSafeEqual(v.dataKey,u.dataKey));
    assert.ok(crypto.timingSafeEqual(v.master,r.master));
    await assert.rejects(unlockAccount(v.descriptor,password+'!',read));
    const broken=structuredClone(v.descriptor);
    broken.password.ciphertext=broken.recovery.ciphertext;
    await assert.rejects(unlockAccount(broken,password,read));
  }
});

test('native login failure is never retried with another implementation and buffers are cleared',native,async t=>{
  let failing=false,calls=0,message,previous;
  const derive=await selectServerKdf({enabled:true,argon2(a,p,callback){
    calls++;message=p.message;
    if(failing)return callback(Error('sensitive'));
    crypto.argon2(a,p,(err,buf)=>{previous=buf;callback(err,buf);});
  }});
  assert.ok(derive);
  const mgr=await fixture(t,{derive});
  const v=await mgr.register('local-user',password);
  assert.ok(message.every(n=>!n)&&previous.every(n=>!n));
  await assert.rejects(mgr.login('local-user',password+'!'),/用户名或密码不正确/);
  assert.ok(previous.every(n=>!n));
  failing=true;
  await assert.rejects(mgr.login('local-user',password),/用户名或密码不正确/);
  assert.equal(calls,4);
  assert.ok(message.every(n=>!n));
  assert.ok(mgr.session(v.token));
});

test('abort during derivation never issues a usable session',native,async t=>{
  const controller=new AbortController(),kdf=await select();
  let abort=false,secret;
  const mgr=await fixture(t,{derive:async input=>{
    secret=await kdf(input);
    if(abort)controller.abort();
    return secret;
  }});
  const {token}=await mgr.register('stop-user',password);
  abort=true;
  await assert.rejects(mgr.login('stop-user',password,controller.signal),{name:'AbortError'});
  assert.ok(secret.every(n=>!n));
  assert.ok(mgr.session(token));
});

test('two simultaneous native logins keep accounts isolated and repeated sessions share a runtime',native,async t=>{
  const mgr=await fixture(t,{derive:await select()});
  const a=await mgr.register('alice',password),b=await mgr.register('bob',password);
  const [x,y]=await Promise.all([mgr.login('alice',password),mgr.login('bob',password)]);
  assert.equal(mgr.session(x.token).runtime,mgr.session(a.token).runtime);
  assert.notEqual(mgr.session(y.token).runtime,mgr.session(x.token).runtime);
  await mgr.lock(a.token);await mgr.lock(b.token);
  assert.ok(mgr.session(x.token)&&mgr.session(y.token));
});
