// Proceso efímero: solo recibe bytes por stdin y devuelve dimensiones + WebP.
import sharp from 'sharp';
sharp.cache(false);
sharp.concurrency(1);
try {
  const chunks=[];let length=0;
  for await(const chunk of process.stdin){length+=chunk.length;if(length>10_000_000)throw new Error();chunks.push(chunk);}
  const input=Buffer.concat(chunks);
  const png=input.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpeg=input[0]===255&&input[1]===216&&input[2]===255;
  const webp=input.toString('ascii',0,4)==='RIFF'&&input.toString('ascii',8,12)==='WEBP';
  if(!png&&!jpeg&&!webp)throw new Error();
  // APNG no siempre es multipágina para el decodificador PNG: inspeccionar sus chunks.
  if(png)for(let i=8;i+12<=input.length;){const n=input.readUInt32BE(i);if(i+12+n>input.length)throw new Error();if(input.toString('ascii',i+4,i+8)==='acTL')throw new Error();i+=12+n;}
  if(webp)for(let i=12;i+8<=input.length;){const n=input.readUInt32LE(i+4),type=input.toString('ascii',i,i+4);if(i+8+n>input.length)throw new Error();if(type==='ANIM'||type==='ANMF'||(type==='VP8X'&&(input[i+8]&2)))throw new Error();i+=8+n+(n%2);}
  const image=sharp(input,{limitInputPixels:50_000_000,failOn:'warning'});
  const meta=await image.metadata();
  if(!['jpeg','png','webp'].includes(meta.format)||(meta.pages??1)!==1||!meta.width||!meta.height||meta.width*meta.height>50_000_000)throw new Error();
  const {data,info}=await image.autoOrient().resize({width:2048,height:2048,fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer({resolveWithObject:true});
  const header=Buffer.alloc(8);header.writeUInt32BE(info.width,0);header.writeUInt32BE(info.height,4);
  process.stdout.write(header);process.stdout.end(data);
}catch{process.exitCode=2;}
