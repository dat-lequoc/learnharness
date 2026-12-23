import fs from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {bundle} from '@remotion/bundler';
import {selectComposition} from '@remotion/renderer';

export const root=path.resolve(import.meta.dirname,'..');
export const resolveFile=file=>path.resolve(root,file);
export function args(options,allowPositionals=false) {
  return parseArgs({options,allowPositionals,strict:true});
}
export const renderOptions={
  entry:{type:'string'},composition:{type:'string'},props:{type:'string'},gl:{type:'string'},
};
export async function build(options) {
  const inputProps=options.props?JSON.parse(await fs.readFile(resolveFile(options.props),'utf8')):{};
  const serveUrl=await bundle({entryPoint:resolveFile(options.entry??'src/index.ts'),publicDir:resolveFile('public'),outDir:resolveFile('.cache/bundle')});
  const chromiumOptions={gl:options.gl??process.env.REMOTION_GL??'swangle'};
  return {serveUrl,inputProps,chromiumOptions};
}
export async function compositionFor(options) {
  const built=await build(options);
  const settings=JSON.parse(await fs.readFile(resolveFile('video.settings.json'),'utf8'));
  const composition=await selectComposition({...built,id:options.composition??settings.id});
  return {...built,composition};
}
export async function parentDirectory(file) {
  await fs.mkdir(path.dirname(file),{recursive:true});
}
export function numbers(value,name,{minimum=0,integer=false}={}) {
  if(!value?.trim())throw new Error(name+' cannot be empty.');
  const parts=value.split(',').map(s=>s.trim());
  if(parts.some(s=>!s))throw new Error('Invalid '+name+'.');
  const result=parts.map(Number);
  if(result.some(n=>!Number.isFinite(n)||n<minimum||integer&&!Number.isInteger(n)))throw new Error('Invalid '+name+'.');
  return result;
}
