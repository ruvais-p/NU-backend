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
test('featured vehicles returns four newest available cards with only card fields and optional images', async () => {
 const store=demoStore(':memory:');
 try {
  const dispatch=createApi(store,authService('featured-test'));
  const response=await dispatch('GET',new URL('https://local/api/v1/featured-vehicles'),new Headers(),{},'test');
  assert.deepEqual(response.items.map(car=>car.id),store.list().filter(car=>car.status==='In stock').slice(0,4).map(car=>car.id));
  assert.equal(response.items.length,4);
  assert.ok(response.items.every(car=>car.status==='In stock'));
  assert.ok(response.items.every(car=>Object.keys(car).every(key=>['id','year','make','model','variant','price','km','fuel','gear','rto','city','status','biddingAmount','imageUrl'].includes(key))));
  assert.equal(response.items[0].imageUrl,store.detail(response.items[0].id).gallery[0].src);
 } finally {store.db.close();}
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

test('bidding uses verified contacts, checks the displayed offer and keeps its history', async () => {
  const {request,code}=fixture();
  const json={'content-type':'application/json'};
  const previous=process.env.ADMIN_RECOVERY_KEY;
  process.env.ADMIN_RECOVERY_KEY='bid-fixture';
  try {
    await request('POST','/admin/recover',{recovery:'bid-fixture',newUsername:'admin',newPassword:'test-bidding-password'},json);
    const login=await request('POST','/admin/login',{username:'admin',password:'test-bidding-password'},json);
    const admin={...json,cookie:login.headers['Set-Cookie'].split(';')[0]};
    const id='nu-demo-1', edit='/admin/vehicles/'+id, path='/me/bids/'+id;
    const entry=(await request('GET',edit,null,admin)).data;
    const save=()=>request('PUT',edit,entry,admin);
    const bids=async()=>(await request('GET','/admin/bids',null,admin)).data.items;
    const body={name:'  Test Customer  ',amount:1200000,phone:'9999999999'};
    assert.equal((await request('POST',path,body,json)).statusCode,401);
    assert.equal((await request('GET','/me/session')).statusCode,401);

    const phone='9000000888';
    await request('POST','/auth/otp/request',{phone});
    const session=await request('POST','/auth/otp/verify',{phone,code:code()});
    const customer={...json,cookie:session.headers['Set-Cookie'].split(';')[0]};
    assert.equal((await request('GET','/me/session',null,customer)).data.phone,'+91'+phone);
    assert.equal((await request('GET','/admin/bids',null,customer)).statusCode,401);
    assert.equal((await request('POST',path,body,customer)).statusCode,409);
    for(const invalid of [-1,0,1.5,'100',null]){
      entry.vehicle.biddingAmount=invalid;
      assert.equal((await save()).statusCode,400);
    }
    entry.vehicle.biddingAmount=body.amount;
    assert.equal((await save()).statusCode,200);
    assert.equal((await request('GET','/vehicles')).data.items.find(c=>c.id===id).biddingAmount,body.amount);
    assert.equal((await request('GET','/vehicles/'+id)).data.biddingAmount,body.amount);
    assert.equal((await request('POST',path,{...body,name:'  '},customer)).statusCode,400);
    assert.equal((await request('POST',path,{...body,amount:1},customer)).statusCode,409);
    assert.deepEqual(await bids(),[]);
    for(let i=0;i<2;i++) assert.equal((await request('POST',path,body,customer)).statusCode,200);
    const rows=await bids();
    assert.equal(rows.length,1);
    assert.equal(rows[0].phone,'+91'+phone);
    assert.equal(rows[0].name,'Test Customer');
    assert.equal((await request('GET','/me/session',null,customer)).data.name,'Test Customer');
    assert.equal((await request('POST',path,{amount:body.amount},customer)).statusCode,200);
    assert.equal(rows[0].vehicleId,id);
    assert.match(rows[0].vehicleTitle,/Hyundai Creta/);
    assert.equal(rows[0].amount,body.amount);
    assert.ok(Date.parse(rows[0].createdAt));

    entry.vehicle.biddingAmount=1100000;
    assert.equal((await save()).statusCode,200);
    assert.equal((await request('POST',path,body,customer)).statusCode,409);
    delete entry.vehicle.biddingAmount;
    assert.equal((await save()).statusCode,200);
    assert.equal((await request('GET','/vehicles/'+id)).data.biddingAmount,undefined);
    assert.equal((await request('POST',path,body,customer)).statusCode,409);
    assert.deepEqual(await bids(),rows);
  } finally {
    if(previous===undefined) delete process.env.ADMIN_RECOVERY_KEY;
    else process.env.ADMIN_RECOVERY_KEY=previous;
  }
});

test('demo bidding adds sample offers once and preserves admin changes', async () => {
  const {seedDemoBids}=await import('../dist/demo-bids.js');
  const store=demoStore(':memory:');
  try {
    seedDemoBids(store);
    const bids=store.leads.bids().items;
    assert.equal(bids.length,5);
    assert.equal(store.list().filter(car=>car.biddingAmount).length,3);
    for (const bid of bids) {
      assert.equal(store.get(bid.vehicleId).biddingAmount,bid.amount);
      assert.match(bid.name,/\(Demo\)$/);
    }
    store.db.exec(`UPDATE Vehicle SET record=json_remove(record,'$.biddingAmount') WHERE id='nu-demo-1';
      UPDATE Vehicle SET record=json_set(record,'$.biddingAmount',925000) WHERE id='nu-demo-4'`);
    seedDemoBids(store);
    assert.deepEqual(store.leads.bids().items,bids);
    assert.equal(store.get('nu-demo-1').biddingAmount,undefined);
    assert.equal(store.get('nu-demo-4').biddingAmount,925000);
  } finally {store.db.close();}
});

test('bookings and test drives use the verified phone and are visible only to admins', async () => {
  const {request,code}=fixture();
  const json={'content-type':'application/json'};
  const previous=process.env.ADMIN_RECOVERY_KEY;
  process.env.ADMIN_RECOVERY_KEY='enquiry-fixture';
  try {
    await request('POST','/admin/recover',{recovery:'enquiry-fixture',newUsername:'admin',newPassword:'test-enquiry-password'},json);
    const login=await request('POST','/admin/login',{username:'admin',password:'test-enquiry-password'},json);
    const admin={...json,cookie:login.headers['Set-Cookie'].split(';')[0]};
    const list=async()=>(await request('GET','/admin/enquiries',null,admin)).data.items;
    const path='/vehicles/nu-demo-1/enquiries';
    const phone='9000000222';
    await request('POST','/auth/otp/request',{phone});
    const session=await request('POST','/auth/otp/verify',{phone,code:code()});
    const customer={...json,cookie:session.headers['Set-Cookie'].split(';')[0]};
    assert.equal((await request('GET','/admin/enquiries',null,customer)).statusCode,401);
    for (const kind of ['Booking','Test drive']) {
      const body={kind,name:'  Meera  ',phone:'9999999999'};
      assert.equal((await request('POST',path,body,json)).statusCode,401);
      assert.equal((await request('POST',path,{...body,name:' '},customer)).statusCode,400);
      assert.equal((await request('POST','/vehicles/nu-demo-3/enquiries',body,customer)).statusCode,409);
      assert.equal((await request('POST',path,body,customer)).statusCode,200);
      assert.equal((await request('POST',path,body,customer)).statusCode,200);
    }
    const rows=await list();
    assert.deepEqual(rows.map(row=>row.kind).sort(),['Booking','Test drive']);
    for (const row of rows) {
      assert.equal(row.name,'Meera');
      assert.equal(row.phone,'+91'+phone);
      assert.equal(row.verified,1);
      assert.equal(row.vehicleId,'nu-demo-1');
      assert.match(row.vehicleTitle,/Hyundai Creta/);
      assert.ok(Date.parse(row.createdAt));
    }
    assert.equal((await request('GET','/admin/vehicles',null,admin)).data.enquiries,2);
    assert.equal((await request('POST',path,{kind:'Loan eligibility',phone},json)).statusCode,200);
    const loan=(await list()).find(row=>row.kind==='Loan eligibility');
    assert.equal(loan.verified,0);
    assert.equal(loan.name,null);
  } finally {
    if(previous===undefined) delete process.env.ADMIN_RECOVERY_KEY;
    else process.env.ADMIN_RECOVERY_KEY=previous;
  }
});

test('the wishlist distinguishes guests and expired sessions from verified users with no saves', async () => {
  const {request, code} = fixture();
  const path = '/me/wishlist';
  assert.deepEqual((await request('GET', path)).data, {signedIn: false, items: []});
  assert.equal((await request('GET', path, null, {cookie: 'nu_session=invalid'})).statusCode, 401);
  const phone = '9000000333';
  await request('POST', '/auth/otp/request', {phone});
  const verified = await request('POST', '/auth/otp/verify', {phone, code: code()});
  const headers = {cookie: verified.headers['Set-Cookie'].split(';')[0]};
  assert.deepEqual((await request('GET', path, null, headers)).data, {signedIn: true, items: []});
});

test('only the verified customer can reuse a saved name across requests and fresh sign-ins', async () => {
  const {request, code} = fixture();
  async function signIn(phone) {
    await request('POST', '/auth/otp/request', {phone});
    const result = await request('POST', '/auth/otp/verify', {phone, code: code()});
    assert.equal(result.statusCode, 200);
    return {profile: result.data, headers: {cookie: result.headers['Set-Cookie'].split(';')[0]}};
  }
  const phone = '9000000444';
  const path = '/vehicles/nu-demo-1/enquiries';
  const first = await signIn(phone);
  assert.equal(first.profile.name, null);
  assert.equal((await request('POST', path, {kind: 'Booking'}, first.headers)).statusCode, 400);
  assert.equal((await request('POST', path, {kind: 'Booking', name: '  Anjali  '}, first.headers)).statusCode, 200);
  assert.deepEqual((await request('GET', '/me/session', null, first.headers)).data, {phone: '+91' + phone, name: 'Anjali'});
  const returning = await signIn('+91 ' + phone);
  assert.equal(returning.profile.name, 'Anjali');
  assert.equal((await request('POST', path, {kind: 'Test drive'}, returning.headers)).statusCode, 200);
  const other = await signIn('9000000555');
  assert.equal(other.profile.name, null);
  assert.equal((await request('POST', path, {kind: 'Test drive', phone}, other.headers)).statusCode, 400);
});

test('existing verified leads recover the latest recorded name without changing their CRM stage', async () => {
  const {leadStore} = await import('../dist/leads.js');
  const store = demoStore(':memory:');
  try {
    const phone = '+919000000666';
    const car = {...store.get('nu-demo-1'), biddingAmount: 1000000};
    store.leads.verified(phone);
    store.leads.update(phone, 'Contacted');
    store.leads.bid(phone, 'Earlier name', car, '2025-01-01T00:00:00Z');
    store.enquire(car.id, 'Booking', phone, 'Priya');
    store.enquire(car.id, 'Loan eligibility', phone, 'Unverified');
    store.db.exec('ALTER TABLE Lead DROP COLUMN name');
    const migrated = leadStore(store.db);
    assert.equal(migrated.name(phone), 'Priya');
    assert.equal(migrated.list().items[0].status, 'Contacted');
    migrated.rememberName(phone, 'Priya K');
    assert.equal(leadStore(store.db).name(phone), 'Priya K');
  } finally {
    store.db.close();
  }
});

test('the account shows only the signed-in customer’s bookings and current shortlist', async () => {
  const {request, code} = fixture();
  async function signIn(phone) {
    await request('POST', '/auth/otp/request', {phone});
    const verified = await request('POST', '/auth/otp/verify', {phone, code: code()});
    return {cookie: verified.headers['Set-Cookie'].split(';')[0]};
  }
  const account = headers => request('GET', '/me/account', null, headers);
  assert.equal((await account()).statusCode, 401);
  assert.equal((await account({cookie: 'nu_session=invalid'})).statusCode, 401);

  const first = await signIn('9000000777');
  const second = await signIn('9000000888');
  const empty = (await account(first)).data;
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.account.bookings, []);
  const book = (id, headers) => request('POST', '/vehicles/' + id + '/enquiries', {kind: 'Booking', name: 'Anu'}, headers);
  await book('nu-demo-1', first);
  await book('nu-demo-1', first);
  await book('nu-demo-2', second);
  await request('POST', '/vehicles/nu-demo-2/enquiries', {kind: 'Test drive'}, first);
  await request('PUT', '/me/wishlist/nu-demo-2', null, first);
  await request('PUT', '/me/wishlist/nu-demo-1', null, second);

  const {account: profile, items, signedIn} = (await account(first)).data;
  assert.equal(signedIn, true);
  assert.equal(profile.name, 'Anu');
  assert.deepEqual(profile.bookings.map(row => row.car.id), ['nu-demo-1']);
  assert.ok(Date.parse(profile.bookings[0].requestedAt));
  assert.deepEqual(items.map(car => car.id), ['nu-demo-2']);
  await request('DELETE', '/me/wishlist/nu-demo-2', null, first);
  assert.deepEqual((await account(first)).data.items, []);
  const other = (await account(second)).data;
  assert.deepEqual(other.items.map(car => car.id), ['nu-demo-1']);
  assert.deepEqual(other.account.bookings.map(row => row.car.id), ['nu-demo-2']);
});
