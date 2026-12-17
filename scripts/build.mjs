import {readdir,copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {fileURLToPath} from 'node:url';

const source=new URL('../src/',import.meta.url);
const output=new URL('../dist/',import.meta.url);
await mkdir(output,{recursive:true});
for(const name of await readdir(source)){
  if(name.endsWith('.mjs')) await copyFile(new URL(name,source),new URL(name,output));
  if(!name.endsWith('.ts'))continue;
  const code=await readFile(new URL(name,source),'utf8');
  const js=stripTypeScriptTypes(code,{mode:'strip'}).replace(/(from ['"][.][^'"]+)\.ts(['"])/g,'$1.js$2');
  await writeFile(new URL(name.replace(/\.ts$/,'.js'),output),js);
}
console.log('Built API at',fileURLToPath(output));
