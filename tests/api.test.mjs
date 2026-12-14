import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createApi,httpHandler} from '../dist/api.js';
import {demoStore} from '../dist/demo-store.js';
import {authService} from '../dist/auth.js';

function fixture(){
 let code;
 const store=demoStore(':memory:');
 const auth=authService('local-test-key',(phone,otp)=>{code=otp;});
 const handler=httpHandler(createApi(store,auth));
 async function request(method,path,body,headers={}){
   const req=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
   Object.assign(req,{method,url:'/api/v1'+path,headers,socket:{remoteAddress:'test'}});
   const result={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},end(value){this.data=JSON.parse(value);}};
   await handler(req,result);return result;
 }
 return {request,code:()=>code};
}
test('public filters, pricing, sorting, paging and detail identity',async()=>{
 const {request}=fixture();
 const suv=await request('GET','/vehicles?bodyType=suv&fuel=diesel&sort=price-asc');
 assert.equal(suv.statusCode,200);assert.equal(suv.data.total,9);assert.ok(suv.data.items.every(car=>car.bodyType==='SUV'&&car.fuel==='Diesel'));assert.ok(suv.data.items[0].price<=suv.data.items[1].price);
 const range=await request('GET','/vehicles?minPrice=300000&maxPrice=300000');assert.equal(range.data.total,1);
 const id=range.data.items[0].id;
 assert.equal((await request('GET','/vehicles/'+id)).data.price,300000);
 assert.equal((await request('GET','/vehicles?limit=2&page=2')).data.items.length,2);
 assert.equal((await request('GET','/vehicles?minPrice=10&maxPrice=0')).statusCode,400);
 assert.equal((await request('GET','/vehicles/missing')).statusCode,404);
 assert.ok((await request('GET','/vehicle-filters')).data.models.Hyundai.includes('Creta'));
});
test('saving requires verification, retries are idempotent and accounts are isolated',async()=>{
 const {request,code}=fixture();
 const path='/me/wishlist/nu-demo-1';
 assert.equal((await request('PUT',path)).statusCode,401);
 const phone='9000000001';
 const requested=await request('POST','/auth/otp/request',{phone});assert.deepEqual(requested.data,{sent:true});
 assert.equal((await request('POST','/auth/otp/verify',{phone,code:'invalid'})).statusCode,401);
 const verified=await request('POST','/auth/otp/verify',{phone,code:code()});
 assert.equal(verified.statusCode,200);assert.match(verified.headers['Set-Cookie'],/HttpOnly/);
 assert.equal((await request('POST','/auth/otp/verify',{phone,code:code()})).statusCode,401);
 const session={cookie:verified.headers['Set-Cookie'].split(';')[0]};
 assert.equal((await request('PUT',path,null,session)).statusCode,200);
 await request('PUT',path,null,session);await request('PUT','/me/wishlist/nu-demo-7',null,session);
 const saved=(await request('GET','/me/wishlist',null,{authorization:'Bearer '+verified.data.token})).data.items;
 assert.deepEqual(saved.map(c=>c.id),['nu-demo-1','nu-demo-7']);
 const second='9000000002';await request('POST','/auth/otp/request',{phone:second});
 const other=await request('POST','/auth/otp/verify',{phone:second,code:code()});
 assert.deepEqual((await request('GET','/me/wishlist',null,{authorization:'Bearer '+other.data.token})).data.items,[]);
 await request('DELETE',path,null,session);assert.equal((await request('GET','/me/wishlist',null,session)).data.items.length,1);
});
test('admin inventory changes persist and credential recovery revokes access',async()=>{
 const {mkdtempSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const directory=mkdtempSync(join(tmpdir(),'nu-admin-'));
 const path=join(directory,'catalogue.sqlite');
 const env={ADMIN_USERNAME:'test',ADMIN_PASSWORD:'inventory-password',ADMIN_RECOVERY_KEY:'fixture-key'};
 const original=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 Object.assign(process.env,env);
 let store=demoStore(path);
 try{
   const dispatch=createApi(store,{});
   const headers=new Headers({'content-type':'application/json'});
   const call=(method,route,body={})=>dispatch(method,new URL('/api/v1/admin/'+route,'http://localhost'),headers,body,'test');
   await assert.rejects(call('GET','vehicles'),{status:401});
   const login=await call('POST','login',{username:'test',password:env.ADMIN_PASSWORD});
   headers.set('cookie','nu_admin='+login.adminCookie);
   const entry=await call('GET','vehicles/nu-demo-1');
   entry.vehicle.id='test-id';
   await call('POST','vehicles',entry);
   entry.vehicle.price=999999;
   await call('PUT','vehicles/test-id',entry);
   assert.equal(store.get('test-id').price,999999);
   assert.deepEqual(store.detail('test-id'),entry.detail);
   await call('DELETE','vehicles/nu-demo-1');
   await call('POST','recover',{recovery:env.ADMIN_RECOVERY_KEY,newUsername:'updated',newPassword:'updated-password'});
   await assert.rejects(call('GET','vehicles'),{status:401});
   await call('POST','login',{username:'updated',password:'updated-password'});
   store.db.close();store=demoStore(path);
   assert.equal(store.get('test-id').price,999999);
   assert.equal(store.get('nu-demo-1'),undefined);
 }finally{store.db.close();rmSync(directory,{recursive:true});for(const [k,v] of Object.entries(original)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
test('catalogue choices enforce dependencies and keep vehicles and filters in sync',async()=>{
 const {editChoices,catalogueChoices,validateChoices}=await import('../dist/choices.js');
 const store=demoStore(':memory:');
 try{
 const dispatch=createApi(store,{});
 const add=(group,value,parent)=>editChoices(store,{action:'add',group,value,parent});
 add('models','C3','Citroen');
 const car=store.get('nu-demo-1');
 const settings=catalogueChoices(store.db);
 assert.throws(()=>validateChoices({...car,model:'C3'},null,settings),/configured model/);
 validateChoices({...car,make:'Citroen',model:'C3'},null,settings);
 assert.throws(()=>editChoices(store,{action:'remove',group:'color',oldValue:'White'}),/used by a vehicle/);
 editChoices(store,{action:'rename',group:'color',oldValue:'White',value:'Pearl white'});
 assert.equal(store.get(car.id).color,'Pearl white');
 const filters=await dispatch('GET',new URL('http://localhost/api/v1/vehicle-filters'),new Headers(),{},'local');
 assert.ok(filters.groups.color[1].includes('Pearl white'));
 assert.deepEqual(filters.models.Citroen,['C3']);
 }finally{store.db.close();}
});
test('CRM stages are admin-only and repeat OTP verification preserves the lead',async()=>{
 const {request,code}=fixture();
 const phone='9000000123', json={'content-type':'application/json'};
 const prior=process.env.ADMIN_RECOVERY_KEY;
 process.env.ADMIN_RECOVERY_KEY='local-crm-test';
 try{
 await request('POST','/admin/recover',{recovery:'local-crm-test',newUsername:'crm',newPassword:'crm-test-password'},json);
 const login=await request('POST','/admin/login',{username:'crm',password:'crm-test-password'},json);
 const admin={...json,cookie:login.headers['Set-Cookie'].split(';')[0]};
 const list=async()=>(await request('GET','/admin/leads',null,admin)).data.items;
 await request('POST','/auth/otp/request',{phone});
 await request('POST','/auth/otp/verify',{phone,code:'invalid'});
 assert.deepEqual(await list(),[]);
 const session=await request('POST','/auth/otp/verify',{phone,code:code()});
 const customer={...json,cookie:session.headers['Set-Cookie'].split(';')[0]};
 assert.equal((await request('GET','/admin/leads',null,customer)).statusCode,401);
 const lead=(await list())[0];
 assert.equal(lead.phone,'+91'+phone);assert.equal(lead.status,'New');
 const change={phone:lead.phone,status:'Qualified'};
 assert.equal((await request('PUT','/admin/leads',change,customer)).statusCode,401);
 assert.equal((await request('PUT','/admin/leads',{...change,status:'invalid'},admin)).statusCode,400);
 assert.equal((await request('PUT','/admin/leads',change,admin)).statusCode,200);
 await request('POST','/auth/otp/request',{phone:lead.phone});
 await request('POST','/auth/otp/verify',{phone:lead.phone,code:code()});
 const rows=await list();
 assert.equal(rows.length,1);assert.equal(rows[0].status,'Qualified');assert.equal(rows[0].firstVerifiedAt,lead.firstVerifiedAt);
 }finally{if(prior===undefined)delete process.env.ADMIN_RECOVERY_KEY;else process.env.ADMIN_RECOVERY_KEY=prior;}
});
