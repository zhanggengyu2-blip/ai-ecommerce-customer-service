import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localSessionMiddleware,localSessionPlugin} from '../localSessionPlugin.ts';

function request(overrides={}) {
 return {url:'/api/auth/local-session',method:'POST',headers:{host:'127.0.0.1:6174',origin:'http://127.0.0.1:6174','x-local-entry':'1','sec-fetch-site':'same-origin'},socket:{remoteAddress:'127.0.0.1'},...overrides};
}
async function invoke(options,req=request()) {
 const response={statusCode:200,headers:{},body:'',setHeader(k,v){this.headers[k]=v;},end(body){this.body=body;}};
 let passed=false;
 await localSessionMiddleware(options)(req,response,()=>{passed=true;});
 return {...response,passed};
}

test('local entry keeps credentials server-side and only returns a session',async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'local-entry-'));const original=globalThis.fetch;
 const accessFile=path.join(directory,'access.json');
 await writeFile(accessFile,JSON.stringify({staff_account:'fixture-agent',staff_password:'fixture-only-password',jwt_secret:'fixture-private-signing-secret'}));
 const calls=[];globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});return new Response(JSON.stringify({access_token:'fixture-session',password:'never-forward-this'}));};
 try{
  const result=await invoke({target:'http://127.0.0.1:8002',accessFile});
  assert.equal(result.statusCode,200);assert.equal(result.headers['Cache-Control'],'no-store');
  assert.deepEqual(JSON.parse(result.body),{access_token:'fixture-session'});
  assert.equal(calls.length,1);assert.equal(calls[0].url,'http://127.0.0.1:8002/api/auth/login');
  assert.deepEqual(JSON.parse(calls[0].init.body),{account:'fixture-agent',password:'fixture-only-password'});
  assert.equal(calls[0].init.redirect,'error');assert.ok(!result.body.includes('password'));
 }finally{globalThis.fetch=original;await rm(directory,{recursive:true,force:true});}
});

test('local entry rejects remote browsers, cross-origin requests, unsafe targets and GET',async()=>{
 const options={target:'http://127.0.0.1:8002',accessFile:'/nonexistent/local-access.json'};
 const base=request();
 for(const req of [
  request({method:'GET'}),
  request({headers:{...base.headers,origin:'https://untrusted.invalid'}}),
  request({headers:{...base.headers,host:'untrusted.invalid:6174'}}),
  request({headers:{...base.headers,'x-local-entry':undefined}}),
  request({headers:{...base.headers,'sec-fetch-site':'cross-site'}}),
  request({socket:{remoteAddress:'192.0.2.10'}}),
 ]){const result=await invoke(options,req);assert.ok([403,405].includes(result.statusCode));}
 assert.equal((await invoke({...options,target:'https://untrusted.invalid'})).statusCode,403);
 assert.equal((await invoke(options,request({url:'/api/auth/me'}))).passed,true);
});

test('missing local setup has a useful error and development middleware stays out of builds',async()=>{
 const result=await invoke({target:'http://127.0.0.1:8002',accessFile:'/nonexistent/local-access.json'});
 assert.equal(result.statusCode,503);assert.match(JSON.parse(result.body).detail.message,/启动本地后端/);
 const plugin=localSessionPlugin({target:'http://127.0.0.1:8002',accessFile:'/nonexistent'});
 assert.equal(plugin.apply,'serve');
});
