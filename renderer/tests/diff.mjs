import { PNG } from 'pngjs'; import pixelmatch from 'pixelmatch'; import { readFileSync, writeFileSync } from 'node:fs';
const [a,b,o]=process.argv.slice(2); const A=PNG.sync.read(readFileSync(a)),B=PNG.sync.read(readFileSync(b));
const D=new PNG({width:A.width,height:A.height});
const n=pixelmatch(A.data,B.data,D.data,A.width,A.height,{threshold:0.2,includeAA:false,diffColor:[255,0,255],alpha:0.25});
writeFileSync(o,PNG.sync.write(D)); console.log(n);
