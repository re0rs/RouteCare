import {test} from 'node:test';
import assert from 'node:assert/strict';
import {agentTools,consultModel,modelName,modelTimeout} from '../model-client.mjs';

test('三个 Agent 共享环境配置，模型、密钥变量和请求参数可更换',async t=>{
  const env=process.env;
  const params={thinking:{type:'disabled'},max_tokens:732,temperature:0.3,response_format:{type:'json_object'}};
  process.env={ROUTECARE_MODEL:'fixture-a',ROUTECARE_MODEL_URL:'https://one.invalid/chat/completions',
    ROUTECARE_MODEL_PARAMS:JSON.stringify(params),ROUTECARE_MODEL_TIMEOUT_MS:'7500',
    ROUTECARE_MODEL_KEY_ENV:'fixture-key','fixture-key':' fixture-only '};
  t.after(()=>{process.env=env;});
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,options});
    return Response.json({choices:[{message:{content:'{"action":"ask"}'}}]});
  });
  assert.equal(modelName(),'fixture-a');
  assert.equal(modelTimeout(),7500);
  const signal=new AbortController().signal;
  for(const tool of agentTools){
    await consultModel({tool,params:{}},signal);
    const {url,options}=calls.at(-1);
    assert.equal(url,process.env.ROUTECARE_MODEL_URL);
    assert.equal(options.headers.Authorization,'Bearer fixture-only');
    assert.equal(options.redirect,'error');
    const {model,messages,...optionsSent}=JSON.parse(options.body);
    assert.equal(model,'fixture-a');
    assert.equal(messages.length,2);
    assert.deepEqual(optionsSent,params);
  }
  process.env.ROUTECARE_MODEL_KEY_ENV='missing-key';
  assert.equal(modelName(),null);
  process.env={ROUTECARE_MODEL_URL:'https://two.invalid/chat/completions',ROUTECARE_MODEL:'fixture-b',
    ROUTECARE_MODEL_PARAMS:'{"max_tokens":410}'};
  await consultModel({tool:'decompose',params:{}},signal);
  const {url,options}=calls.at(-1);
  assert.equal(url,process.env.ROUTECARE_MODEL_URL);
  assert.equal(options.headers.Authorization,undefined);
  const body=JSON.parse(options.body);
  assert.equal(body.model,'fixture-b');
  assert.equal(body.max_tokens,410);
  assert.equal(body.thinking,undefined);
  for(const invalid of ['bad-json','[]','{"model":"invalid"}','{"messages":[]}','{"stream":true}']){
    process.env.ROUTECARE_MODEL_PARAMS=invalid;
    assert.equal(modelName(),null);
  }
  delete process.env.ROUTECARE_MODEL_PARAMS;
  process.env.ROUTECARE_MODEL_TIMEOUT_MS='-1';
  assert.equal(modelName(),null);
  process.env={};
  assert.equal(modelName(),null);
});
