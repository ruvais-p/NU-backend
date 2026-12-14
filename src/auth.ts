import {createHmac,randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
export class ApiError extends Error { status:number; constructor(status:number,message:string){super(message);this.status=status;} }
function phoneNumber(value:unknown) {
 const n=String(value??'').replace(/[ -]/g,'');
 if(!/^(?:\+91)?[6-9]\d{9}$/.test(n))throw new ApiError(400,'Enter a valid Indian mobile number.');
 return '+91'+n.slice(-10);
}
export function authService(secret:string, deliver:(phone:string,otp:string)=>void){
 const pending=new Map<string,{code:string,expires:number,attempts:number}>();
 const rates=new Map<string,{count:number,until:number}>();
 const lifetime=3600*8;
 const prune=setInterval(()=>{
   const now=Date.now();
   for(const [key,x] of pending)if(x.expires<=now)pending.delete(key);
   for(const [key,x] of rates)if(x.until<=now)rates.delete(key);
 },60000);prune.unref();
 const sign=(s:string)=>createHmac('sha256',secret).update(s).digest('base64url');
 function limit(key:string,max:number){
   const now=Date.now();let rate=rates.get(key);
   if(!rate||rate.until<=now){rate={count:0,until:now+600000};rates.set(key,rate);}
   if(++rate.count>max)throw new ApiError(429,'Too many requests. Try again later.');
 }
 return {
  request(value:unknown,ip:string){
   const phone=phoneNumber(value);limit('ip:'+ip,25);limit(phone,4);
   const code=String(randomInt(100000,1000000));
   deliver(phone,code);pending.set(phone,{code,expires:Date.now()+300000,attempts:0});
  },
  verify(value:unknown,code:unknown){
   const phone=phoneNumber(value), challenge=pending.get(phone);
   if(!challenge||challenge.expires<=Date.now()||challenge.attempts>=5)throw new ApiError(401,'Request a new code.');
   challenge.attempts++;
   if(challenge.code!==code)throw new ApiError(401,'Incorrect code.');
   pending.delete(phone);
   const enc=(v:object)=>Buffer.from(JSON.stringify(v)).toString('base64url');
   const payload=enc({alg:'HS256',typ:'JWT'})+'.'+enc({sub:phone,exp:Math.floor(Date.now()/1000)+lifetime,iss:'nu-api'});
   return {token:payload+'.'+sign(payload),expiresIn:lifetime};
  },
  requireUser(token:string){
   const [header,body,sig,...extra]=token.split('.');
   if(!sig||extra.length)throw new ApiError(401,'Sign in to save cars.');
   const expected=Buffer.from(sign(header+'.'+body)),actual=Buffer.from(sig);
   if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw new ApiError(401,'Invalid session.');
   const data=JSON.parse(Buffer.from(body,'base64url').toString());
   if(data.iss!=='nu-api'||data.exp<=Date.now()/1000)throw new ApiError(401,'Session expired.');
   return data.sub;
  }
 };
}
export function localAuth(){
 const key=process.env.JWT_SECRET;
 if(process.env.NODE_ENV==='production'&&(!key||key.length<32))throw new Error('Set JWT_SECRET (32+ characters).');
 return authService(key||randomBytes(32).toString('hex'),(phone,code)=>{
   if(process.env.NODE_ENV==='production')throw new ApiError(503,'OTP delivery is unavailable.');
   console.log('Demo OTP for number ending',phone.slice(-4),':',code);
 });
}
