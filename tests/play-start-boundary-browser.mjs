import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
const origin='https://chameleonjp-lab.github.io', prefix='/paripari/';
const root=fileURLToPath(new URL('..',import.meta.url));
const engine=process.env.PW_BROWSER==='webkit'?webkit:chromium;
const browser=await (engine===webkit?webkit.launch():chromium.launch({
 executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox'],
}));
try {
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:402,height:700}});
 const calls=[];
 await context.routeWebSocket('**/*',ws=>ws.close());
 await context.route('**/*',async route=>{
   const req=route.request(), u=new URL(req.url());
   if(u.origin===origin && req.method()==='GET') {
     if(u.pathname==='/chameleonjp_lab/play-start.js')return route.fulfill({contentType:'text/javascript',body:`export const PLAY_START_DURABLE_HANDOFF=1; export async function recordPlayStart(slug,row){(window.receipts??=[]).push({slug,...row});return true;}`});
     if(u.pathname.startsWith(prefix)) {
       const file=u.pathname.slice(prefix.length)||'index.html';
       if(!/^[A-Za-z0-9_./-]+$/.test(file)||file.split('/').includes('..'))return route.abort();
       try {return await route.fulfill({body:await readFile(resolve(root,file)),contentType:{'.js':'text/javascript','.html':'text/html','.css':'text/css'}[extname(file)]});}catch{return route.fulfill({status:404});}
     }
   }
   if (u.hostname==='mlpnjgezrnhdxsxolyzj.supabase.co'&&u.pathname==='/rest/v1/rpc/start_game_play_v1'&&req.method()==='POST'){
      const r=req.postDataJSON();calls.push(r);
      return route.fulfill({json:{accepted:true,play_id:'11111111-1111-4111-8111-111111111111',game_slug:r.p_game_slug,client_version:r.p_client_version,start_id:r.p_start_id,display_name:r.p_display_name,normalized_name:r.p_display_name,duplicate:false}});
   }
   return route.abort();
 });
 const page=await context.newPage();
 await page.clock.install({time:new Date('2026-12-10T14:59:59Z')});
 await page.goto(origin+prefix);
 await page.waitForFunction(()=>window.PariPari);
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.evaluate(()=>{window.PariPari.game.r.clearTransients=()=>{throw Error('isolated renderer initialization failure');};});
 await page.fill('#player-name','Named tester');
 await page.click('#btn-play');
 await assert.rejects(page.clock.runFor(4000),/isolated renderer initialization failure/);
 await page.clock.runFor(20);
 assert.ok(errors.every(e=>e==='isolated renderer initialization failure'));
 assert.equal(calls.length,0,'failed gameplay must not register a ranked start');
 assert.deepEqual(await page.evaluate(()=>window.receipts??[]),[]);
 await page.reload();
 await page.waitForFunction(()=>window.PariPari);
 await page.fill('#player-name','Named tester');
 await page.click('#btn-play');
 await page.clock.runFor(4000);
 await page.waitForFunction(()=>window.receipts?.length===1);
 assert.equal(calls.length,1);
 const [item]=await page.evaluate(()=>window.receipts);
 assert.equal(item.slug,'paripari');
 assert.equal(item.id,calls[0].p_start_id);
 console.log('Full-page browser: failed rendering 0 + 0; successful normal start shares one UUID across both mock gateways.');
}finally{await browser.close();}
