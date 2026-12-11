import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium,webkit} from 'playwright';
const origin='https://chameleonjp-lab.github.io';
const journal='chameleonjp-lab-play-start-fallback-v1',outbox='chameleonjp-lab-play-start-batch-v2';
const main=await readFile(new URL('../src/js/main.js',import.meta.url),'utf8');
const recovery=await readFile(new URL('../src/js/play-start-recovery.js',import.meta.url),'utf8');
const handoff=await readFile(new URL('../src/js/play-start-handoff.js',import.meta.url),'utf8');
const wiring=main.slice(main.indexOf('const playCounter ='),main.indexOf('\n\ninitLanguage();'));
const startPath=main.slice(main.indexOf('function startNormalRun()'),main.indexOf('function startNamedGame()'));
assert(wiring.includes('createPlayStartHandoff(window)'), 'real home integration must install the counter');
const gameStart=startPath.indexOf('game.start("normal")');
assert(gameStart>=0 && startPath.indexOf('playCounter.record(run.startId)')>gameStart,
  'actual normal play records the same start ID after starting');
const seedFixture=`export async function seed(name,store,rows){
 const q=indexedDB.open(name,1);
 q.onupgradeneeded=()=>q.result.createObjectStore(store,{keyPath:store==='receipts'?'id':'key'});
 const db=await new Promise((r,j)=>{q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
 const tx=db.transaction(store,'readwrite');
 const done=new Promise((r,j)=>{tx.oncomplete=r;tx.onabort=()=>j(tx.error);});
 for(const row of rows)tx.objectStore(store).put(row);
 await done;db.close();
}
export async function readRows(name,store){
 const q=indexedDB.open(name);
 const db=await new Promise((r,j)=>{q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
 try{
  const request=db.transaction(store,'readonly').objectStore(store).getAll();
  return await new Promise((r,j)=>{request.onsuccess=()=>r(request.result);request.onerror=()=>j(request.error);});
 }finally{db.close();}
}`;
const browsers=[process.env.PW_BROWSER||'chromium'];
for(const name of browsers){
 assert(['chromium','webkit'].includes(name),name);
 const browser=await (name==='webkit'?webkit.launch():chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']}));
 try{
  const valid={id:'ab140000-4321-4abc-8abc-012345678901',slug:'paripari',mode:'default',time:1760000000000,batch:true};
  const marker={id:'batch-used',used:true};
  const scenarios=[
   {name:'healthy empty', expected:0},
   {name:'same-origin non-game page never starts or probes a game queue',preview:true,expected:0},
   {name:'denied empty', denied:true,expected:0},
   {name:'denied with pending legacy receipt', denied:true,j:[{...valid,batch:false}],expected:1},
   {name:'denied with pending batch receipt', denied:true,j:[valid],expected:1},
   {name:'healthy storage restored but no marker there',j:[marker],b:[{key:'pending',total:2,ack:1}],expected:1},
   {name:'denied with pending outbox and journal marker',denied:true,j:[marker],b:[{key:'pending',total:2,ack:1}],expected:1},
   {name:'denied with only acknowledged or terminal outbox rows',denied:true,j:[marker],b:[{key:'ok',total:1,ack:1},{key:'terminal',total:2,ack:1,terminal:'fixture'}],expected:0},
   {name:'denied with malformed evidence',denied:true,j:[{...valid,id:'broken-id'},{id:'legacy-retry'}],expected:0},
   {name:'load pending receipt once connectivity comes back',denied:true,offline:true,j:[valid],expected:1},
  ];
  for(const c of scenarios){
   const context=await browser.newContext({serviceWorkers:'block'});
   let loads=0;const unexpected=[];
   try{
    await context.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.origin!==origin){unexpected.push(u.pathname);return route.abort();}
      if(u.pathname==='/favicon.ico')return route.fulfill({status:204});
      if(u.pathname==='/seed')return route.fulfill({contentType:'text/html',body:'<main>seed fixture</main>'});
      if(u.pathname==='/seed.mjs')return route.fulfill({contentType:'text/javascript',body:seedFixture});
      if(u.pathname==='/play-start-recovery.js')return route.fulfill({contentType:'text/javascript',body:recovery});
      if(u.pathname==='/play-start-handoff.js')return route.fulfill({contentType:'text/javascript',body:handoff});
      if(u.pathname==='/paripari/'||u.pathname==='/preview/')return route.fulfill({contentType:'text/html',body:'<script type="module">import {createPlayStartHandoff} from "/play-start-handoff.js";'+wiring+'\nwindow.homeReady=true;window.tryCount=()=>playCounter.record();</script>'});
      if(u.pathname==='/chameleonjp_lab/play-start.js'){loads++;return route.fulfill({contentType:'text/javascript',body:'export function recordPlayStart(){ window.unexpectedStart=true; }'});}
      unexpected.push(u.pathname);return route.abort();
    });
    await context.addInitScript(({denied,offline})=>{
      window.fixtureOnline=!offline;
      if(denied)Object.defineProperty(window,'localStorage',{get(){throw new DOMException('fixture denied','SecurityError');}});
      Object.defineProperty(navigator,'onLine',{get:()=>window.fixtureOnline});
    },{denied:!!c.denied,offline:!!c.offline});
    const page=await context.newPage();
    await page.goto(origin+'/seed');
    await page.evaluate(async([c,journal,outbox])=>{
      const {seed}=await import('/seed.mjs');
      if(c.j)await seed(journal,'receipts',c.j);
      if(c.b)await seed(outbox,'buckets',c.b);
    },[c,journal,outbox]);
    await page.goto(origin+(c.preview?'/preview/':'/paripari/'));await page.waitForFunction(()=>window.homeReady);
    if(c.preview)await page.evaluate(()=>window.tryCount());
    if(c.offline){
      assert.equal(loads,0,c.name);
      await page.evaluate(()=>{
        window.fixtureOnline=true;
        window.dispatchEvent(new Event('online'));
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
      });
    }
    // Await the same local probe's completion; queued lifecycle events cannot
    // create a second import. There is no fixed delay for positive cases.
    const probe=await page.evaluate(async()=>{
      const mod=await import('/play-start-recovery.js');
      await mod.hasPendingPlayStartJournal();
      return window.unexpectedStart||false;
    });
    if(c.expected)for(let n=0;n<40&&loads===0;n++)await new Promise(r=>setTimeout(r,25));
    assert.equal(loads,c.expected,c.name);
    assert.equal(probe,false,c.name);
    assert.deepEqual(unexpected,[]);
    const persisted=await page.evaluate(async ([c,journal,outbox])=>{
      const {readRows}=await import('/seed.mjs');
      const log=c.j?await readRows(journal,'receipts'):null;
      const buckets=c.b?await readRows(outbox,'buckets'):null;
      return {log,buckets};
    },[c,journal,outbox]);
    assert.deepEqual(persisted.log,c.j?.slice().sort((a,b)=>a.id < b.id ? -1 : 1)??null,c.name);
    assert.deepEqual(persisted.buckets,c.b?.slice().sort((a,b)=>a.key < b.key ? -1 : 1)??null,c.name);
    if(!c.j&&!c.b&&name==='chromium')assert.deepEqual(await page.evaluate(()=>indexedDB.databases()),[],'empty probe must not create a DB');
   }finally{await context.close();}
  }
 }finally{await browser.close();}
 console.log('PASS '+name+': home-only discovery, explicit offline recovery, no empty imports or new starts');
}
