import assert from 'node:assert/strict';
import test from 'node:test';
import {demoStore} from '../dist/demo-store.js';
import {createApi} from '../dist/api.js';
import {doubleTickNotifications} from '../dist/doubletick.js';

test('confirmed actions queue once and authenticated status callbacks deduplicate',async t=>{
 const store=demoStore(':memory:');
 t.after(()=>store.db.close());
 const env={DOUBLETICK_API_KEY:'fixture',DOUBLETICK_FROM:'sender',DOUBLETICK_WEBHOOK_SECRET:'test-secret'};
 for(const kind of ['REGISTRATION','BOOKING','TEST_DRIVE','BID'])env['DOUBLETICK_'+kind+'_TEMPLATE']=kind;
 for(const [key,value] of Object.entries(env)){
   const prior=process.env[key];process.env[key]=value;
   t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior;});
 }
 const phone='+919000000001';
 const queue=doubleTickNotifications(store.db);
 const dispatch=createApi(store,{verify:()=>({token:'test'}),requireUser:()=>phone},queue);
 const post=(path,body,headers={})=>dispatch('POST',new URL('/api/v1/'+path,'http://local'),new Headers(headers),body,'test');
 const car=store.list().find(car=>car.status==='In stock');
 car.biddingAmount=123456;
 store.db.prepare('UPDATE Vehicle SET record=? WHERE id=?').run(JSON.stringify(car),car.id);
 for(let i=0;i<2;i++){
   await post('auth/otp/verify',{});
   for(const kind of ['Booking','Test drive'])await post('vehicles/'+car.id+'/enquiries',{kind,name:'Buyer'});
   await post('me/bids/'+car.id,{name:'Buyer',amount:car.biddingAmount});
 }
 await assert.rejects(post('me/bids/'+car.id,{name:'Buyer',amount:1}),{status:409});
 const sent=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
   sent.push(JSON.parse(options.body).messages[0]);
   return new Response(null,{status:201});
 });
 for(let i=0;i<5;i++)await queue.flush();
 assert.deepEqual(sent.map(m=>m.content.templateName).sort(),['BID','BOOKING','REGISTRATION','TEST_DRIVE']);
 assert.ok(sent.every(m=>m.to===phone));
 const receipt={messageId:sent[0].messageId,status:'DELIVERED',statusTimestamp:new Date().toISOString()};
 const path='webhooks/doubletick';
 await assert.rejects(post(path,receipt),{status:401});
 for(let i=0;i<2;i++)await post(path,receipt,{authorization:'Bearer test-secret'});
 assert.deepEqual(store.db.prepare('SELECT status FROM whatsapp_receipts').all().map(x=>x.status),['DELIVERED']);
});
