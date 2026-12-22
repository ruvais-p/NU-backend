import {doubleTickNotifications} from './doubletick.ts';
import {vehicleTitle} from './leads.ts';
import {catalogueChoices,seatChoice} from './choices.ts';
import {adminApi} from './admin.ts';
import { ApiError } from './auth.ts';
import {slug,matches,groups,topBrands,otherBrands,years,distances,transmissions,guides} from './inventory.ts';
import type { IncomingMessage,ServerResponse } from 'node:http';

function customerToken(headers: Headers) {
 const cookie=headers.get('cookie')?.split(';').map(v=>v.trim()).find(v=>v.startsWith('nu_session='))?.slice(11);
 return headers.get('authorization')?.replace(/^Bearer /,'')||cookie||'';
}

function customerName(value: unknown) {
 const name=typeof value==='string'?value.trim():'';
 if(!name||name.length>100)throw new ApiError(400,'Enter your name (up to 100 characters).');
 return name;
}

export function createApi(store,auth, notifications=doubleTickNotifications(store.db)) {
 const admin=adminApi(store);
 const reads=store.publicReads ?? store;
 const choices=()=>store.publicReads ? reads.choices() : catalogueChoices(store.db);
 async function filterSummary(){
   if(reads.filterSummary)return reads.filterSummary();
   const cars=await reads.list('');
   return {maximum:Math.max(0,...cars.map(car=>car.price)),cities:cars.map(car=>car.city)};
 }
 function cityOptions(cities:unknown[]){
   const bySlug=new Map<string,string>();
   for(const city of cities){
     if(typeof city!=='string')continue;
     const label=city.trim();
     const key=slug(label);
     if(key && !bySlug.has(key))bySlug.set(key,label);
   }
   return Array.from(bySlug.values()).sort((a,b)=>a.localeCompare(b,'en'));
 }
 const firstGalleryPhoto=(detail)=>{
   const src=detail?.gallery?.[0]?.src;
   return typeof src==='string' ? src.trim() || null : null;
 };
 const profile=(phone:string)=>({phone,name:store.leads.name(phone)});
 const requestName=(phone:string,value:unknown)=>customerName(value===undefined?store.leads.name(phone):value);
 const media=(car,detail=store.detail(car.id))=>({...Object.fromEntries(
     "id make model variant year price km fuel bodyType gear color rto seats city owner status waitlist family equipment biddingAmount".split(" ").filter(k=>Object.hasOwn(car,k)).map(k=>[k,car[k]])
   ),imageUrl:firstGalleryPhoto(detail)||''});
 return async function dispatch(method:string,url:URL,headers:Headers,body:Record<string,unknown>,ip:string) {
   const path=url.pathname, params=url.searchParams;
   if(method==='POST' && path==='/api/v1/webhooks/doubletick'){
     if(!notifications.receive(headers,body))throw new ApiError(401,'Webhook authorization required.');
     return {received:true};
   }
   if(path.startsWith('/api/v1/admin/'))return admin(method,path.slice(14),headers,body,ip);
   if(!path.startsWith('/api/v1/'))throw new ApiError(404,'Route not found.');
   if(method==='GET'&&path==='/api/v1/featured-vehicles'){
     const fields=['id','year','make','model','variant','price','km','fuel','gear','rto','city','status','biddingAmount'];
     let rows;
     if(reads.featured){
       rows=await reads.featured();
     } else {
       const featured=(await reads.list()).filter(car=>car.status==='In stock').slice(0,4);
       const details=await reads.detailsFor(featured);
       rows=featured.map(record=>({record,photo:firstGalleryPhoto(details.get(record.id))}));
     }
     return {items:rows.map(({record:car,photo})=>{
         const item=Object.fromEntries(fields.filter(key=>Object.hasOwn(car,key)).map(key=>[key,car[key]]));
         const image=photo?.trim();
         if(image)item.imageUrl=image;
         return item;
       })};
   }
   if(method==='GET'&&path==='/api/v1/vehicle-types'){
     const types=["Sedan","Hatchback","SUV","MUV"];
     let rows;
     if(reads.bodyTypes){
       rows=await reads.bodyTypes(types);
     } else {
       const available=(await reads.list()).filter(car=>car.status==='In stock');
       const samples=types.flatMap(style=>{
         const matches=available.filter(car=>car.bodyType===style);
         return matches.slice(0,4).map(record=>({style,total:matches.length,record}));
       });
       const details=await reads.detailsFor(samples.map(row=>row.record));
       rows=samples.map(row=>({...row,photo:firstGalleryPhoto(details.get(row.record.id))}));
     }
     return {items:types.map(type=>{
       const samples=rows.filter(row=>row.style===type);
       return {type,count:Number(samples[0]?.total ?? 0),
       cars:samples.map(({record:car,photo})=>({
         id:car.id,year:car.year,make:car.make,model:car.model,
         variant:car.variant,price:car.price,km:car.km,
         imageUrl:photo?.trim() || null,
       }))};
     })};
   }
   if(method==='GET'&&path==='/api/v1/vehicles'){
     for(const k of ['minPrice','maxPrice','year','maxKm','page','limit']){
       if(params.has(k)&&(!/^\d+$/.test(params.get(k)!)||!Number.isSafeInteger(Number(params.get(k)))))throw new ApiError(400,'Invalid '+k);
     }
     const page=Number(params.get('page')||1),limit=Number(params.get('limit')||24);
     if(page<1||limit<1||limit>100||Number(params.get('minPrice')||0)>Number(params.get('maxPrice')||Infinity))throw new ApiError(400,'Invalid range.');
     const order=params.get('sort')||'';
     const sorters={'price-asc':(a,b)=>a.price-b.price,'price-desc':(a,b)=>b.price-a.price,km:(a,b)=>a.km-b.km,year:(a,b)=>b.year-a.year};
     if(order&&!Object.hasOwn(sorters,order))throw new ApiError(400,'Invalid sort order.');
     const offset=(page-1)*limit;
     let pageItems,total;
     if(reads.page && Number.isSafeInteger(offset) && [...params.keys()].every(key=>key==='limit'||key==='page')){
       ({items:pageItems,total}=await reads.page(limit,offset));
     } else {
       const [settings,cars]=await Promise.all([choices(),reads.list(params.get('q')||'')]);
       const items=cars.filter(c=>matches(c,params,settings.owner.find(v=>parseInt(v)===c.owner),seatChoice(c.seats,settings.seats)));
       if(order)items.sort((a,b)=>sorters[order](a,b)||a.id.localeCompare(b.id));
       pageItems=items.slice(offset,offset+limit);
       total=items.length;
     }
     const details=await (reads.cardDetails ?? reads.detailsFor)(pageItems);
     const cards=pageItems.map(car=>{
       const detail=details.get(car.id)??{};
       const extras=Object.fromEntries(['originalPrice','hub','token','reasons','assured']
         .filter(key=>detail[key]!=null).map(key=>[key,detail[key]]));
       return {...media(car,detail),...extras};
     });
     return {items:cards,total,page,limit};
   }
   if(method==='GET'&&path==='/api/v1/vehicle-cities'){
     const {cities}=await filterSummary();
     return {cities:cityOptions(cities)};
   }
   if(method==='GET'&&path==='/api/v1/vehicle-filters'){
     const [settings,{maximum,cities}]=await Promise.all([choices(),filterSummary()]);
     return {groups:Object.fromEntries(Object.entries(groups).map(([k,[label]])=>[k,[label,k==='city'?cityOptions(cities):settings[k]]])),topBrands:settings.topBrands,otherBrands:settings.otherBrands,years,distances,transmissions:settings.transmissions,guides,
       maxPrice:Math.ceil(maximum/100000)*100000,
       models:settings.models};
   }
   const detail=path.match(/^\/api\/v1\/vehicles\/([\w-]+)$/);
   if(method==='GET'&&detail){
     const car=await reads.get(detail[1]);
     if(!car)throw new ApiError(404,'Vehicle not found.');
     const similar=(await reads.list('')).filter(other=>other.id!==car.id&&other.bodyType===car.bodyType)
       .sort((a,b)=>Math.abs(a.price-car.price)-Math.abs(b.price-car.price)).slice(0,3);
     const details=await reads.detailsFor([car,...similar]);
     const record=details.get(car.id)??{};
     return {...media(car,record),detail:record,similar:similar.map(item=>media(item,details.get(item.id)??{}))};
   }
   const enquiry=path.match(/^\/api\/v1\/vehicles\/([\w-]+)\/enquiries$/);
   if(method==='POST'&&enquiry){
     const car=await store.get(enquiry[1]);
     if(!car)throw new ApiError(404,'Vehicle not found.');
     if(body.kind==='Loan eligibility'){
       if(typeof body.phone!=='string'||!/^\d{10}$/.test(body.phone))throw new ApiError(400,'Enter a 10-digit mobile number.');
       await store.enquire(car.id,body.kind,body.phone);
     }else if(body.kind==='Booking'||body.kind==='Test drive'){
       const phone=auth.requireUser(customerToken(headers));
       if(car.status!=='In stock')throw new ApiError(409,'Car unavailable.');
       const name=requestName(phone,body.name);
       notifications.record(body.kind==='Booking'?'booking':'test_drive',phone,[name,vehicleTitle(car)],()=>{
         const added=store.enquire(car.id,body.kind,phone,name);
         store.leads.rememberName(phone,name);
         return added;
       });
     }else throw new ApiError(400,'Choose a valid enquiry type.');
     return {received:true};
   }
   if(method==='POST'&&path==='/api/v1/auth/otp/request'){await auth.request(body.phone,ip);return {sent:true};}
   if(method==='POST'&&path==='/api/v1/auth/otp/verify'){
     const session=auth.verify(body.phone,body.code);
     const phone=auth.requireUser(session.token);
     notifications.record('registration',phone,[],()=>store.leads.verified(phone));
     return {...session,...profile(phone)};
   }
   if(path.startsWith('/api/v1/me/')){
     const credential=customerToken(headers);
     if(method==='GET'&&path==='/api/v1/me/wishlist'){
       if(!credential)return {signedIn:false,items:[]};
       const phone=auth.requireUser(credential);
       return {signedIn:true,items:(await store.saved(phone)).map(car=>media(car))};
     }
     const phone=auth.requireUser(credential);
     if(method==='GET'&&path==='/api/v1/me/session')return profile(phone);
     if(method==='GET'&&path==='/api/v1/me/account'){
       const bookings=store.bookings(phone).map(({car,requestedAt})=>({car:media(car),requestedAt}));
       return {signedIn:true,account:{...profile(phone),bookings},items:(await store.saved(phone)).map(car=>media(car))};
     }
     const bid=path.match(/^\/api\/v1\/me\/bids\/([\w-]+)$/);
     if(method==='POST'&&bid){
       const name=requestName(phone,body.name);
       const car=store.get(bid[1]);
       if(!car)throw new ApiError(404,'Vehicle not found.');
       if(car.status!=="In stock")throw new ApiError(409,"Car unavailable.");
       if(!car.biddingAmount||body.amount!==car.biddingAmount)
         throw new ApiError(409,'Bidding has changed for this car. Refresh the page for the latest offer.');
       notifications.record('bid',phone,[name,vehicleTitle(car),String(car.biddingAmount)],()=>{
         const added=store.leads.bid(phone,name,car);
         store.leads.rememberName(phone,name);
         return added;
       });
       return {received:true};
     }
     const id=path.match(/^\/api\/v1\/me\/wishlist\/([\w-]+)$/)?.[1];
     if(id&&(method==='PUT'||method==='DELETE')){
       if(!await store.get(id))throw new ApiError(404,'Vehicle not found.');
       await store.setSaved(phone,id,method==='PUT');return {id,saved:method==='PUT'};
     }
   }
   throw new ApiError(404,'Route not found.');
 };
}
export function httpHandler(dispatch){
 return async(req:IncomingMessage,res:ServerResponse)=>{
  res.setHeader('Content-Type','application/json');
  res.setHeader('Cache-Control','no-store');
  try{
   const chunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>(req.url?.split('?')[0]==='/api/v1/webhooks/doubletick'?1048576:req.url==="/api/v1/admin/register"?4194304:req.url?.startsWith('/api/v1/admin/vehicles')?262144:8192))throw new ApiError(413,'Request too large.');chunks.push(chunk);}
   let body={};
   if(size){try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new ApiError(400,'Invalid JSON.');}}
   if(!body||typeof body!=='object'||Array.isArray(body))throw new ApiError(400,'Invalid request body.');
   const url=new URL(req.url||'/','http://localhost');
   const data=await dispatch(req.method||'GET',url,new Headers(req.headers as Record<string,string>),body,req.socket.remoteAddress||'local');
   if(typeof data.subscribe==='function'){
     // Only signal a change. Each screen reloads through its authorised endpoint.
     res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
     res.write(': connected\n\n');
     const unsubscribe=data.subscribe(()=>res.write('data: changed\n\n'),()=>res.end());
     const heartbeat=setInterval(()=>res.write(': connected\n\n'),15000);
     res.on('close',()=>{clearInterval(heartbeat);unsubscribe();});
     return;
   }
   if(url.pathname==='/api/v1/auth/otp/verify'&&data.token){
     res.setHeader('Set-Cookie','nu_session='+data.token+'; HttpOnly; SameSite=Lax; Path=/; Max-Age='+data.expiresIn+(process.env.NODE_ENV==='production'?'; Secure':''));
   }
   if(data.adminCookie!==undefined){
     res.setHeader('Set-Cookie','nu_admin='+data.adminCookie+'; HttpOnly; SameSite=Strict; Path=/api/v1/admin; Max-Age='+(data.adminCookie?28800:0)+(process.env.NODE_ENV==='production'?'; Secure':''));
     delete data.adminCookie;
   }
   res.end(JSON.stringify(data));
  }catch(e){res.statusCode=e instanceof ApiError?e.status:500;if(res.statusCode===500)console.error(e);res.end(JSON.stringify({message:res.statusCode===500?'API unavailable.':e.message}));}
 };
}
