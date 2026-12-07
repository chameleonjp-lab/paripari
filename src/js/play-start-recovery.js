// Read-only discovery for the shared counter. Do not initialize empty databases,
// mint IDs, or load networking code until there is evidence worth resuming.
const JOURNAL='chameleonjp-lab-play-start-fallback-v1';
const OUTBOX='chameleonjp-lab-play-start-batch-v2';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const slug=/^[a-z0-9][a-z0-9_-]{0,79}$/;

function scan(factory,name,store,match) {
  return new Promise(resolve=>{
    let request;
    try { request=factory.open(name); } catch { resolve(false);return; }
    request.onupgradeneeded=()=>request.transaction.abort();
    request.onerror=request.onblocked=()=>resolve(false);
    request.onsuccess=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains(store)){db.close();resolve(false);return;}
      let tx, cursor, found=false;
      try {
        tx=db.transaction(store,'readonly');
        cursor=tx.objectStore(store).openCursor();
      } catch { db.close();resolve(false);return; }
      const finish=ok=>{db.close();resolve(ok);};
      tx.onabort=tx.onerror=()=>finish(false);
      tx.oncomplete=()=>finish(found);
      cursor.onsuccess=()=>{
        const row=cursor.result;
        if(!row)return;
        if(match(row.value)){found=true;return;}
        row.continue();
      };
    };
  });
}

export async function hasPendingPlayStartJournal(host=globalThis) {
  let factory;
  try { factory=host.indexedDB; } catch { return false; }
  if(!factory)return false;
  let previouslyUsed=false;
  const journaled=await scan(factory,JOURNAL,'receipts',row=>{
    if(row?.id==='batch-used'&&row.used===true){previouslyUsed=true;return false;}
    return typeof row?.id==='string'&&uuid.test(row.id)&&typeof row.slug==='string'&&slug.test(row.slug)
      &&typeof row.mode==='string'&&slug.test(row.mode)&&Number.isSafeInteger(row.time)&&row.time>=0
      &&typeof row.batch==='boolean';
  });
  if(journaled)return true;
  if(!previouslyUsed)return false;
  return scan(factory,OUTBOX,'buckets',row=>Number.isSafeInteger(row?.total)&&Number.isSafeInteger(row.ack)
    &&row.total>row.ack&&!row.terminal);
}
