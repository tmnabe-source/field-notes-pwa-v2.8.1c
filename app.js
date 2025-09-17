
const $=s=>document.querySelector(s);
const state={
  project:localStorage.getItem('fn_project')||'',
  locations:JSON.parse(localStorage.getItem('fn_locations')||'[]'),
  currentLocIdx:-1,
  currentSampleIdx:-1,
  defaultDir:null,
  track:null,
  dirty:false,
  autoSave:false,
  snapSinceSave:0
};

$('#project').value=state.project;
$('#project').addEventListener('input',()=>{state.project=$('#project').value;localStorage.setItem('fn_project',state.project);});

function saveAll(){ localStorage.setItem('fn_locations',JSON.stringify(state.locations)); }
function todayStr(d=new Date()){const y=d.getFullYear(),m=String(d.getMonth()+1).padStart(2,'0'),dd=String(d.getDate()).padStart(2,'0');return `${y}${m}${dd}`;}
function nowIso(){return new Date().toISOString().replace('T',' ').slice(0,19);}

function flash(){ const f=$('#flash'); f.style.opacity='1'; setTimeout(()=>f.style.opacity='0', 120); }
function toast(msg, ok=true, ms=1800){
  const box=$('#toast'); const el=document.createElement('div');
  el.className='toast-msg'+(ok?'':' err'); el.textContent=msg; box.appendChild(el);
  requestAnimationFrame(()=>el.classList.add('show'));
  setTimeout(()=>{ el.classList.remove('show'); setTimeout(()=>el.remove(), 220); }, ms);
  if(navigator.vibrate) try{ navigator.vibrate(ok?20:[10,40,10]); }catch{}
}
function updateMiniCounter(){
  const el=$('#miniCounter'); const loc=currentLoc();
  if(!loc){ el.textContent='Samples: 0 • Photos: 0'; return; }
  const samples=(loc.samples||[]).length;
  const photos=(loc.samples||[]).reduce((a,s)=>a+((s.images||[]).length),0);
  el.textContent=`Samples: ${samples} • Photos: ${photos}`;
}
function setDirty(v){ state.dirty=!!v; $('#dirtyBadge').textContent = state.dirty ? 'Unsaved' : 'Saved ✓'; }

function ppShow(title, rows){ $('#ppTitle').textContent=title||'Working…'; const body=$('#ppBody'); body.innerHTML=''; (rows||[]).forEach(r=>{
  const tr=document.createElement('tr'); tr.id='pp-'+r.id;
  const td1=document.createElement('td'); td1.className='rowHead'; td1.textContent=r.label;
  const td2=document.createElement('td'); td2.innerHTML='<div class="barWrap"><div class="bar" id="ppbar-'+r.id+'" style="width:'+(r.pct||0)+'%"></div></div>';
  const td3=document.createElement('td'); td3.className='pct'; td3.id='pppct-'+r.id; td3.textContent=Math.round(r.pct||0)+'%';
  tr.append(td1,td2,td3); body.append(tr);
}); $('#progressPanel').style.display='block'; }
function ppUpdate(id, pct, label){ if(label){ const h=$('#pp-'+id)?.querySelector('.rowHead'); if(h) h.textContent=label; }
  const bar=$('#ppbar-'+id), pctCell=$('#pppct-'+id); if(bar) bar.style.width=Math.max(0,Math.min(100,pct))+'%'; if(pctCell) pctCell.textContent=Math.round(Math.max(0,Math.min(100,pct)))+'%'; }
function ppHide(){ $('#progressPanel').style.display='none'; }

const DB='fn_idb', STORE='kv';
function idbOpen(){return new Promise((res,rej)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function idbGet(k){return idbOpen().then(db=>new Promise((res,rej)=>{const tx=db.transaction(STORE,'readonly');const st=tx.objectStore(STORE);const req=st.get(k);req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error);}));}
function idbSet(k,v){return idbOpen().then(db=>new Promise((res,rej)=>{const tx=db.transaction(STORE,'readwrite');const st=tx.objectStore(STORE);const req=st.put(v,k);req.onsuccess=()=>res();req.onerror=()=>rej(req.error);}));}
async function loadDefaultDir(){try{const h=await idbGet('defaultDir');if(h)state.defaultDir=h;}catch{}}
async function saveDefaultDir(handle){state.defaultDir=handle;await idbSet('defaultDir',handle);}

async function ensureRWPerm(dirHandle){
  if(!dirHandle) return false;
  const q=await dirHandle.queryPermission({mode:'readwrite'});
  if(q==='granted') return true;
  const r=await dirHandle.requestPermission({mode:'readwrite'});
  return r==='granted';
}

function newLocation(){
  const date=todayStr();
  const seq=state.locations.filter(l=>l.date===date).length+1;
  const locationId=`L${date}-${String(seq).padStart(3,'0')}`;
  const loc={locationId,date,note:$('#locNote').value||'',gps:{status:'GPS_FAILED'},samples:[],savedAt:null};
  state.locations.push(loc); state.currentLocIdx=state.locations.length-1; state.currentSampleIdx=-1;
  saveAll(); render(); acquireGPS(); status(`New location ${locationId}`); toast(`New location ${locationId}`); setDirty(true);
}
function closeAndSaveLocation(){ if(state.currentLocIdx<0){alert('No active location');return;} saveCloseFlow(); }
function nextSample(){ if(state.currentLocIdx<0){alert('Create a location first');return;} const loc=currentLoc(); const n=(loc.samples||[]).length+1; const sampleId=`${loc.locationId}-S${String(n).padStart(3,'0')}`; loc.samples.push({sampleId,note:'',images:[]}); state.currentSampleIdx=loc.samples.length-1; saveAll(); render(); status(`Next sample ${sampleId}`); toast(`Next sample ${sampleId}`); setDirty(true); }

let macroOn=false;
async function openCamera(){
  try{
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment', width:{ideal:1920}, height:{ideal:1080}}, audio:false});
    const track=stream.getVideoTracks()[0]; state.track=track;
    const caps=track.getCapabilities?.()||{};
    if(caps.zoom){
      const zr = $('#zoomRange'); zr.min = caps.zoom.min ?? 1; zr.max = caps.zoom.max ?? 1; zr.step = caps.zoom.step ?? 0.1;
      const init = caps.zoom.min ?? 1;
      await track.applyConstraints({advanced:[{zoom:init}]}).catch(()=>{});
      $('#zoomVal').textContent = (init||1).toFixed(1)+'x'; zr.value = init||1; $('#zoomRow').style.display = 'flex';
      zr.oninput = async (e)=>{ const val=parseFloat(e.target.value); $('#zoomVal').textContent = val.toFixed(1)+'x'; await track.applyConstraints({advanced:[{zoom:val}]}).catch(()=>{}); };
    } else { $('#zoomRow').style.display = 'none'; }
    const fm = caps.focusMode || [];
    if (fm.includes('continuous')) await track.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(()=>{});
    const v=$('#video'); v.srcObject=stream; await v.play();
    $('#btnSnap').disabled=false;
    toast('Camera ready');
  }catch(e){ alert('Camera not available: '+e.message); toast('Camera not available', false); }
}
async function toggleMacro(){
  const t=state.track; if(!t){ toast('Open camera first', false); return; }
  const caps=t.getCapabilities?.()||{};
  try{
    if(!macroOn){
      if('focusDistance' in caps){
        const min = caps.focusDistance.min ?? 0;
        await t.applyConstraints({advanced:[{focusMode: 'manual'}]}).catch(()=>{});
        await t.applyConstraints({advanced:[{focusDistance: min}]});
        macroOn=true;
      }else if((caps.focusMode||[]).includes('macro')){
        await t.applyConstraints({advanced:[{focusMode:'macro'}]});
        macroOn=true;
      }else{
        toast('Macro not supported on this device', false);
        return;
      }
      $('#btnMacro').classList.add('primary'); $('#btnMacro').classList.remove('outline'); toast('Macro ON');
    }else{
      if((caps.focusMode||[]).includes('continuous')){
        await t.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(()=>{});
      }
      macroOn=false;
      $('#btnMacro').classList.add('outline'); $('#btnMacro').classList.remove('primary'); toast('Macro OFF');
    }
  }catch{ toast('Macro switch failed', false); }
}

async function snap(){
  if(state.currentLocIdx<0){alert('Create a location first');return;}
  if(state.currentSampleIdx<0){nextSample();}
  const v=$('#video'); if(!v.videoWidth){alert('Camera not ready'); return;}
  flash(); if(navigator.vibrate) try{ navigator.vibrate(20); }catch{}
  const bmp=await createImageBitmap(v);
  const maxSide=1600; const scale=Math.min(1, maxSide/Math.max(bmp.width,bmp.height));
  const W=Math.round(bmp.width*scale), H=Math.round(bmp.height*scale);
  const cnv=$('#canvas'); cnv.width=W; cnv.height=H; cnv.getContext('2d').drawImage(bmp,0,0,W,H);
  const blob=await new Promise(r=>cnv.toBlob(r,'image/jpeg',0.85));
  const dataUrl=await new Promise((res,rej)=>{const fr=new FileReader(); fr.onload=()=>res(fr.result); fr.onerror=rej; fr.readAsDataURL(blob);});
  const loc=currentLoc(); const samp=loc.samples[state.currentSampleIdx];
  const img = {dataUrl,w:W,h:H,exifDate:null,captured_at:nowIso()};
  samp.images.push(img);
  saveAll(); render(); setDirty(true); toast('Captured ✓');
  state.snapSinceSave++;
  if(state.autoSave && state.snapSinceSave>=3){ state.snapSinceSave=0; autoSaveCheckpoint(); }
}

function acquireGPS(){
  if(!('geolocation' in navigator)){ gpsSet({status:'GPS_FAILED'}); return; }
  navigator.geolocation.getCurrentPosition(
    pos=>gpsSet({status:'OK',lat:pos.coords.latitude,lon:pos.coords.longitude,acc:pos.coords.accuracy}),
    _=>gpsSet({status:'GPS_FAILED'}),
    {enableHighAccuracy:true,timeout:8000,maximumAge:0}
  );
}
function gpsSet(g){ if(state.currentLocIdx<0) return; currentLoc().gps=g; saveAll(); render(); if(g.status==='OK') toast(`GPS ±${Math.round(g.acc)}m`); else toast('GPS failed', false); setDirty(true); }

function toLocationCSV(loc){
  const headers=['project','location_id','location_note','date','gps_lat','gps_lon','gps_accuracy_m','gps_status','sample_id','sample_note','image_index','image_filename','exif_datetime','captured_at'];
  const esc=s=>`"${String(s??'').replace(/"/g,'""')}"`;
  const rows=[]; (loc.samples||[]).forEach(s=>{ (s.images||[]).forEach((img,i)=>{
    const gps=loc.gps||{}; const fname=`${s.sampleId}-${String(i+1).padStart(2,'0')}.jpg`;
    rows.push([state.project,loc.locationId,loc.note||'',loc.date,
      gps.status==='OK'?gps.lat:'', gps.status==='OK'?gps.lon:'', gps.status==='OK'?gps.acc:'', gps.status||'GPS_FAILED',
      s.sampleId, s.note||'', i+1, fname, img.exifDate||'', img.captured_at||''].map(esc).join(','));
  }); });
  return [headers.join(','),...rows].join('\n')+'\n';
}

async function getOrPickDefaultDir(){
  if(!('showDirectoryPicker' in window)){ alert('File System Access API not supported on this device'); toast('Folder access not supported', false); return null; }
  if(state.defaultDir){ if(await ensureRWPerm(state.defaultDir)) return state.defaultDir; }
  const handle=await window.showDirectoryPicker();
  if(!(await ensureRWPerm(handle))){ alert('Permission denied for selected folder'); toast('Permission denied', false); return null; }
  await saveDefaultDir(handle); status('Default folder set.'); toast('Default folder set ✓'); return handle;
}

async function saveToDir(dir, loc, useExistingPanel=false){
  const proj=state.project||'project';
  const dateDir=await (await dir.getDirectoryHandle(proj,{create:true})).getDirectoryHandle(loc.date,{create:true});
  const locDir=await dateDir.getDirectoryHandle(loc.locationId,{create:true});

  const imgTotal=(loc.samples||[]).reduce((a,s)=>a+(s.images||[]).length,0);
  if(!useExistingPanel){
    ppShow('Saving to folder…', [
      {id:'csv', label:'Write CSV', pct:0},
      {id:'photos', label:`Save Photos (0/${imgTotal})`, pct: imgTotal?0:100}
    ]);
  }

  const csvName=`${loc.date}_${proj}_${loc.locationId}.csv`;
  const csvFile=await locDir.getFileHandle(csvName,{create:true});
  const wr=await csvFile.createWritable(); await wr.write(new Blob([toLocationCSV(loc)],{type:'text/csv'})); await wr.close();
  ppUpdate('csv',100);

  let done=0;
  for(const samp of loc.samples){
    let idx=1;
    for(const img of samp.images){
      const bin=await (await fetch(img.dataUrl)).blob();
      const imgName=`${samp.sampleId}-${String(idx++).padStart(2,'0')}.jpg`;
      const fh=await locDir.getFileHandle(imgName,{create:true});
      const w=await fh.createWritable(); await w.write(bin); await w.close();
      done++;
      const pct=imgTotal? (done/imgTotal*100):100;
      ppUpdate('photos', pct, `Save Photos (${done}/${imgTotal})`);
      pushLogRow({project:proj, sample:samp.sampleId, filename:imgName});
    }
  }
  if(!useExistingPanel) setTimeout(()=>ppHide(), 500);
  return {proj, locDir};
}

async function saveCloseFlow(){
  const dir=await getOrPickDefaultDir(); if(!dir) return;
  const loc=currentLoc(); if(!loc){alert('No active location');return;}
  const imgTotal=(loc.samples||[]).reduce((a,s)=>a+(s.images||[]).length,0);
  if(!imgTotal){ if(!confirm('No photos in this location. Save CSV only?')) return; }

  ppShow('Saving location…', [
    {id:'csv', label:'Write CSV', pct:0},
    {id:'photos', label:`Save Photos (0/${imgTotal})`, pct: imgTotal?0:100},
    {id:'json', label:'Write JSON', pct:0}
  ]);

  const {proj, locDir}=await saveToDir(dir, loc, true);

  const jsonName = `${loc.date}_${proj}_${loc.locationId}.json`;
  const jh = await locDir.getFileHandle(jsonName, {create:true});
  const jw = await jh.createWritable();
  const payload = {project: state.project, location: loc};
  await jw.write(new Blob([JSON.stringify(payload,null,2)], {type:'application/json'}));
  await jw.close();
  ppUpdate('json', 100);

  setTimeout(()=>ppHide(), 500);

  loc.savedAt = nowIso(); setDirty(false);
  state.currentLocIdx=-1; state.currentSampleIdx=-1;
  saveAll(); render(); toast('Location saved & closed ✓');
}

async function autoSaveCheckpoint(){
  const dir = await (state.defaultDir && await ensureRWPerm(state.defaultDir) ? state.defaultDir : null);
  if(!dir) return;
  const loc=currentLoc(); if(!loc) return;
  await saveToDir(dir, loc);
  setDirty(false);
}

function renderGallery(){
  const g=$('#gallery'); g.innerHTML='';
  const loc=currentLoc(); if(!loc || state.currentSampleIdx<0){ return; }
  const samp=loc.samples[state.currentSampleIdx];
  (samp.images||[]).forEach((img,i)=>{
    const div=document.createElement('div'); div.className='thumb enter';
    const im=new Image(); im.src=img.dataUrl; im.alt=samp.sampleId; div.append(im);
    const badge=document.createElement('div'); badge.className='badge'; badge.textContent=`${samp.sampleId}`; div.append(badge);
    div.addEventListener('click',()=>openViewer(img.dataUrl));
    g.append(div); requestAnimationFrame(()=>div.classList.add('show'));
  });
}

function openViewer(src){ $('#viewerImg').src=src; $('#viewer').classList.add('open'); }
function closeViewer(){ $('#viewer').classList.remove('open'); $('#viewerImg').src=''; }

function pushLogRow({project,sample,filename}){
  const body=$('#logBody');
  const tr=document.createElement('tr');
  tr.innerHTML=`<td>${project}</td><td>${sample}</td><td>${filename}</td>`;
  body.prepend(tr);
  while(body.children.length>20){ body.removeChild(body.lastChild); }
}

function render(){
  if(state.currentLocIdx>=0){
    const loc=currentLoc(); const gps=loc.gps||{};
    $('#locInfo').textContent=`${loc.locationId} • ${loc.date} • GPS: ${gps.status==='OK'?`${gps.lat.toFixed(6)},${gps.lon.toFixed(6)} (±${Math.round(gps.acc)}m)`:'GPS_FAILED'}`;
  }else $('#locInfo').textContent='No location yet.';
  renderGallery(); updateMiniCounter();
}

function currentLoc(){ return state.currentLocIdx>=0 ? state.locations[state.currentLocIdx] : null; }
function status(msg){ $('#status').textContent=msg; }

// ---- Install Button Flow (Android / Chromium) ----
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  const btn = document.getElementById('btnInstall');
  if (btn) btn.style.display = 'inline-block';
});
document.getElementById('btnInstall')?.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  deferredPrompt = null;
  const btn = document.getElementById('btnInstall');
  if (btn) btn.style.display = 'none';
  try { toast(outcome === 'accepted' ? 'Installed ✓' : 'Install dismissed'); } catch {}
});
window.addEventListener('appinstalled', () => {
  const btn = document.getElementById('btnInstall');
  if (btn) btn.style.display = 'none';
  try { toast('App installed ✓'); } catch {}
});
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
if (isStandalone) { const btn = document.getElementById('btnInstall'); if (btn) btn.style.display = 'none'; }

window.addEventListener('beforeunload',(e)=>{ if(state.dirty){ e.preventDefault(); e.returnValue=''; }});

$('#btnNewLoc').addEventListener('click', newLocation);
$('#btnCloseSave').addEventListener('click', saveCloseFlow);
$('#btnGPS').addEventListener('click', acquireGPS);
$('#btnCamera').addEventListener('click', openCamera);
$('#btnMacro').addEventListener('click', toggleMacro);
$('#btnSnap').addEventListener('click', snap);
$('#btnNextSample').addEventListener('click', nextSample);
$('#btnClearAll').addEventListener('click', ()=>{ if(confirm('Clear all data?')){ state.locations=[]; state.currentLocIdx=-1; state.currentSampleIdx=-1; saveAll(); render(); toast('Cleared'); setDirty(false);} });
$('#btnAutoSave').addEventListener('click', ()=>{ state.autoSave=!state.autoSave; $('#btnAutoSave').textContent = 'Auto Save: ' + (state.autoSave?'ON':'OFF'); toast('Auto Save ' + (state.autoSave?'ON':'OFF')); });
$('#viewerClose').addEventListener('click', closeViewer);
$('#viewer').addEventListener('click',(e)=>{ if(e.target.id==='viewer') closeViewer(); });

if('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js',{scope:'./'}).catch(()=>{});

loadDefaultDir().then(()=>render());
status('Ready (v2.8.2)'); toast('Ready'); setDirty(false);
