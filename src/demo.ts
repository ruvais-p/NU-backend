import {createServer} from 'node:http';
import {mkdirSync} from 'node:fs';
import {demoStore} from './demo-store.ts';
import {localAuth} from './auth.ts';
import {createApi,httpHandler} from './api.ts';
if(process.env.NODE_ENV==='production')throw new Error('Use the NestJS entry point for production.');
try { process.loadEnvFile(new URL('../.env',import.meta.url)); } catch(error) { if(error.code!=='ENOENT')throw error; }
mkdirSync('.demo',{recursive:true});
const port=Number(process.env.PORT||4000);
createServer(httpHandler(createApi(demoStore('.demo/catalogue.sqlite'),localAuth())))
 .listen(port,process.env.HOST||'127.0.0.1',()=>console.log('NU demo API on http://127.0.0.1:'+port));
