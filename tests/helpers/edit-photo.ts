import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';

/** Recorrido real compartido por los dos editores, solo con avisos sintéticos. */
export async function exercisePhotoEditor(page:Page,png:Buffer,readReference:()=>Promise<unknown>) {
  const editor=page.url(),detail=editor.replace(/\/(?:avisos|avistamientos)\/([^/]+)\/editar$/,'/avisos/$1');
  const file={name:'cu04-local.png',mimeType:'image/png',buffer:png};
  const selected=()=>page.getByAltText('Vista previa de la fotografía seleccionada');
  const description=await page.locator('textarea[name=description]').inputValue();
  let reference=await readReference();
  await page.getByLabel('Fotografía del animal',{exact:true}).setInputFiles(file);
  await selected().waitFor();assert.deepEqual(await readReference(),reference);
  await page.getByRole('button',{name:'Cancelar selección',exact:true}).click();assert.equal(await selected().count(),0);assert.deepEqual(await readReference(),reference);
  await page.getByLabel('Fotografía del animal',{exact:true}).setInputFiles(file);
  await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.waitForURL(detail);assert.notDeepEqual(await readReference(),reference);
  await page.goto(editor);await page.getByText('Fotografía actual tratada',{exact:true}).waitFor();
  const current=page.locator('img.loss-photo');await current.waitFor();assert(await current.evaluate((image:HTMLImageElement)=>image.complete&&image.naturalWidth>0));
  reference=await readReference();
  await page.getByRole('button',{name:'Retirar fotografía actual',exact:true}).click();await page.getByText('Se retirará la fotografía al guardar.',{exact:false}).waitFor();assert.deepEqual(await readReference(),reference);
  await page.getByRole('button',{name:'Cancelar cambio de fotografía',exact:true}).click();assert.deepEqual(await readReference(),reference);
  await page.getByRole('button',{name:'Retirar fotografía actual',exact:true}).click();
  await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.waitForURL(detail);assert.equal(await readReference(),null);
  await page.goto(editor);await page.getByText('Este aviso no tiene fotografía.',{exact:true}).waitFor();
  // Error de imagen: el File y el texto permanecen para corregirlos.
  await page.getByLabel('Fotografía del animal',{exact:true}).setInputFiles({name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('invalid')});
  await page.getByLabel('Descripción',{exact:true}).fill('Texto conservado con imagen inválida');
  await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.getByRole('heading',{name:'No se han guardado los cambios'}).waitFor();
  assert.equal(await page.getByLabel('Descripción',{exact:true}).inputValue(),'Texto conservado con imagen inválida');assert.equal(await page.locator('input[type=file]').evaluate((el:HTMLInputElement)=>el.files?.[0]?.name),'invalid.png');assert.equal(await readReference(),null);
  await page.getByLabel('Fotografía del animal',{exact:true}).setInputFiles(file);await selected().waitFor();
  await page.locator('textarea[name=description]').fill(description);
  await page.getByRole('button',{name:'Guardar cambios',exact:true}).click();await page.waitForURL(detail);assert(await readReference());
  await page.goto(editor);await page.getByLabel('Especie',{exact:true}).waitFor();
}
