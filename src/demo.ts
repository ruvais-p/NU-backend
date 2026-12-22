import {doubleTickNotifications} from './doubletick.ts';
import {createServer} from 'node:http';
import {existsSync,mkdirSync} from 'node:fs';
import {postgresStore} from './postgres-store.ts';
import {demoStore} from './demo-store.ts';
import {seedDemoBids} from './demo-bids.ts';
import {localAuth} from './auth.ts';
import {createApi,httpHandler} from './api.ts';
import {cacheCatalogue,connectRedis} from './catalogue-cache.ts';
try { process.loadEnvFile(new URL('../.env',import.meta.url)); } catch(error) { if(error.code!=='ENOENT')throw error; }
const production=process.env.NODE_ENV==='production';
const seedOnly=process.argv.includes('--seed-bids');
if(production&&seedOnly)throw new Error('Demo bidding data is for local development.');
const databaseUrl=process.env.DATABASE_URL?.trim();
if(databaseUrl && seedOnly)throw new Error('Demo seeding requires local SQLite.');
if(!databaseUrl)mkdirSync('.demo',{recursive:true});
const path='.demo/catalogue.sqlite';
const fresh=!existsSync(path);
const store=databaseUrl ? postgresStore(databaseUrl) : demoStore(path,!production);
if(!databaseUrl&&!production&&(fresh||seedOnly))seedDemoBids(store);
if(seedOnly){
 store.db.close();
 console.log('Demo bidding data ready.');
}else{
 const port=Number(process.env.PORT||4000);
 const host=process.env.HOST||'127.0.0.1';
 const notifications=doubleTickNotifications(store.db);
 const api=createApi(store,localAuth(),notifications);
 let flushing=false;
 const timer=setInterval(async()=>{
   if(flushing)return;
   flushing=true;
   try { await notifications.flush(); }
   catch { console.error('WhatsApp notification queue unavailable'); }
   finally { flushing=false; }
 },2000);
 timer.unref();
 const redis=process.env.REDIS_URL ? connectRedis(process.env.REDIS_URL) : null;
 const dispatch=redis ? cacheCatalogue(api,store.db,redis,store.publicReads?.cacheVersion) : api;
 createServer(httpHandler(dispatch))
  .on('close',()=>{clearInterval(timer);redis?.disconnect();store.db.close();})
  .listen(port,host,()=>console.log('NU API listening on '+host+':'+port+' using '+(databaseUrl?'PostgreSQL':'SQLite')));
}
