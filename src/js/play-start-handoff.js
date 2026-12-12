import { hasPendingPlayStartJournal } from "./play-start-recovery.js";

// Game-local receipts only; no scores or player names. Opening for a read may
// not create an empty database. Old clients can still use the localStorage path.
const name = 'chameleonjp-lab:pre-client-start-backup:v1:paripari';
const storeName = 'receipts';

function createPlayStartBackup(host) {
  function open(create){
    return new Promise((resolve,reject)=>{
      // Browser storage can become readable again within the same tab.
      const factory=host.indexedDB;
      if(!factory){
        if(create)reject(Error('start backup unavailable'));
        else resolve(null);
        return;
      }
      const request=factory.open(name);
      let missing=false,blocked=false;
      request.onupgradeneeded=()=>{
        if(!create){missing=true;request.transaction.abort();return;}
        request.result.createObjectStore(storeName);
      };
      request.onblocked=()=>{blocked=true;reject(Error('start backup blocked'));};
      request.onerror=()=>missing?resolve(null):reject(request.error);
      request.onsuccess=()=>{
        if(blocked){request.result.close();return;}
        resolve(request.result);
      };
    });
  }
  async function run(mode,create,apply){
    const db=await open(create);
    if(!db)return undefined;
    try {
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction(storeName,mode);
        let value;
        tx.onabort=()=>reject(tx.error??Error('start backup aborted'));
        tx.oncomplete=()=>resolve(value);
        apply(tx.objectStore(storeName),v=>{value=v;});
      });
    } finally {db.close();}
  }
  return {
    put(id,raw){
      return run('readwrite',true,store=>{
        const old=store.get(id);
        old.onsuccess=()=>{
          if(old.result===undefined)store.add(raw,id);
          else if(old.result!==raw)store.transaction.abort();
        };
      });
    },
    list(){
      return run('readonly',false,(store,result)=>{
        const rows=[],req=store.openCursor();
        req.onsuccess=()=>{
          const c=req.result;
          if(!c){result(rows);return;}
          rows.push([c.key,c.value]);c.continue();
        };
      }).then(rows=>rows??[]);
    },
    get(id){
      return run('readonly',false,(store,result)=>{
        const request=store.get(id);
        request.onsuccess=()=>result(request.result);
      });
    },
    removeIfEqual(id,raw){
      return run('readwrite',false,store=>{
        const old=store.get(id);
        old.onsuccess=()=>{if(old.result===raw)store.delete(id);};
      });
    },
  };
}

const slug = "paripari";
const keyPrefix = "paripari:play-start-handoff:v1:";
const sharedURL = (globalThis.location?.origin === "https://chameleonjp.com" ? "https://chameleonjp.com/chameleonjp_lab/play-start.js" : "https://chameleonjp-lab.github.io/chameleonjp_lab/play-start.js");
const officialPath = "/paripari/";
const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createPlayStartHandoff(win, {
  enabled = typeof win?.location?.pathname === "string" &&
    (win.location.origin === "https://chameleonjp-lab.github.io" || win.location.origin === "https://chameleonjp.com") && win.location.pathname.replace(/index\.html$/, "") === officialPath,
  now = Date.now,
  load = attempt => import(/* @vite-ignore */ sharedURL + "?handoff=paripari-v1-" + attempt),
} = {}) {
  if (!enabled) return {record() {}, flush() {}};
  const memory = new Map();
  const createdHere = new Set();
  const backup = createPlayStartBackup(win);
  const backed = new Map();
  const putting = new Map();
  const conflicts = new Set();
  const storageDeferred = new Set();
  const volatileReceipts = new Set();
  let storageTimer, storageDelay = 1000;
  let restoring, sharedProof = false, lastModuleCouldConfirm;
  let scanRetryAt = 0, scanFailures = 0, scanArmedFor = 0;
  let module;
  let task;
  let timer;
  let retryAt = 0;
  let failures = 0;
  let imports = 0;
  let followup = false;
  function report(code) {
    try { win.dispatchEvent(new CustomEvent("paripari-count-warning", {detail:{code}})); } catch {}
  }
  function readReceipt(raw) {
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    const startedAt = typeof parsed === "number" ? parsed : parsed?.startedAt;
    if (!Number.isSafeInteger(startedAt) || startedAt < 0) throw new Error("Invalid start");
    return {startedAt, legacyAttempted:parsed?.legacyAttempted === true};
  }
  function persist(id, receipt) {
    try {
      const serialized = JSON.stringify(receipt);
      win.localStorage.setItem(keyPrefix + id, serialized);
      return win.localStorage.getItem(keyPrefix + id) === serialized;
    } catch { report("start_storage_write_failed"); }
    return false;
  }
  function remember(id, receipt) {
    const previous = memory.get(id);
    memory.set(id, {startedAt:previous?.startedAt ?? receipt.startedAt,
      legacyAttempted:previous?.legacyAttempted === true || receipt.legacyAttempted});
  }
  function recover() {
    try {
      const storage = win.localStorage;
      for (const key of Array.from({length:storage.length}, (_, pos) => storage.key(pos))) {
        if (!key?.startsWith(keyPrefix)) continue;
        const id = key.slice(keyPrefix.length);
        try {
          const receipt = readReceipt(storage.getItem(key));
          if (pattern.test(id) && receipt) remember(id,receipt);
          else if (receipt) report("invalid_start_retained");
        } catch { report("invalid_start_retained"); }
      }
    } catch { report("start_storage_read_failed"); }
  }
  function retainInBackup(id,receipt) {
    if(!backup||putting.has(id))return;
    const raw=JSON.stringify(receipt);
    const write=backup.put(id,raw).then(()=>{
      backed.set(id,raw);
      volatileReceipts.delete(id);
    })
      .catch(()=>report("start_backup_write_failed")).finally(()=>{
        putting.delete(id);
        armStorageRecovery();
      });
    putting.set(id,write);
  }
  function armStorageRecovery() {
    if (!volatileReceipts.size) {
      if (storageTimer !== undefined) win.clearTimeout(storageTimer);
      storageTimer=undefined;
      storageDelay=1000;
    } else if (storageTimer === undefined && [...volatileReceipts].some(id=>!putting.has(id))) {
      storageTimer=win.setTimeout(()=>{
        storageTimer=undefined;
        storageDelay=Math.min(60_000,storageDelay*2);
        void flush();
      }, storageDelay);
    }
  }
  function restoreVolatileReceipts() {
    for (const id of volatileReceipts) {
      const receipt=memory.get(id);
      if (!receipt || conflicts.has(id)) {
        volatileReceipts.delete(id);
        continue;
      }
      if (putting.has(id)) continue;
      try {
        const raw=win.localStorage.getItem(keyPrefix+id);
        let prior;
        try { prior=readReceipt(raw); }
        catch {
          conflicts.add(id);
          report("invalid_start_retained");
          volatileReceipts.delete(id);
          continue;
        }
        if (prior && prior.startedAt!==receipt.startedAt) {
          conflicts.add(id);
          report("start_backup_identity_conflict");
          volatileReceipts.delete(id);
          continue;
        }
        if (prior) remember(id,prior);
        if (prior || persist(id,receipt)) {
          volatileReceipts.delete(id);
          continue;
        }
      } catch { /* The backup may be available even when LocalStorage is not. */ }
      retainInBackup(id,receipt);
    }
    armStorageRecovery();
  }
  function recoverBackup() {
    if(!backup)return;
    restoring ??= (async()=>{
      await Promise.all([...putting.values()]);
      for(const [id,raw] of await backup.list()){
        try{
          const receipt=readReceipt(raw);
          if(!pattern.test(id)||!receipt||typeof raw!=="string")continue;
          if(memory.has(id)&&memory.get(id).startedAt!==receipt.startedAt){
            conflicts.add(id);report("start_backup_identity_conflict");continue;
          }
          backed.set(id,raw);
          remember(id,receipt);
        }catch{report("invalid_start_retained");}
      }
      if(!module&&win.navigator.onLine!==false&&!needsSharedResume()) sharedProof=await hasPendingPlayStartJournal(win);
      scanRetryAt=0;
      scanFailures=0;
      return true;
    })().catch(()=>{
      report("start_backup_read_failed");
      scanRetryAt=now()+Math.min(900_000,15_000*2**scanFailures);
      scanFailures=Math.min(6,scanFailures+1);
      return false;
    }).finally(()=>{restoring=undefined;});
    return restoring;
  }
  function canReadLocal() {
    try {return !!win.localStorage&&typeof win.localStorage.length==="number";}
    catch{return false;}
  }
  const hasDurableTransfer=()=>typeof module?.recordPlayStart?.durable==='function';
  function canHandoff(id) {
    // The synchronous shared API cannot promise that its own asynchronous
    // fallback has committed. Keep our durable copy rather than retry forever.
    return !conflicts.has(id)&&(!backed.has(id)||canReadLocal()||hasDurableTransfer());
  }
  function record(existing) {
    let id = existing;
    try { if (!id) id = win.crypto.randomUUID(); } catch {}
    if (!pattern.test(id ?? "")) { report("start_uuid_unavailable"); return; }
    let raw = null;
    try { raw = win.localStorage.getItem(keyPrefix + id); }
    catch { report("start_storage_read_failed"); }
    try {
      const receipt = readReceipt(raw);
      if (receipt) remember(id,receipt);
    } catch { report("invalid_start_retained"); return; }
    if (!memory.has(id)) {
      const receipt = {startedAt:now(), legacyAttempted:false};
      createdHere.add(id);
      memory.set(id,receipt);
      if (!persist(id,receipt)) {
        volatileReceipts.add(id);
        retainInBackup(id,receipt);
      }
    }
    void flush();
  }
  async function legacyOnce(module,id) {
    const attempt = () => {
      try {
        const persisted = readReceipt(win.localStorage.getItem(keyPrefix + id));
        if (persisted) remember(id,persisted);
        else if (!createdHere.has(id)) return;
      } catch { if (!createdHere.has(id)) return; }
      const receipt = memory.get(id);
      if (!receipt || receipt.legacyAttempted) return;
      // Mark before invoking: if this tab closes between them, retain the
      // original and wait for a version that can confirm durable ownership.
      const legacyReceipt = {...receipt,legacyAttempted:true};
      // An unrecorded owner marker could cross into batching after a reload.
      if (!persist(id,legacyReceipt)) return;
      memory.set(id,legacyReceipt);
      return module.recordPlayStart(slug,{id,mode:"default",startedAt:receipt.startedAt});
    };
    if (win.navigator.locks?.request)
      await win.navigator.locks.request(keyPrefix+id,{ifAvailable:true},lock=>lock ? attempt() : undefined);
    else if (createdHere.has(id)) await attempt();
  }
  function needsSharedResume() {
    if (module) return false;
    if (sharedProof) return true;
    try {
      if (win.localStorage.getItem("chameleonjp-lab:play-start-batch-used:v2") === "1") return true;
      for (let i=0; i<win.localStorage.length; i++) {
        const key=win.localStorage.key(i);
        if (key?.startsWith("chameleonjp-lab:play-start:v1:")
          || key?.startsWith("chameleonjp-lab:play-start-retained:v2:")
          || key?.startsWith("chameleonjp-lab:play-start-batch-ingress:v2:")) return true;
      }
    } catch { /* A browser with restricted storage should still load the game. */ }
    return false;
  }
  function arm() {
    if (([...memory.keys()].some(id=>!conflicts.has(id)&&!storageDeferred.has(id)
      &&(canHandoff(id)||(backed.has(id)&&lastModuleCouldConfirm!==false))) || needsSharedResume()) && win.navigator.onLine !== false)
      timer = win.setTimeout(flush, Math.max(1000, retryAt-now()));
  }
  function armScan() {
    const online=win.navigator.onLine!==false;
    if(online&&scanArmedFor===scanRetryAt)return;
    win.clearTimeout(timer);
    scanArmedFor=online?scanRetryAt:0;
    if(online)timer=win.setTimeout(()=>{
      scanArmedFor=0;
      return flush();
    },Math.max(1000,scanRetryAt-now()));
  }
  function flush() {
    if (task) return flushRecovered();
    restoreVolatileReceipts();
    if (now()<scanRetryAt){armScan();return;}
    if(scanArmedFor){win.clearTimeout(timer);scanArmedFor=0;}
    return recoverBackup().then(complete=>{
      // A failed scan cannot prove that a local ID has no second copy.
      // Do not transfer until we can compare the durable receipts.
      if(!complete){armScan();return;}
      return flushRecovered();
    });
  }
  function flushRecovered() {
    if (task) { followup = true; return task; }
    win.clearTimeout(timer);
    recover();
    if (win.navigator.onLine === false || (!memory.size && !needsSharedResume())) return;
    if (now() < retryAt) { arm(); return; }
    task = (async () => {
      module ??= await load(imports);
      if (typeof module.recordPlayStart !== "function") throw new Error("Shared handoff export unavailable");
      lastModuleCouldConfirm=hasDurableTransfer();
      if (module.PLAY_START_DURABLE_HANDOFF !== 1) {
        // A one-argument historical module creates its own random ID. Calling
        // it would count again once our retained receipt reaches the new module.
        const legacyAcceptsId = Object.hasOwn(module,"PLAY_START_LEGACY_UUID")
          ? module.PLAY_START_LEGACY_UUID === 1
          : module.recordPlayStart.length >= 2;
        if (!legacyAcceptsId) {
          report("legacy_handoff_uuid_unsupported");
          throw new Error("Shared legacy UUID support unavailable");
        }
        for (const id of memory.keys()) {
          if(backed.has(id)||conflicts.has(id))continue;
          try { await legacyOnce(module,id); }
          catch { report("legacy_handoff_deferred"); }
        }
        throw new Error("Shared durable acknowledgement unavailable");
      }
      let deferred=false;
      for (const id of memory.keys()) {
        if(!canHandoff(id))continue;
        const handoff = async () => {
          let snapshot;
          try { snapshot=win.localStorage.getItem(keyPrefix+id); }
          catch { report("start_storage_read_failed"); }
          try {
            const latest=readReceipt(snapshot??null);
            if(latest){
              if(memory.get(id)?.startedAt!==latest.startedAt){
                conflicts.add(id);report("start_backup_identity_conflict");return;
              }
              remember(id,latest);
            }else if(snapshot===null&&!createdHere.has(id)&&!backed.has(id)){
              memory.delete(id);return;
            }
          }catch{conflicts.add(id);report("invalid_start_retained");return;}
          if(backed.has(id)){
            // Another tab may have durably transferred this entry while
            // this tab was loading the shared module. Check inside the lock.
            const cached=backed.get(id);
            const current=await backup.get(id);
            if(current===undefined){
              backed.delete(id);
              if(typeof snapshot!=="string"){
                memory.delete(id);
                createdHere.delete(id);
                return;
              }
            }else if(current!==cached){
              conflicts.add(id);report("start_backup_identity_conflict");return;
            }
          }
          const receipt = memory.get(id);
          if (!receipt) return;
          const request = {id,mode:"default",startedAt:receipt.startedAt};
          if (receipt.legacyAttempted) request.legacyOwned = true;
          const indexedDbTransfer=backed.has(id)&&hasDurableTransfer();
          if(backed.has(id)&&!indexedDbTransfer){
            if(persist(id,receipt))snapshot=JSON.stringify(receipt);
            else{
              // A readable store can still reject writes (for example quota).
              // Retry on a later page lifecycle rather than sending forever.
              storageDeferred.add(id);return;
            }
          }
          storageDeferred.delete(id);
          const ownership=indexedDbTransfer
            ? await module.recordPlayStart.durable(slug,request)
            : await module.recordPlayStart(slug,request);
          if (ownership !== true)
            throw new Error("Shared durable acknowledgement unavailable");
          // Clear only this copy, after the shared code proved durable ownership.
          try {
            if(typeof snapshot==="string"&&win.localStorage.getItem(keyPrefix+id)===snapshot)
              win.localStorage.removeItem(keyPrefix+id);
          }
          catch { report("start_storage_cleanup_failed"); }
          const raw=backed.get(id);
          if(raw!==undefined){
            try {await backup.removeIfEqual(id,raw);backed.delete(id);}
            catch {report("start_backup_cleanup_failed");}
          }
          memory.delete(id);
          createdHere.delete(id);
          volatileReceipts.delete(id);
          armStorageRecovery();
        };
        try {
          if (win.navigator.locks?.request)
            await win.navigator.locks.request(keyPrefix+id,{ifAvailable:true},lock=>lock ? handoff() : undefined);
          else await handoff();
        }catch{deferred=true;}
      }
      if(deferred){
        failures=Math.min(6,failures+1);
        retryAt=now()+Math.min(15*60_000,15_000*2**failures);
        report("start_handoff_deferred");
        return;
      }
      failures = 0;
      retryAt = 0;
    })().catch(() => {
      failures=Math.min(6,failures+1);
      retryAt=now()+Math.min(15*60_000,15_000*2**failures);
      // A failed module load can stick to its URL in the browser module map.
      // A new URL is attempted only after the backoff (never per game frame).
      imports++;
      module=undefined;
      report("start_handoff_deferred");
    }).finally(() => {
      task=undefined;
      if (followup) { followup=false; void flush(); }
      else arm();
    });
    return task;
  }
  win.addEventListener("online", flush);
  win.addEventListener("pageshow", flush);
  win.addEventListener("pagehide", flush);
  win.document?.addEventListener("visibilitychange",()=>{if(win.document.visibilityState==="visible")void flush();});
  void flush();
  return {record, flush};
}
