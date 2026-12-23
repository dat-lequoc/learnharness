import fs from 'node:fs/promises';
import path from 'node:path';
import {args,resolveFile,parentDirectory} from './project.mjs';
import {formatCaptions} from './caption-format.mjs';
const {values}=args({input:{type:'string'},out:{type:'string'}});
if(!values.input||!values.out)throw new Error('Pass --input timed-cues.json --out captions.vtt or captions.srt.');
const output=resolveFile(values.out),format=path.extname(output).slice(1).toLowerCase();
const text=formatCaptions(JSON.parse(await fs.readFile(resolveFile(values.input),'utf8')),format);
await parentDirectory(output);await fs.writeFile(output,text);console.log(output);
