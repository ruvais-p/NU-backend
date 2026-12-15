import {createServer} from 'node:http';
import {existsSync,mkdirSync} from 'node:fs';
import {demoStore} from './demo-store.ts';
import {seedDemoBids} from './demo-bids.ts';
import {localAuth} from './auth.ts';
import {createApi,httpHandler} from './api.ts';
if(process.env.NODE_ENV==='production')throw new Error('Use the NestJS entry point for production.');
try { process.loadEnvFile(new URL('../.env',import.meta.url)); } catch(error) { if(error.code!=='ENOENT')throw error; }
mkdirSync('.demo',{recursive:true});
const path='.demo/catalogue.sqlite';
const fresh=!existsSync(path);
const seedOnly=process.argv.includes('--seed-bids');
const store=demoStore(path);
if(fresh||seedOnly)seedDemoBids(store);
if(seedOnly){
 store.db.close();
 console.log('Demo bidding data ready.');
}else{
 const port=Number(process.env.PORT||4000);
 createServer(httpHandler(createApi(store,localAuth())))
  .listen(port,process.env.HOST||'127.0.0.1',()=>console.log('NU demo API on http://127.0.0.1:'+port));
}
