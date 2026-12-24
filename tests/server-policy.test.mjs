import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInsightInput,validateInsightOutput,localRequestAllowed,insightRequestStatus } from '../server-policy.mjs';
const input={noteCharacterCount:2,quickLinkCount:3,publicActivityCount:1,publicActivityTypes:{PushEvent:1},online:true,systemRuntime:'browser',systemSignalCount:3};
test('server permits precise bounded aggregate schema only',()=>{
  assert.deepEqual(validateInsightInput(input),input);
  for(const invalid of [{...input,notes:"synthetic private note"},{...input,publicActivityTypes:{privateLabel:1}},{...input,publicActivityTypes:{PushEvent:2}},{...input,noteCharacterCount:"2"},{...input,quickLinkCount:-1},{...input,systemSignalCount:5},{...input,online:"true"},{...input,systemRuntime:"private device label"},null,[]]){
    assert.throws(()=>validateInsightInput(invalid));
  }
});
test('hosted AI endpoint fails closed regardless of local-looking headers',()=>{
  const req={method:'POST',headers:{host:'127.0.0.1:5173',origin:'http://127.0.0.1:5173','content-type':'application/json','sec-fetch-site':'same-origin'}};
  assert.equal(insightRequestStatus(req,5173,true),503);
  assert.equal(insightRequestStatus(req,5173,false),200);
  assert.equal(insightRequestStatus({...req,method:'GET'},5173,false),405);
  for(const headers of [{...req.headers,host:'other.example:5173'},{...req.headers,origin:'http://other.example'},{...req.headers,origin:undefined},{...req.headers,'sec-fetch-site':'cross-site'},{...req.headers,'content-type':'text/plain'}]){
    assert.equal(insightRequestStatus({...req,headers},5173,false),403);
  }
  assert.equal(localRequestAllowed({headers:{host:'other.example:5173'}},5173),false);
});
test('bounded output strips unapproved properties',()=>{
  const value={summary:'Summary',patterns:['Pattern'],suggestions:[{title:'Focus',action:'Plan',why:'Reason',other:'Ignore'}],boundary:'Counts only',other:'Ignore'};
  assert.deepEqual(validateInsightOutput(value),{summary:'Summary',patterns:['Pattern'],suggestions:[{title:'Focus',action:'Plan',why:'Reason'}],boundary:'Counts only',model:'gpt-5-mini'});
  assert.throws(()=>validateInsightOutput({...value,patterns:['a','b','c','d']}));
});

import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
test('real local endpoint forwards validated aggregates only to a synthetic loopback mock',async()=>{
  const received=[];
  const provider=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    received.push(JSON.parse(body));
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({summary:'Synthetic summary',patterns:[],suggestions:[],boundary:'Only counts'})}}]}));
  }).listen(0,'127.0.0.1');
  await once(provider,'listening');
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,RENDER:'false',NODE_ENV:'production',PORT:String(port),AI_API_URL:'http://127.0.0.1:'+provider.address().port,AI_API_KEY:'synthetic-test-placeholder'},stdio:['ignore','pipe','pipe']});
  try{
    await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('Local server exited before ready');})]);
    const base='http://127.0.0.1:'+port, headers={'Content-Type':'application/json',Origin:base};
    const post=(payload,originHeaders=headers)=>fetch(base+'/api/insights',{method:'POST',headers:originHeaders,body:JSON.stringify(payload)});
    assert.equal((await post({...input,notes:'synthetic notes'})).status,400);
    assert.equal((await post(input,{...headers,Origin:'http://foreign.example'})).status,403);
    assert.equal(received.length,0);
    const result=await post(input);assert.equal(result.status,200);assert.equal((await result.json()).summary,'Synthetic summary');
    assert.equal(received.length,1);assert.deepEqual(JSON.parse(received[0].messages[1].content.split(': ').at(-1)),input);
  } finally {
    if(child.exitCode===null){child.kill();await once(child,'exit');}
    provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));
  }
});
