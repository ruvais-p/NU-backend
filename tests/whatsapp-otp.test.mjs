import assert from 'node:assert/strict';
import test from 'node:test';
import {localAuth} from '../dist/auth.js';

test('WhatsApp submission, resend failure, replacement and expiry', async t => {
  const env={NODE_ENV:'production',JWT_SECRET:'x'.repeat(32),DOUBLETICK_API_KEY:'test-key',DOUBLETICK_FROM:'+919000000000',DOUBLETICK_OTP_TEMPLATE:'verify_phone',DOUBLETICK_OTP_LANGUAGE:'en'};
  for(const [key,value] of Object.entries(env)){
    const previous=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  }
  let now=1000, code, status=201;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://public.doubletick.io/whatsapp/message/template');
    assert.equal(options.headers.Authorization,'test-key');
    const [message]=JSON.parse(options.body).messages;
    assert.equal(message.to,'+919000000001');
    assert.equal(message.content.templateName,'verify_phone');
    code=message.content.templateData.body.placeholders[0];
    assert.match(code,/^[0-9]{6}$/);
    assert.deepEqual(message.content.templateData.buttons,[{type:'URL',parameter:code}]);
    return new Response(null,{status});
  });
  const auth=localAuth(), phone='9000000001';
  const request=()=>auth.request(phone,'test');
  const sending=request();
  await assert.rejects(request(),{status:429});
  await sending;
  const first=code;
  status=401;
  await assert.rejects(request(),{status:503});
  assert.ok(auth.verify(phone,first).token);
  assert.throws(()=>auth.verify(phone,first),{status:401});
  status=201;
  await request();
  const old=code;
  await request();
  assert.notEqual(code,old);
  assert.throws(()=>auth.verify(phone,old),{status:401});
  now+=300000;
  assert.throws(()=>auth.verify(phone,code),{status:401});
});
