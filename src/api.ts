import {catalogueChoices,seatChoice} from './choices.ts';
import {adminApi} from './admin.ts';
import { ApiError } from './auth.ts';
import {matches,groups,topBrands,otherBrands,years,distances,transmissions,guides} from './inventory.ts';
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

export function createApi(store,auth) {
 const admin=adminApi(store);
 const reads=store.publicReads ?? store;
 const choices=()=>store.publicReads ? reads.choices() : catalogueChoices(store.db);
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
   if(path.startsWith('/api/v1/admin/'))return admin(method,path.slice(14),headers,body,ip);
   if(!path.startsWith('/api/v1/'))throw new ApiError(404,'Route not found.');
   if(method==='GET'&&path==='/api/v1/featured-vehicles'){
     const fields=['id','year','make','model','variant','price','km','fuel','gear','rto','city','status','biddingAmount'];
     const featured=(await reads.list()).filter(car=>car.status==='In stock').slice(0,4);
     const details=await reads.detailsFor(featured);
     return {items:featured.map(car=>{
         const item=Object.fromEntries(fields.filter(key=>Object.hasOwn(car,key)).map(key=>[key,car[key]]));
         const image=firstGalleryPhoto(details.get(car.id));
         if(image)item.imageUrl=image;
         return item;
       })};
   }
   if(method==='GET'&&path==='/api/v1/vehicle-types'){
     const types=["Sedan","Hatchback","SUV","MUV"];
     const available=(await reads.list()).filter(car=>car.status==='In stock');
     const groups=types.map(type=>{
       const matches=available.filter(car=>car.bodyType===type);
       return {type,count:matches.length,cars:matches.slice(0,4)};
     });
     const details=await reads.detailsFor(groups.flatMap(group=>group.cars));
     return {items:groups.map(({type,count,cars})=>({
       type,count,
       cars:cars.map(car=>({
         id:car.id,year:car.year,make:car.make,model:car.model,
         variant:car.variant,price:car.price,km:car.km,
         imageUrl:firstGalleryPhoto(details.get(car.id)),
       })),
     }))};
   }
   if(method==='GET'&&path==='/api/v1/vehicles'){
     for(const k of ['minPrice','maxPrice','year','maxKm','page','limit']){
       if(params.has(k)&&(!/^\d+$/.test(params.get(k)!)||!Number.isSafeInteger(Number(params.get(k)))))throw new ApiError(400,'Invalid '+k);
     }
     const page=Number(params.get('page')||1),limit=Number(params.get('limit')||24);
     if(page<1||limit<1||limit>100||Number(params.get('minPrice')||0)>Number(params.get('maxPrice')||Infinity))throw new ApiError(400,'Invalid range.');
     const settings=await choices();
     const items=(await reads.list(params.get('q')||'')).filter(c=>matches(c,params,settings.owner.find(v=>parseInt(v)===c.owner),seatChoice(c.seats,settings.seats)));
     const order=params.get('sort')||'';
     const sorters={'price-asc':(a,b)=>a.price-b.price,'price-desc':(a,b)=>b.price-a.price,km:(a,b)=>a.km-b.km,year:(a,b)=>b.year-a.year};
     if(order&&!Object.hasOwn(sorters,order))throw new ApiError(400,'Invalid sort order.');
     if(order)items.sort((a,b)=>sorters[order](a,b)||a.id.localeCompare(b.id));
     const pageItems=items.slice((page-1)*limit,page*limit);
     const details=await reads.detailsFor(pageItems);
     const cards=pageItems.map(car=>{
       const detail=details.get(car.id)??{};
       const extras=Object.fromEntries(['originalPrice','hub','token','reasons','assured']
         .filter(key=>detail[key]!==undefined).map(key=>[key,detail[key]]));
       return {...media(car,detail),...extras};
     });
     return {items:cards,total:items.length,page,limit};
   }
   if(method==='GET'&&path==='/api/v1/vehicle-filters'){
     const cars=await reads.list('');
     const settings=await choices();
     return {groups:Object.fromEntries(Object.entries(groups).map(([k,[label]])=>[k,[label,settings[k]]])),topBrands:settings.topBrands,otherBrands:settings.otherBrands,years,distances,transmissions:settings.transmissions,guides,
       maxPrice:Math.ceil(Math.max(0,...cars.map(c=>c.price))/100000)*100000,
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
       await store.enquire(car.id,body.kind,phone,name);
       store.leads.rememberName(phone,name);
     }else throw new ApiError(400,'Choose a valid enquiry type.');
     return {received:true};
   }
   if(method==='POST'&&path==='/api/v1/auth/otp/request'){auth.request(body.phone,ip);return {sent:true};}
   if(method==='POST'&&path==='/api/v1/auth/otp/verify'){
     const session=auth.verify(body.phone,body.code);
     const phone=auth.requireUser(session.token);
     store.leads.verified(phone);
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
       store.leads.bid(phone,name,car);
       store.leads.rememberName(phone,name);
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
   for await(const chunk of req){size+=chunk.length;if(size>(req.url==="/api/v1/admin/register"?4194304:req.url?.startsWith('/api/v1/admin/vehicles')?262144:8192))throw new ApiError(413,'Request too large.');chunks.push(chunk);}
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
