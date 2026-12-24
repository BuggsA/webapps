// Node 20+. Simulated DOM, canvas and remote APIs. Local files and original astronomy run as shipped.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const path=require('node:path');
const app=path.join(__dirname,'..','apps','tide');
const read=f=>fs.readFileSync(path.join(app,f),'utf8');
const ids=[...read('index.html').matchAll(/\sid="([^"]+)"/g)].map(m=>m[1]);
assert.equal(new Set(ids).size,ids.length);
const blank=()=>{}, image=(w,h)=>({data:new Uint8ClampedArray(w*h*4)});
const ctx=new Proxy({createImageData:image,getImageData:(x,y,w,h)=>image(w,h),createRadialGradient:()=>({addColorStop:blank}),measureText:()=>({width:50})},{get:(o,k)=>o[k]??blank});
class El{
 constructor(id){this.id=id;this.listeners={};this.dataset={};this.classList={add:blank,toggle:blank,remove:blank};this.style={setProperty:blank};this.hidden=true;this.value='';this.innerHTML='';this.textContent='';this.children=[];this.clientWidth=490;this.clientHeight=420;}
 getContext(){return ctx}getBoundingClientRect(){return {width:0,height:0,top:0,left:0}}
 setPointerCapture(){}click(){return this.onclick?.()}setAttribute(k,v){this[k]=v}addEventListener(k,f){this.listeners[k]=f}focus(){} blur(){}scrollIntoView(){}contains(){return false} appendChild(){}prepend(){}showModal(){this.open=true}close(){this.open=false}
}
const baseTime=Date.parse('2026-12-24T16:36Z');
class Clock extends Date{static now(){return baseTime}}
async function make(query="",initial={}){
 const nodes=Object.fromEntries(ids.concat(['tp-marker','tp-dot']).map(id=>[id,new El(id)])),node=id=>{assert(nodes[id],id);return nodes[id]};
 const store={...initial},doc=new El();doc.body=new El();doc.createElement=()=>new El();doc.getElementById=node;
 const location=new URL('https://tidehere.app/'+query);
 const history={pushState:(_s,_t,url)=>location.href=url,replaceState:(_s,_t,url)=>location.href=url};
 const events={};
 const fake={location,history,URL,AbortController,URLSearchParams,Date:Clock,document:doc,Intl,performance,navigator:{language:'en-US',onLine:true},localStorage:{getItem:k=>store[k]??null,setItem:(k,v)=>store[k]=v,removeItem:k=>delete store[k]},matchMedia:()=>({matches:false}),console,requestAnimationFrame:blank,addEventListener:(k,f)=>{events[k]=f},setTimeout,clearTimeout,scrollTo:blank,innerWidth:1100,innerHeight:780,fetch:async url=>{
  if(url.startsWith('data/')){
    const b=fs.readFileSync(path.join(app,url));
    return {ok:true,json:async()=>JSON.parse(b),arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};
  }
  if(url.includes('product=predictions')){
    const predictions=Array.from({length:52},(_,i)=>({t:new Date(baseTime+(i*6-27)*36e5).toISOString().slice(0,16).replace('T',' '),type:i%2?'H':'L',v:i%2?'1.5':'0.1'}));
    return {ok:true,json:async()=>({predictions})};
  }
  throw Error('test offline');
 }};
 fake.window=fake;
 vm.createContext(fake);
 const run=s=>vm.runInContext(s,fake);
 for(const path of ['lib/astronomy.js','lib/harmonics.js','planner.js','tide.js']){
   let src=read(path);if(path==='tide.js')src=src.replace(/\ninit\(\);\s*$/,'\nwindow.initialized=init();');
   vm.runInContext(src,fake,{filename:path});
 }
 await fake.initialized;await new Promise(r=>setImmediate(r));
 const click=dataset=>doc.listeners.click({target:{closest:()=>({dataset})}});
 return {node,store,run,click,fake,hashchange:()=>events.hashchange()};
}
// An await that never settles lets Node leave quietly with code 0: say so instead.
let finished=false;
process.on('exit',code=>{if(!finished&&!code){console.error('FAIL · the script stopped before its end (a promise never settled)');process.exitCode=1}});
(async()=>{
 const {node,run,store,click}=await make();
 assert.equal(node('tp-name').textContent,'Atlantic City');
 assert.match(node('tp-next').innerHTML,/2:36\sPM/);assert.match(node('tp-next').innerHTML,/8:36\sPM/);
 assert.match(node('tp-state').innerHTML,/coming in/);
 assert.match(node('tp-lows').innerHTML,/8:36\sAM/);
 click({low:'1',when:Date.parse('2026-12-25T08:36:00-05:00')});
 assert.match(node('tp-probe').textContent,/8:36\sAM/);
 node('tp-share').onclick();assert.match(node('tp-msg').value,/Dec 25/);
 node('tp-close').onclick();
 assert(!store['tide.places']);assert(run('!!state.series'));
 run('frame(1000);frame(1200)');assert(run('!field && !geo50 && !!land110'));assert(run('stations===null'));
 assert.match(node('tp-source').textContent,/NOAA/);
 assert(node('tp-next').innerHTML.indexOf('Next low')>node('tp-next').innerHTML.indexOf('Next high'));
 for(let i=0;i<7;i++){
   click({day:String(i)});
   assert.equal((node('tp-events').innerHTML.match(/data-turn/g)||[]).length,4);
   assert(!node('tp-svg').innerHTML.includes('NaN'));assert.match(node('tp-svg').innerHTML,/linearGradient/);
 }
 assert.match(node('tp-svg').innerHTML,/tp-hull/);
 const startBoat=node('tp-marker').transform;
 node('tp-chart').onkeydown({key:'Home',preventDefault:blank});assert.equal(node('tp-chart')['aria-valuenow'],0);
 assert.notEqual(node('tp-marker').transform,startBoat);
 assert(!node('tp-dot').transform.includes('NaN'));
 const slider=node('tp-chart');
 slider.setPointerCapture=()=>{};slider.hasPointerCapture=()=>true;
 for(const width of [282,355,665,1110]){
   slider.clientWidth=width;slider.getBoundingClientRect=()=>({left:0,width});
   node('tp-now').onclick();
   slider.onpointerdown({clientX:width*.27,pointerId:1});
   const here=node('tp-marker').transform;
   slider.onpointermove({clientX:width*.8,pointerId:1});
   assert.notEqual(node('tp-marker').transform,here);
   assert(!node('tp-dot').transform.includes('NaN'));
   assert(!node('tp-svg').innerHTML.includes('NaN'));
 }
 node('tp-now').onclick();node('tp-units').onclick();assert.match(node('tp-next').innerHTML,/ m/);
 node('tp-explore').onclick();assert.equal(run('TidePlanner.active'),false);
 await new Promise(r=>setImmediate(r));
 assert(run('!!field'));run('frame(2000);frame(2200)');
 assert.match(node('at-scale').textContent,/model tide/);
 const first=run('sampleEta(42,-40)');
 node('at-sun').onclick();run('frame(2300)');assert.equal(run('layer'),'sun');assert.equal(run('sampleEta(42,-40)'),first);
 node('at-tides').onclick();
 node('at-plus').onclick();assert(run('view.zoom>1'));
 node('at-home').onclick();assert.equal(run('view.zoom'),1);
 node('moon').listeners.click();assert.equal(run('view.mode'),'moon');
 const globe=node('globe');
 globe.listeners.pointerdown({button:0,pointerId:2,clientX:525,clientY:375});
 globe.listeners.pointermove({pointerId:2,clientX:455,clientY:380});
 globe.listeners.pointerup({pointerId:2});
 assert.equal(run('view.mode'),'place');
 const fixed=run('view.pan.lon');run('frame(5400)');assert.equal(run('view.pan.lon'),fixed);
 node('at-coasts').onclick();assert(!run('portsVisible'));node('at-coasts').onclick();
 node('btn-play').listeners.click();assert.equal(run('state.mode'),'play');
 run('frame(6000)');assert(run('state.t>Date.now()'));
 node('btn-now').listeners.click();assert.equal(run('state.mode'),'live');
 node('tp-back').onclick();await new Promise(r=>setImmediate(r));assert.equal(run('TidePlanner.active'),true);
 assert.match(node('tp-source').textContent,/NOAA/);
 assert.match(node('tp-svg').innerHTML,/Noon/);
 node('tp-pin').onclick();
 assert.equal(JSON.parse(store['tide.home']).place,'Atlantic City');
 node('tp-q').listeners.focus();click({place:'1'});
 await new Promise(r=>setImmediate(r));
 assert.equal(node('tp-name').textContent,'Boston');
 assert.equal(run('loadPlace().place'),'Atlantic City');
 click({day:'1'});node('tp-share').onclick();
 const url=new URL(node('tp-msg').value.split('\n').at(-1));
 assert.match(url.hash,/coast=Boston&date=2026-12-25/);
 const receiver=await make(url.hash,{'tide.home':store['tide.home']});
 assert.equal(receiver.node('tp-name').textContent,'Boston');
 assert.match(receiver.node('tp-daytitle').textContent,/Dec 25/);
 assert(!receiver.store['tide.places']);
 assert.equal(receiver.run('loadPlace().place'),'Atlantic City');
 const expired=await make('#coast=Boston&date=2020-12-24');
 assert.match(expired.node('tp-notice').textContent,/outside this week/);
 assert.match(expired.node('tp-daytitle').textContent,/Dec 24/);
 const restored=await make('',store);
 assert.equal(restored.node('tp-name').textContent,'Atlantic City');
 restored.node('tp-clear').onclick();assert(!restored.run('loadPlace()'));
 restored.node('tp-explore').onclick();
 assert.equal(restored.fake.location.search,'?view=globe');
 restored.node('at-forecast').onclick();
 assert.equal(restored.fake.location.search,'');
 const direct=await make('?view=globe');assert.equal(direct.run('TidePlanner.active'),false);
 direct.node('at-p0').onclick();await new Promise(r=>setImmediate(r));
 assert.equal(direct.run('state.place'),'Atlantic City');assert.equal(direct.run('state.tz'),'America/New_York');
 assert.equal(direct.run('state.series.src'),'noaa');
 direct.run("pendingPick={lat:39.3567,lon:-74.4181,name:'Selected point',country:'US'}");
 direct.node('pick-use').listeners.click();
 await new Promise(r=>setImmediate(r));direct.run('updateClock()');
 assert.equal(direct.run('state.tz'),'UTC');assert.match(direct.node('clock').textContent,/UTC/);
 direct.node('at-forecast').onclick();
 direct.node('tp-share').onclick();
 assert(!direct.node('tp-msg').value.includes('https://'));
 assert(!direct.node('tp-msg').value.includes('39.3567'));
 const live=await make();assert(!live.store['tide.places']);
 assert.match(live.node('tp-source').textContent,/NOAA/);
 assert.equal(live.node('tp-datum').textContent,'MLLW');live.node('tp-datum').onclick();assert.equal(live.node('tp-datum').textContent,'MSL');
 live.node('tp-share').onclick();assert.match(live.node('tp-msg').value,/Atlantic City/);
 assert(!live.node('tp-msg').value.includes('39.3567'));
 live.node('tp-q').listeners.focus();live.click({place:'1'});await new Promise(r=>setImmediate(r));
 assert.equal(live.node('tp-name').textContent,'Boston');assert.equal(JSON.parse(live.store['tide.places'])[0].place,'Boston');
 live.fake.fetch=async()=>{throw Error('offline')};await live.run("enter({name:'No forecast',lat:14,lon:75,tz:'Asia/Kolkata'},'search')");
 await new Promise(r=>setImmediate(r));
 assert(live.node('tp-forecast').hidden);assert(!live.node('tp-retry').hidden);
 // A delayed response for a previous coast must never replace a new selection.
 const race=await make();
 const fetchOK=race.fake.fetch;
 let finish;
 race.fake.fetch=url=>url.includes('product=predictions')
   ?new Promise(resolve=>{finish=()=>resolve(fetchOK(url))}):fetchOK(url);
 const late=race.run("enter({name:'Boston',lat:42.354,lon:-71.05,tz:'America/New_York'},'search')");
 await new Promise(r=>setImmediate(r));
 assert.equal(typeof finish,'function');
 await race.run("enter({name:'Atlantic City',lat:39.3567,lon:-74.4181,tz:'America/New_York'},'search')");
 await new Promise(r=>setImmediate(r));
 const current=race.run('state.series');
 assert(current);
 finish();await late;
 await new Promise(r=>setImmediate(r));
 assert.equal(race.run('state.series'),current);
 const key=Object.keys(race.store).find(k=>k.startsWith('tide.noaa:'));
 const cache=JSON.parse(race.store[key]);
 cache.at-=25*3600000;
 race.store[key]=JSON.stringify(cache);
 race.fake.fetch=async()=>{throw Error('offline')};
 await race.run('loadSeries()');
 assert.match(race.node('tp-source').textContent,/Old cached forecast/);
 assert(race.node('tp-share').disabled);
 race.fake.fetch=fetchOK;
 await race.node('tp-retry').onclick();
 assert(!race.node('tp-share').disabled);
 assert(!race.run('state.series.expired'));
 // Match the packed table on the static NOAA pages (minutes and thousandths of a foot).
 const turns=[baseTime/60000-360,'LH'.repeat(19),Array.from({length:38},(_,i)=>[i?360:0,i%2?4000:1000]).flat()];
 const mockTable=id=>async()=>({ok:true,text:async()=>'<script type="application/json" id="station">'+JSON.stringify({id,turns})+'</script>'});
 race.fake.fetch=mockTable('8534720');
 const backup=await race.run("stationTable({id:'8534720',name:'Atlantic City'})");
 assert.equal(backup.fromTable,true);
 assert(Math.abs(backup.turns[0].v-backup.mllwOffset-0.3048)<1e-8);
 assert.equal(await race.run("stationTable({id:'8443970',name:'Boston'})"),null);
 turns[0]-=20*1440;
 assert.equal(await race.run("stationTable({id:'8534720',name:'Atlantic City'})"),null);
 const model=await make();
 model.fake.fetch=async url=>{
   if(!url.includes('sea_level_height_msl'))throw Error('offline');
   const time=Array.from({length:1100},(_,i)=>baseTime/1000-86400+i*900);
   return {ok:true,json:async()=>({minutely_15:{time,sea_level_height_msl:time.map((_,i)=>1.1*Math.cos(i*Math.PI/25))}})};
 };
 await model.run("enter({name:'Test coast',lat:50.72,lon:-1.87,tz:'Europe/London',country:'GB'},'search')");
 await new Promise(r=>setImmediate(r));
 assert.match(model.node('tp-source').textContent,/Open-Meteo/);
 assert.match(model.node('tp-next').innerHTML,/Next high tide/);
 assert(!model.node('tp-forecast').hidden);
 // Heights: a NOAA coast reads from MLLW until the visitor chooses, a choice is kept, the model stays on MSL.
 const fresh=await make('#coast=Seattle');
 assert.equal(fresh.node('tp-datum').textContent,'MLLW');assert.match(fresh.node('tp-next').innerHTML,/\+4\.9 ft/);
 fresh.node('tp-datum').onclick();assert.equal(fresh.node('tp-datum').textContent,'MSL');assert.equal(fresh.store['tide.datum'],'msl');
 assert.equal((await make('',{'tide.datum':'msl'})).node('tp-datum').textContent,'MSL');
 assert.equal(model.run('datumNow()'),'msl');
 // A shared link followed inside an open tab, from the planner.
 fresh.fake.location.hash='coast=Key+West&date=2026-12-26';
 await fresh.hashchange();await new Promise(r=>setImmediate(r));
 assert.equal(fresh.node('tp-name').textContent,'Key West');assert.match(fresh.node('tp-daytitle').textContent,/Dec 26/);
 // Picked points: US zones offline, the split states, and none invented.
 const zone=await make();await zone.run('loadStations()');
 for(const [lat,lon,tz] of [[39,-74.8,'America/New_York'],[30.39,-86.59,'America/Chicago'],[29.66,-84.9,'America/New_York'],[21.35,-157.96,'Pacific/Honolulu'],[57.12,-170.28,'America/Anchorage'],[51.86,-176.63,'America/Adak'],[46.2,-124,'America/Los_Angeles'],[18.4,-66.1,'America/Puerto_Rico']])
   assert.equal(zone.run(`usZone(${lat},${lon})`),tz,lat+','+lon);
 assert.equal(await zone.run("pickZone(38.7,-9.4,'PT')"),null);
 // A town on a tidal river keeps its own station.
 await zone.run("enter({name:'Portland',lat:45.52,lon:-122.67,tz:'America/Los_Angeles',country:'US'},'search')");
 assert.equal(zone.run('state.inlandKm'),0);assert(zone.run('kmBetween(state.coastLat,state.coastLon,45.52,-122.67)<1'));
 finished=true;
 console.log('PASS · home coast, shared day, static NOAA backup, seven days, chart, globe deep link, moon, layers, drag, zoom, playback, port, storage, station logic, units, sharing, switching coasts, stale cache, retry and offline failure');
})().catch(err=>{console.error(err.stack.slice(-700));process.exitCode=1});

