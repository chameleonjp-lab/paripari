import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
const origin='https://chameleonjp-lab.github.io';
const begin=Date.parse('2026-12-06T14:59:59Z');
const id='93f1e99b-1546-4a6f-8870-001123456789';
const rankedStartId='a18a1d7d-e292-4618-a8ed-51b8ef535a5c';
const modernId='93f1e99b-1546-4a6f-8870-001123456790';
const root=fileURLToPath(new URL('..',import.meta.url));
const dbName='chameleonjp-lab:pre-client-start-backup:v1:paripari';
async function main(){
 const engine=(process.env.PW_BROWSER||process.env.BROWSER_ENGINE)==='webkit'?webkit:chromium;
 const browser=await (engine===webkit?webkit.launch():chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']}));
 const context=await browser.newContext({serviceWorkers:'block'});
 const unexpected=[];
 try{
  const source=await readFile(resolve(root,'src/js/play-start-handoff.js'),'utf8');
  const recovery=await readFile(resolve(root,'src/js/play-start-recovery.js'),'utf8');
  const main=await readFile(resolve(root,'src/js/main.js'),'utf8');
  let start=main.slice(main.indexOf('function startNormalRun()'),main.indexOf('function startNamedGame()'));
  if(process.env.TEST_BASELINE){start=process.env.TEST_BASELINE;}
  const html=`<script type="module">
   import {createPlayStartHandoff} from "/play-start-handoff.js";
   window.calls=[];window.confirmed=[];window.loads=0;window.events={timers:0};
   let activeRun,playerName='fixture named player';
   function createRun(name){return {name,startId:window.rankedStartId};}
   function startRun(run){window.rankingStarts.push({name:run.name,startId:run.startId});return Promise.resolve({});}
   function callRankingRpc(){throw Error('fixture must not contact ranking');}
   const game={start(mode){
     if(window.failInitialization)throw Error('isolated renderer initialization failure');
     window.gameStarts.push(mode);
   }};
   window.rankingStarts=[]; window.gameStarts=[];
   const loadPlayCounter=async()=>{if(!navigator.onLine)throw Error('no network'); return {recordPlayStart(){}};};
   const playCounter=window.handoff=createPlayStartHandoff({
    get localStorage(){if(window.denied)throw new DOMException('fixture denies storage','SecurityError');return window.localStorage;},
    indexedDB,crypto,navigator:{locks:window.navigator.locks,get onLine(){return !window.offline;}},document,
    addEventListener:window.addEventListener.bind(window),dispatchEvent:window.dispatchEvent.bind(window),
    clearTimeout(){},setTimeout(){window.events.timers++;return 1;},
   },{enabled:true,now:()=>window.clock,
      load:async()=>{
       window.loads++;
       if(window.pauseImport) await new Promise(resolve=>window.resumeImport=resolve);
       if(window.flaky && window.loads===1) throw new Error("Fixture first import stalled");
       const recordPlayStart=(slug,options)=>{
        const receipt={slug,options};window.calls.push(receipt);
        if(options.id===window.heldId){
         if(window.finishAck) return false;
         return new Promise(resolve=>window.finishAck=resolve);
        }
        if(options.id===window.deferId)throw Error('isolated receipt failure');
        if(!window.acknowledge)return false;
        window.confirmed.push(receipt);return true;
       };
       if(window.modern)recordPlayStart.durable=async (slug,options)=>{
         window.calls.push({slug,options});
         const committed=window.pauseImport || await new Promise(resolve=>window.finishSharedSave=resolve);
         if(committed)window.confirmed.push({slug,options});
         return committed;
       };
       return {PLAY_START_DURABLE_HANDOFF:1,recordPlayStart};
      }
   });
   ${start}
   window.startActualNormalPlay=startNormalRun;
   </script>`;
  await context.routeWebSocket('**/*', ws=>ws.close());
  await context.route('**/*',route=>{
   const u=new URL(route.request().url());
   if(u.origin===origin){
    if(u.pathname==='/fixture')return route.fulfill({contentType:'text/html',body:html});
    if(u.pathname==='/play-start-recovery.js')return route.fulfill({contentType:'text/javascript',body:recovery});
    if(u.pathname==='/play-start-handoff.js')
      return route.fulfill({contentType:'text/javascript',body:source});
    if(u.pathname==='/favicon.ico')return route.fulfill({status:204});
   }
   unexpected.push(u.href);return route.abort();
  });
  await context.addInitScript(({begin})=>{
   const p=new URLSearchParams(location.search);
   window.denied=p.has('denied');
   window.offline=p.has('offline');
   window.acknowledge=!p.has('later');
   window.modern=p.has('modern');
   window.flaky=p.has('flaky');
   window.pauseImport=p.has('pauseImport');
   window.blockProbe=p.has('blockProbe');
   if(window.blockProbe){
     const get=IDBObjectStore.prototype.get;
     IDBObjectStore.prototype.get=function(...args){
       if(window.blockProbe&&this.name==='receipts'&&this.transaction.db.name==='chameleonjp-lab:pre-client-start-backup:v1:paripari')
         throw new DOMException('fixture blocks point read','InvalidStateError');
       return get.apply(this,args);
     };
   }
   window.clock=begin+(p.has('later')?120000:0);
  },{begin});
  async function open(query,settle=true){const page=await context.newPage();await page.goto(origin+'/fixture?'+query);await page.waitForFunction(()=>window.handoff);if(settle)await page.evaluate(()=>window.handoff.flush());return page;}
  const empty=await open('denied');
  assert.deepEqual(await empty.evaluate(()=>({calls,loads})),{calls:[],loads:0});
  await empty.close();

  const failed=await open('denied');
  const failure=await failed.evaluate(async id=>{
   window.rankedStartId=id;
   window.failInitialization=true;
   let error;
   try { window.startActualNormalPlay(); } catch (err) { error=err.message; }
   await handoff.flush();
   return {error,rankingStarts,gameStarts,calls,loads};
  },rankedStartId);
  assert.deepEqual(failure,{error:'isolated renderer initialization failure',rankingStarts:[],gameStarts:[],calls:[],loads:0},
   'a failed start may not write either the ranking or the common ledger');
  console.log("Failed normal initialization: zero ranking starts and zero common starts.");
  await failed.close();

  const first=await open('denied&offline');
  await first.evaluate(async({id,rankedStartId})=>{
   Object.defineProperty(crypto,'randomUUID',{configurable:true,value:()=>id});
   window.rankedStartId=rankedStartId;
   window.startActualNormalPlay();
   await handoff.flush();
  },{id,rankedStartId});
  assert.deepEqual(await first.evaluate(()=>({rankingStarts,gameStarts})),{rankingStarts:[{name:'fixture named player',startId:rankedStartId}],gameStarts:['normal']});
  assert.deepEqual(await first.evaluate(()=>({calls,loads})),{calls:[],loads:0});
  await first.close();

  const resumed=await open('denied&later');
  const storedKeys=await resumed.evaluate(async name=>{
    const request=indexedDB.open(name);
    const db=await new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    try {
      const all=db.transaction('receipts').objectStore('receipts').getAllKeys();
      return await new Promise((resolve,reject)=>{all.onsuccess=()=>resolve(all.result);all.onerror=()=>reject(all.error);});
    } finally {db.close();}
  },dbName);
  assert.deepEqual(storedKeys,[rankedStartId],'ranked and shared records must name the same physical play');
  const stored=page=>page.evaluate(async name=>{
   const req=indexedDB.open(name);
   const db=await new Promise((r,j)=>{req.onsuccess=()=>r(req.result);req.onerror=()=>j(req.error);});
   try{
    const q=db.transaction('receipts','readonly').objectStore('receipts').getAll();
    return await new Promise((r,j)=>{q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
   }finally{db.close();}
  },dbName);
  assert.deepEqual((await stored(resumed)).map(JSON.parse),[{startedAt:begin,legacyAttempted:false}]);
  assert.deepEqual(await resumed.evaluate(()=>({calls,timers:events.timers})),{calls:[],timers:0});
  await resumed.evaluate(async()=>{
     window.denied=false;
     window.dispatchEvent(new Event('online'));
     await handoff.flush();
  });
  const receipt={slug:'paripari',options:{id:rankedStartId,mode:'default',startedAt:begin}};
  assert.deepEqual(await resumed.evaluate(()=>({calls,confirmed})),{calls:[receipt],confirmed:[]});
  assert.equal((await stored(resumed)).length,1,'no durable acknowledgment means backup stays');
  await resumed.evaluate(async()=>{
    window.acknowledge=true;
    await handoff.flush(); // immediate retry must respect backoff
  });
  assert.equal(await resumed.evaluate(()=>calls.length),1);
  await resumed.evaluate(async()=>{window.clock+=61_000;await handoff.flush();});
  assert.deepEqual(await resumed.evaluate(()=>({calls,confirmed})),{calls:[receipt,receipt],confirmed:[receipt]});
  assert.equal((await stored(resumed)).length,0);
  await resumed.close();
  const cleared=await open('later');
  assert.deepEqual(await cleared.evaluate(()=>({calls,loads})),{calls:[],loads:0});
  await cleared.close();
  const restricted=await open('denied&offline');
  await restricted.evaluate(async id=>{handoff.record(id);await handoff.flush();},modernId);
  await restricted.close();
  const modern=await open('denied&later&modern',false);
  await modern.waitForFunction(()=>typeof window.finishSharedSave==='function');
  assert.equal((await stored(modern)).length,1,'the sender must preserve its copy while the shared write is pending');
  const modernReceipt={slug:'paripari',options:{id:modernId,mode:'default',startedAt:begin}};
  await modern.evaluate(async()=>{window.finishSharedSave(false);await handoff.flush();});
  assert.equal((await stored(modern)).length,1,'a shared write failure does not acknowledge or remove the original');
  assert.ok(await modern.evaluate(()=>events.timers>0),'a known durable API should arm a bounded retry even with localStorage denied');
  await modern.evaluate(()=>{window.clock+=61_000;void handoff.flush();});
  await modern.waitForFunction(()=>calls.length===2);
  await modern.evaluate(async()=>{window.finishSharedSave(true);await handoff.flush();});
  assert.deepEqual(await modern.evaluate(()=>({calls,confirmed,denied})),{calls:[modernReceipt,modernReceipt],confirmed:[modernReceipt],denied:true});
  assert.equal((await stored(modern)).length,0,'a committed shared write permits removing only the old copy');
  await modern.close();
  {
  // Tab B has already read the backup, but A commits before B acquires
  // the per-ID lock. The old cached receipt must not be transferred again.
  const raceId='93f1e99b-1546-4a6f-8870-0011234567e5';
  const seedRace=await open('denied&offline');
  await seedRace.evaluate(async id=>{handoff.record(id);await handoff.flush();},raceId);
  await seedRace.close();
  const stale=await open('denied&later&modern&pauseImport',false);
  await stale.waitForFunction(()=>typeof window.resumeImport==='function');
  const owner=await open('denied&later&modern',false);
  await owner.waitForFunction(()=>typeof window.finishSharedSave==='function');
  await owner.evaluate(async()=>{window.finishSharedSave(true);await handoff.flush();});
  assert.deepEqual(await owner.evaluate(()=>confirmed),[{slug:'paripari',options:{id:raceId,mode:'default',startedAt:begin}}]);
  assert.deepEqual(await stored(owner),[]);
  await stale.evaluate(async()=>{window.resumeImport();await handoff.flush();});
  assert.deepEqual(await stale.evaluate(()=>calls),[],'stale tab must not submit the receipt after a different tab commits it');
  await owner.close();
  await stale.close();
  // A different value under the same key cannot be assumed to be the
  // previously read start. Retain it untouched and let a fresh tab read it.
  const conflictId='93f1e99b-1546-4a6f-8870-0011234567e6';
  const seedConflict=await open('denied&offline');
  await seedConflict.evaluate(async id=>{handoff.record(id);await handoff.flush();},conflictId);
  const conflicted=await open('denied&later&modern&pauseImport',false);
  await conflicted.waitForFunction(()=>typeof window.resumeImport==='function');
  const updated={startedAt:begin+1000,legacyAttempted:false};
  await seedConflict.evaluate(async ({name,id,value})=>{
    const req=indexedDB.open(name);
    const db=await new Promise((r,j)=>{req.onsuccess=()=>r(req.result);req.onerror=()=>j(req.error);});
    try {
      await new Promise((r,j)=>{
        const tx=db.transaction('receipts','readwrite');
        tx.oncomplete=r;tx.onabort=()=>j(tx.error);
        tx.objectStore('receipts').put(JSON.stringify(value),id);
      });
    } finally {db.close();}
  },{name:dbName,id:conflictId,value:updated});
  await conflicted.evaluate(async()=>{window.resumeImport();await handoff.flush();});
  assert.deepEqual(await conflicted.evaluate(()=>calls),[],'a changed on-disk identity must not use a stale snapshot');
  assert.deepEqual((await stored(seedConflict)).map(JSON.parse),[updated]);
  await conflicted.close();
  await seedConflict.close();
  const fresh=await open('denied&later&modern',false);
  await fresh.waitForFunction(()=>typeof window.finishSharedSave==='function');
  await fresh.evaluate(async()=>{window.finishSharedSave(true);await handoff.flush();});
  assert.deepEqual(await fresh.evaluate(()=>confirmed),[{slug:'paripari',options:{id:conflictId,mode:'default',startedAt:begin+1000}}]);
  assert.deepEqual(await stored(fresh),[]);
  await fresh.close();
  console.log('PASS '+(engine===webkit?'WebKit':'Chromium')+': stale-tab commit not reissued; changed receipt kept and handed off by a fresh tab.');
  const unreadId='93f1e99b-1546-4a6f-8870-0011234567e7';
  const seedUnread=await open('denied&offline');
  await seedUnread.evaluate(async id=>{handoff.record(id);await handoff.flush();},unreadId);
  await seedUnread.close();
  const unread=await open('denied&later&modern&blockProbe');
  assert.deepEqual(await unread.evaluate(()=>calls),[],'a read failure is not a proof of absence');
  assert.deepEqual((await stored(unread)).map(JSON.parse),[{startedAt:begin,legacyAttempted:false}]);
  await unread.evaluate(()=>{window.blockProbe=false;window.clock+=61_000;void handoff.flush();});
  await unread.waitForFunction(()=>typeof window.finishSharedSave==='function');
  await unread.evaluate(async()=>{window.finishSharedSave(true);await handoff.flush();});
  assert.deepEqual(await unread.evaluate(()=>confirmed),[{slug:'paripari',options:{id:unreadId,mode:'default',startedAt:begin}}]);
  assert.deepEqual(await stored(unread),[]);
  await unread.close();
  console.log('PASS '+(engine===webkit?'WebKit':'Chromium')+': locked point-read failure retains the receipt until the next successful handoff.');
  }
  const flakyId='93f1e99b-1546-4a6f-8870-001123456791';
  const seeded=await open('denied&offline');
  await seeded.evaluate(async id=>{handoff.record(id);await handoff.flush();},flakyId);
  await seeded.close();
  const flaky=await open('denied&later&modern&flaky');
  assert.deepEqual(await flaky.evaluate(()=>({loads,calls})),{loads:1,calls:[]});
  assert.ok(await flaky.evaluate(()=>events.timers>0),'a failed first import must schedule a retry before capability is known');
  assert.equal((await stored(flaky)).length,1);
  await flaky.evaluate(async()=>{await handoff.flush();});
  assert.equal(await flaky.evaluate(()=>loads),1,'retry backoff stays in effect');
  await flaky.evaluate(()=>{window.clock+=61_000;void handoff.flush();});
  await flaky.waitForFunction(()=>typeof window.finishSharedSave==='function');
  await flaky.evaluate(async()=>{window.finishSharedSave(true);await handoff.flush();});
  assert.deepEqual(await flaky.evaluate(()=>confirmed),[{slug:'paripari',options:{id:flakyId,mode:'default',startedAt:begin}}]);
  assert.equal((await stored(flaky)).length,0);
  // The game backup is now empty. The next home must still wake the
  // shared sender using its own pending outbox marker, not a new play.
  await flaky.evaluate(async()=>{
    async function seed(name,store,entry,keyPath){
      const req=indexedDB.open(name,1);
      req.onupgradeneeded=()=>req.result.createObjectStore(store,{keyPath});
      const db=await new Promise((r,j)=>{req.onsuccess=()=>r(req.result);req.onerror=()=>j(req.error);});
      try{
        const tx=db.transaction(store,'readwrite');
        const done=new Promise((r,j)=>{tx.oncomplete=r;tx.onabort=()=>j(tx.error);});
        tx.objectStore(store).put(entry);await done;
      }finally{db.close();}
    }
    await seed('chameleonjp-lab-play-start-fallback-v1','receipts',{id:'batch-used',used:true},'id');
    await seed('chameleonjp-lab-play-start-batch-v2','buckets',{key:'fixture-pending',total:1,ack:0},'key');
  });
  await flaky.close();
  const markerOnly=await open('denied&later&modern');
  assert.deepEqual(await markerOnly.evaluate(()=>({loads,calls,denied})),{loads:1,calls:[],denied:true});
  await markerOnly.close();
  const stalled=await open('offline');
  const older='93f1e99b-1546-4a6f-8870-001123456792';
  const later='93f1e99b-1546-4a6f-8870-001123456793';
  const prefix='paripari:play-start-handoff:v1:';
  await stalled.evaluate(async ({older,later})=>{
   window.deferId=older;
   handoff.record(older);
   window.clock+=1000;
   handoff.record(later);
   window.offline=false;
   await handoff.flush();
  },{older,later});
  const read=await stalled.evaluate(({older,later,prefix})=>({confirmed,old:JSON.parse(localStorage.getItem(prefix+older))?.startedAt,next:localStorage.getItem(prefix+later)}),{older,later,prefix});
  assert.deepEqual(read,{confirmed:[{slug:'paripari',options:{id:later,mode:'default',startedAt:begin+1000}}],old:begin,next:null});
  await stalled.close();
  const a=await open('offline');
  const tab=await open('offline');
  const held='93f1e99b-1546-4a6f-8870-001123456794';
  await a.evaluate(held=>{
   window.heldId=held;handoff.record(held);
   window.offline=false;void handoff.flush();
  },held);
  await a.waitForFunction(()=>typeof window.finishAck==='function');
  await tab.evaluate(({prefix,held,begin})=>{
   localStorage.setItem(prefix+held,JSON.stringify({startedAt:begin,legacyAttempted:true}));
  },{prefix,held,begin});
  await a.waitForFunction(({prefix,held,begin})=>
   localStorage.getItem(prefix+held)===JSON.stringify({startedAt:begin,legacyAttempted:true}),
   {prefix,held,begin},{polling:50,timeout:5000});
  await a.evaluate(async()=>{finishAck(true);await handoff.flush();});
  const changed=await tab.evaluate(({prefix,held})=>JSON.parse(localStorage.getItem(prefix+held)),{prefix,held});
  assert.deepEqual(changed,{startedAt:begin,legacyAttempted:true});
  await a.close();await tab.close();
  assert.deepEqual(unexpected,[]);
  console.log('PASS '+(engine===webkit?'WebKit':'Chromium')+': original play receipt survives offline/denied tab close, sends once after durable handoff is possible, no external traffic.');
 }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
