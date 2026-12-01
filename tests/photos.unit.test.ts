import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import sharp from 'sharp';
import { withPhotoProcessing,PhotoError } from '../src/server/photos/processor.ts';
import { photoSubmission,MULTIPART_BYTES } from '../src/server/photos/upload.ts';

const draft={species:'Gato',description:'Fixture sintética',position:{longitude:2.18,latitude:41.38},event:{kind:'unknown'}};
const processPhoto=(input:Buffer)=>withPhotoProcessing(process=>process(input));
function request(photo?:Buffer,payload=JSON.stringify(draft)){
  const form=new FormData();form.set('payload',payload);if(photo)form.set('photo',new Blob([new Uint8Array(photo)]),'untrusted.jpg');
  return new Request('http://localhost:3000/api/losses',{method:'POST',body:form});
}
test('fotografías: formatos estáticos, orientación, metadatos y tamaño de salida',async()=>{
  for(const format of ['jpeg','png','webp'] as const){
    let input=await sharp({create:{width:3000,height:1000,channels:4,background:'#315d47'}}).toFormat(format).withExif({IFD0:{Artist:'PRIVATE-SYNTHETIC',Orientation:'6'},IFD3:{GPSLatitudeRef:'N',GPSLatitude:'41/1 0/1 0/1',GPSLongitudeRef:'E',GPSLongitude:'2/1 0/1 0/1'}}).withMetadata({orientation:6}).withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:description="PRIVATE-SYNTHETIC"/></rdf:RDF></x:xmpmeta>').toBuffer();
    if(format==='jpeg'){
      const text=Buffer.from('PRIVATE-IPTC'),iptc=Buffer.concat([Buffer.from([28,2,120,0,text.length]),text]),length=Buffer.alloc(4);length.writeUInt32BE(iptc.length);
      const app=Buffer.concat([Buffer.from('Photoshop 3.0\0'),Buffer.from('8BIM'),Buffer.from([4,4,0,0]),length,iptc,...(iptc.length%2?[Buffer.alloc(1)]:[])]),header=Buffer.from([255,237,0,0]);header.writeUInt16BE(app.length+2,2);input=Buffer.concat([input.subarray(0,2),header,app,input.subarray(2)]);
    }
    const source=await sharp(input).metadata();assert(source.exif);assert(source.xmp);assert(source.icc);if(format==='jpeg')assert(source.iptc);
    const photo=await processPhoto(input),meta=await sharp(photo.data).metadata();
    assert.equal(meta.format,'webp');assert.equal(meta.width,683);assert.equal(meta.height,2048);
    for(const name of ['exif','xmp','iptc','icc','orientation'])assert.equal(meta[name as keyof typeof meta],undefined);
    assert(!photo.data.includes(Buffer.from('PRIVATE-SYNTHETIC')));
  }
  const small=await sharp({create:{width:40,height:80,channels:4,background:{r:49,g:93,b:71,alpha:0.5}}}).png().toBuffer();
  const output=await processPhoto(small);assert.equal(output.width,40);assert.equal(output.height,80);
  assert.equal((await sharp(output.data).metadata()).hasAlpha,true);
});
test('fotografías: bytes límite reales, corrupción y formato falso',async()=>{
  const jpeg=await sharp({create:{width:16,height:16,channels:3,background:'red'}}).jpeg().toBuffer();
  const exact=Buffer.alloc(10_000_000);jpeg.copy(exact);
  assert((await processPhoto(exact)).data.length>0);
  for(const bad of [Buffer.alloc(0),Buffer.alloc(10_000_001)])await assert.rejects(processPhoto(bad),(e:unknown)=>e instanceof PhotoError&&e.status===413);
  for(const bad of [Buffer.from('<svg/>'),Buffer.from('fake jpg'),jpeg.subarray(0,80)])await assert.rejects(processPhoto(bad),PhotoError);
});
test('fotografías: 50.000.000 píxeles aceptados y exceso rechazado antes de decodificar',async()=>{
  const exact=await sharp({create:{width:10000,height:5000,channels:3,background:'#315d47'}}).jpeg().toBuffer();
  assert.equal((await processPhoto(exact)).width,2048);
  const excessive=await sharp({create:{width:10001,height:5000,channels:3,background:'#315d47'}}).jpeg().toBuffer();
  await assert.rejects(processPhoto(excessive),PhotoError);
});
test('fotografías: rechaza WebP animado y APNG',async()=>{
  const animated=await sharp({create:{width:20,height:40,channels:4,background:'red'},raw:undefined}).webp().toBuffer();
  // Construir dos páginas con el contrato raw documentado por sharp.
  const raw=Buffer.alloc(20*40*4,128);raw.fill(255,20*20*4);
  const webp=await sharp(raw,{raw:{width:20,height:40,channels:4,pageHeight:20}}).webp({loop:0,delay:[100,100]}).toBuffer();
  assert((await sharp(webp,{animated:true}).metadata()).pages!>1);
  await assert.rejects(processPhoto(webp),PhotoError);
  const png=await sharp(animated).png().toBuffer();
  const chunk=(type:string,data:Buffer)=>{
    const head=Buffer.alloc(4);head.writeUInt32BE(data.length);const content=Buffer.concat([Buffer.from(type),data]);let crc=0xffffffff;
    for(const byte of content){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    const tail=Buffer.alloc(4);tail.writeUInt32BE((crc^0xffffffff)>>>0);return Buffer.concat([head,content,tail]);
  };
  const compressed:Buffer[]=[];for(let i=8;i<png.length;){const n=png.readUInt32BE(i);if(png.toString('ascii',i+4,i+8)==='IDAT')compressed.push(png.subarray(i+8,i+8+n));i+=12+n;}
  const animation=Buffer.alloc(8);animation.writeUInt32BE(2);
  const control=(sequence:number)=>{const b=Buffer.alloc(26);b.writeUInt32BE(sequence);b.writeUInt32BE(20,4);b.writeUInt32BE(40,8);b.writeUInt16BE(1,20);b.writeUInt16BE(10,22);return b;};
  const sequence=Buffer.alloc(4);sequence.writeUInt32BE(2);
  const apng=Buffer.concat([png.subarray(0,33),chunk('acTL',animation),chunk('fcTL',control(0)),chunk('IDAT',Buffer.concat(compressed)),chunk('fcTL',control(1)),chunk('fdAT',Buffer.concat([sequence,...compressed])),chunk('IEND',Buffer.alloc(0))]);
  await sharp(apng).toBuffer(); // Es un PNG decodificable, no una fixture corrupta.
  await assert.rejects(processPhoto(apng),PhotoError);
});
test('fotografías: reserva única sin cola y libera tras éxito/error',async()=>{
  let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
  const first=withPhotoProcessing(async()=>{await barrier;return true;});
  await assert.rejects(withPhotoProcessing(async()=>false),(e:unknown)=>e instanceof PhotoError&&e.status===503);
  release();assert.equal(await first,true);
  await assert.rejects(withPhotoProcessing(async()=>{throw new Error('fixture');}));
  assert.equal(await withPhotoProcessing(async()=>true),true);
});
test('multipart: datos reutilizados, archivo opcional y nombre sin privilegios',async()=>{
  const photo=Buffer.from('fixture');const result=await photoSubmission(request(photo));assert.equal(result.input.species,draft.species);assert.deepEqual(result.photo,photo);
  assert.equal((await photoSubmission(request())).photo,null);
  await assert.rejects(photoSubmission(request(photo,JSON.stringify({...draft,authorId:'forged'}))));
});
test('multipart: limita cuerpo real sin Content-Length y aunque sea falso',async()=>{
  for(const declared of [undefined,'1',String(MULTIPART_BYTES+1)]){
    const headers=new Headers({'content-type':'multipart/form-data; boundary=x'});if(declared)headers.set('content-length',declared);
    const stream=new ReadableStream<Uint8Array>({start(controller){controller.enqueue(new Uint8Array(MULTIPART_BYTES));controller.enqueue(new Uint8Array(1));controller.close();}});
    const req=new Request('http://localhost/api/losses',{method:'POST',headers,body:stream,duplex:'half'} as RequestInit);
    await assert.rejects(photoSubmission(req),(e:unknown)=>e instanceof PhotoError&&e.status===413);
  }
});
test('multipart: límite exacto de archivo y campos/partes/cabeceras acotados',async()=>{
  assert.equal((await photoSubmission(request(Buffer.alloc(10_000_000)))).photo!.length,10_000_000);
  await assert.rejects(photoSubmission(request(Buffer.alloc(10_000_001))),PhotoError);
  assert.equal((await photoSubmission(request(undefined,JSON.stringify(draft).padEnd(24576-(Buffer.byteLength(JSON.stringify(draft))-JSON.stringify(draft).length),' ')))).input.species,'Gato');
  await assert.rejects(photoSubmission(request(Buffer.from('x'),' '.repeat(24577))),PhotoError);
  for(const fields of [['payload','payload'],['payload','extra'],['payload','photo','photo']]){
    const form=new FormData();for(const key of fields)form.append(key,JSON.stringify(draft));
    await assert.rejects(photoSubmission(new Request('http://localhost',{method:'POST',body:form})),PhotoError);
  }
  const body='--x\r\nContent-Disposition: form-data; name="payload"; filename="'+'a'.repeat(4096)+'"\r\n\r\n{}\r\n--x--';
  await assert.rejects(photoSubmission(new Request('http://localhost',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=x'},body})),PhotoError);
});


test('multipart: rechaza las dos ambigüedades reproducidas y payload nativo duplicado de 100.000 bytes',async()=>{
  const large=JSON.stringify({...draft,description:'synthetic'}).padEnd(100000,' ');
  for(const disposition of [
    'Content-Disposition: form-data; name="photo"; name="payload"',
    'Content-Disposition: form-data; name="photo"\r\nContent-Disposition: form-data; name="payload"',
  ]){
    const body='--rastro-foto-ambiguous-boundary\r\n'+disposition+'\r\n\r\n'+large+'\r\n--rastro-foto-ambiguous-boundary\r\nContent-Disposition: form-data; name="payload"\r\n\r\n'+JSON.stringify(draft)+'\r\n--rastro-foto-ambiguous-boundary--\r\n';
    const make=()=>new Request('http://localhost/api/losses',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=rastro-foto-ambiguous-boundary'},body});
    const native=await make().formData();assert.deepEqual([...native.keys()],['payload','payload']);assert.equal(Buffer.byteLength(native.get('payload') as string),100000);
    await assert.rejects(photoSubmission(make()),(e:unknown)=>e instanceof PhotoError&&e.status===400);
  }
});
test('multipart: comprueba bytes UTF-8 del texto nativo antes de JSON.parse',async()=>{
  // 9000 bytes inválidos se decodifican como 9000 U+FFFD: más de 24 KiB UTF-8.
  const data=Buffer.concat([Buffer.from('"'),Buffer.alloc(9000,255),Buffer.from('"')]);
  const body=Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="payload"\r\n\r\n'),data,Buffer.from('\r\n--x--\r\n')]);
  assert(data.length<24576);
  const make=()=>new Request('http://localhost/api/losses',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=x'},body:new Uint8Array(body)});
  const native=await make().formData();assert(Buffer.byteLength(native.get('payload') as string)>24576);
  await assert.rejects(photoSubmission(make()),(e:unknown)=>e instanceof PhotoError&&e.status===413);
});
const isAbort=(e:unknown)=>e instanceof DOMException&&e.name==='AbortError';
test('cancelación previa y durante recepción: sin trabajo, reader cancelado y reserva reutilizable',async()=>{
  const previous=new AbortController();previous.abort();let entered=false;
  await assert.rejects(withPhotoProcessing(async()=>{entered=true;},previous.signal),isAbort);assert.equal(entered,false);
  await assert.rejects(photoSubmission(new Request(request(),{signal:previous.signal})),isAbort);
  const controller=new AbortController();let cancelled=0;
  const stream=new ReadableStream<Uint8Array>({cancel(){cancelled++;}});
  const req=new Request('http://localhost/api/losses',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=x'},body:stream,duplex:'half',signal:controller.signal} as RequestInit);
  const running=withPhotoProcessing(()=>photoSubmission(req),req.signal),rejected=assert.rejects(running,isAbort);
  controller.abort();controller.abort();await rejected;
  assert.equal(cancelled,1);assert.equal(getEventListeners(req.signal,'abort').length,0);
  assert.equal(await withPhotoProcessing(async()=>true),true);
});
test('error del hijo: limpia listeners; una señal anterior no libera una reserva nueva',async()=>{
  const controller=new AbortController();
  await assert.rejects(withPhotoProcessing(process=>process(Buffer.from('invalid image')),controller.signal),(e:unknown)=>e instanceof PhotoError&&e.status===400);
  assert.equal(getEventListeners(controller.signal,'abort').length,0);
  let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});
  const next=withPhotoProcessing(async()=>{await barrier;return true;});
  controller.abort();
  try{await assert.rejects(withPhotoProcessing(async()=>false),(e:unknown)=>e instanceof PhotoError&&e.status===503);}finally{release();}
  assert.equal(await next,true);
});
