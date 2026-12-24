/* TideHere · forecast view. Classic script, paired with tide.js.
   Heights, sources, astronomy and station selection stay in the original engine. */
const TidePlanner = (() => {
  let active=false, featured=true, day=0, range=null, selection=null;
  let searchId=0, timer, rows=[], currentSource='', failing=false, lastDay='';
  const coast=(name,sub,lat,lon,tz)=>({name,sub,lat,lon,tz:'America/'+tz,country:'US'});
  const picks=[
    coast('Atlantic City','New Jersey',39.3567,-74.4181,'New_York'),
    coast('Boston','Massachusetts',42.3539,-71.0503,'New_York'),
    coast('Key West','Florida',24.5557,-81.8079,'New_York'),
    coast('San Francisco','California',37.8063,-122.4659,'Los_Angeles'),
    coast('Seattle','Washington',47.6026,-122.3393,'Los_Angeles')
  ];
  const HOME='tide.home';
  let placeId=null, sharedDay='', linkNotice='', homePlace=null;
  const same=(a,b)=>!!a&&!!b&&Math.abs(a.lat-b.lat)<.00001&&Math.abs(a.lon-b.lon)<.00001;
  const known=()=>[...picks,...ports.map(([name,lat,lon,tz,country])=>({name,lat,lon,tz,country}))];
  function current(){
    return {lat:state.lat,lon:state.lon,place:state.place,tz:state.tz,country:state.country,id:placeId};
  }
  function home(){
    try {
      const p=JSON.parse(localStorage.getItem(HOME));
      if(p && Number.isFinite(p.lat) && Math.abs(p.lat)<=90 && Number.isFinite(p.lon) &&
        Math.abs(p.lon)<=180 && typeof p.place==='string' && p.tz){
        new Intl.DateTimeFormat('en-US',{timeZone:p.tz});
        homePlace=p;
      }
    }catch{}
    return homePlace;
  }
  function refreshPin(){
    const pinned=same(homePlace,state);
    $('tp-pin').hidden=!state.located;
    $('tp-pin').setAttribute('aria-pressed',String(pinned));
    $('tp-pin-label').textContent=pinned?'Home':'Set home';
    const hint=pinned?'Remove home coast':'Open '+state.place+' first on this browser';
    $('tp-pin').title=hint;
    $('tp-pin').setAttribute('aria-label',hint);
    $('tp-clear').hidden=!homePlace&&!places.length;
    $('tp-clear').textContent='Forget saved coasts';
  }
  function pin(){
    const next=same(homePlace,state)?null:current();
    try {
      if(next)localStorage.setItem(HOME,JSON.stringify(next));
      else localStorage.removeItem(HOME);
      homePlace=next;
      refreshPin();
      $('tp-featured').hidden=!featured||!!next;
      $('tp-notice').textContent=next?'This coast will open first on this device.':'Home removed. Your last visit opens first.';
    } catch { $('tp-notice').textContent='Your browser couldn’t save that change.'; }
  }
  function forget(){
    try {
      for(const key of [HOME,LS_PLACES,LS_PLACE])localStorage.removeItem(key);
      places=[];homePlace=null;refreshPin();syncPlaceControl();
      $('tp-notice').textContent='Home and recent coasts cleared from this browser.';
      $('tp-clear').hidden=false;
      $('tp-clear').textContent='Saved coasts cleared';
    } catch { $('tp-clear').textContent='Couldn’t clear saved coasts'; }
  }
  function dayKey(t){
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:state.tz,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(t);
    return ['year','month','day'].map(k=>parts.find(x=>x.type===k).value).join('-');
  }
  // Only public, verifiable named places get links. Never serialize coordinates.
  function dayLink(){
    if(state.place==='Where you are'||state.tz==='UTC')return '';
    const params=new URLSearchParams();
    const coast=known().find(p=>same(p,state));
    if(coast)params.set('coast',coast.name);
    else if(placeId && state.place.length<=100){
      params.set('town',state.place);
      params.set('id',placeId);
    } else return '';
    params.set('date',dayKey(days[day]));
    return (location.origin||'https://tidehere.app')+'/#'+params.toString();
  }
  async function readLink(){
    const hash=location.hash||'';
    if(hash.length>900)return;
    const params=new URLSearchParams(hash.slice(1));
    const town=params.get('town'),id=params.get('id');
    if(!params.has('coast')&&!town)return;
    let p=known().find(x=>x.name===params.get('coast'));
    if(!p&&town&&town.length<=100&&/^\d{1,12}$/.test(id)){
      $('tp-state').textContent='Looking up the shared coast…';
      try { p=(await geocode(town)).find(x=>String(x.id)===id); } catch {}
    }
    if(!p){
      linkNotice='That shared coast couldn’t be found. Showing your usual starting point.';
      return;
    }
    return {...p,sharedDay:params.get('date')||''};
  }
  // A shared link opened in a tab that is already here only changes the hash.
  async function followLink(){
    if(!location.hash)return;
    const version=placeVersion,p=await readLink();
    if(version!==placeVersion)return;
    if(p){
      if(!active)mode(true);
      window.scrollTo(0,0);                     // before the wait: a slow answer must not pull a reader back up
      await enter(p,'shared');
    }else render();
  }
  function updateView(on){
    if(!window.history?.pushState)return;
    const url=new URL(location.href);
    if(on)url.searchParams.delete('view');
    else url.searchParams.set('view','globe');
    window.history.pushState(null,'',url);
  }
  function navigate(on){
    if(on===active)return;
    updateView(on);mode(on);
  }
  function syncLocation(){
    const url=new URL(location.href);
    const planner=url.searchParams.get('view')!=='globe';
    if(planner!==active)mode(planner);
  }
  const sunCache=new Map();
  function daylight(i){
    if(!sunCache.has(days[i])){
      let sun={};
      try {sun=riseSet(A.Body.Sun,state.lat,state.lon,days[i]);}catch{}
      sunCache.set(days[i],sun);
    }
    return sunCache.get(days[i]);
  }
  const e=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const kind=x=>x.type==='H'?'High':'Low';
  const time=t=>fmt('time',state.tz).format(new Date(t));
  const format=(t,options)=>new Intl.DateTimeFormat('en-US',{...options,timeZone:state.tz}).format(t);
  const date=t=>format(t,{weekday:'short',month:'short',day:'numeric'});
  const h=v=>heightNum(v)+' '+state.units;
  const stamp=t=>format(t,{hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  const datum=()=>datumNow()==='mllw'&&state.series?.mllwOffset!=null?
    (state.series.src==='model'?'Estimated MLLW':'MLLW'):'Approx. mean sea level';
  function until(t){
    const mins=Math.ceil(Math.max(t-state.t,0)/60000);
    return (mins>=60?Math.floor(mins/60)+'h ':'')+mins%60+'m';
  }
  // Find civil day boundaries, including DST, without using the device time zone.
  function midnight(t){
    const key=localDayKey(t);let a=Math.floor(t-27*3600e3),b=Math.floor(t);
    while(b-a>1){const mid=Math.floor((a+b)/2);if(localDayKey(mid)===key)b=mid;else a=mid;}
    return b;
  }
  function boundaries(t){
    const out=[midnight(t)];
    for(let i=0;i<7;i++) out.push(midnight(out[i]+32*3600e3));
    return out;
  }
  let days=[];
  function source(){
    if(!state.series)return '';
    const s=state.series;
    return (s.expired?'Old cached forecast · ':'')+(s.src==='noaa'?(s.fromTable?'Saved NOAA table · ':'NOAA predictions · ')+s.name:'Open-Meteo · Open-coast model estimate');
  }
  // While the first answer is on its way its space is held, so nothing jumps.
  const settle=()=>$('tp-main').classList.remove('tp-loading');
  function render(){
    if(!active||!state.located)return;
    const s=state.series, now=state.t;
    $('tp-name').textContent=state.place;
    document.title=state.place==='Where you are'?'Local tide times · TideHere':state.place+' tide times · TideHere';
    refreshPin();
    if(linkNotice){ $('tp-notice').textContent=linkNotice;linkNotice=''; }
    $('tp-meta').textContent=date(now)+' · '+stamp(now);
    $('tp-featured').hidden=!featured||same(homePlace,state);
    $('tp-temps').textContent=el.roTemp.textContent;
    $('tp-inland').textContent=state.inlandKm>INLAND_KM?'Nearest coast · about '+Math.round(state.inlandKm)+' km from this place':'';
    $('tp-source').textContent=currentSource=source();
    $('tp-err').textContent=el.roError.textContent;
    $('tp-official').innerHTML=el.roHand.innerHTML;
    const turns=s?.turns||[], k=turns.findIndex(x=>x.t>now), ready=k>0;
    $('tp-share').disabled=!ready||!!s.expired;
    $('tp-forecast').hidden=!ready;
    $('tp-next').hidden=!ready;
    $('tp-retry').hidden=(!failing&&!s)||(ready&&!s.expired);
    if(ready||failing||s)settle();
    if(!ready){
      $('tp-credit').textContent=s?.expired?'This saved forecast is out of date.':'';range=null;
      $('tp-state').textContent=failing||s?'No current prediction available.':'Loading tide times…';
      return;
    }
    const next=turns[k];
    $('tp-state').innerHTML='Tide is <strong>'+(next.type==='H'?'coming in':'going out')+'</strong> · '+kind(next).toLowerCase()+' in <b>'+until(next.t)+'</b>';
    $('tp-next').innerHTML=[next.type,next.type==='H'?'L':'H'].map(type=>{
      const x=turns.slice(k).find(z=>z.type===type);
      const tag=type==='H'?'high':'low';
      const water='<svg class="tp-water" aria-hidden="true" width="28" height="28" viewBox="0 0 32 32"><circle cx="16" cy="16" r="15" fill="'+(type==='H'?'#c3f1f4':'#ffe3ad')+'"/><path fill="none" stroke="'+(type==='H'?'#007885':'#a54e0c')+'" stroke-width="2.25" stroke-linecap="round" d="'+(type==='H'?'M7 11q3-3 6 0t6 0t6 0M7 16q3-3 6 0t6 0t6 0':'')+'M7 21q3-3 6 0t6 0t6 0"/></svg>';
      return '<div><small>'+water+'Next '+tag+(x&&localDayKey(x.t)!==localDayKey(now)?' · '+date(x.t):' tide')+'</small><strong>'+ (x?time(x.t):'—')+'</strong><span>'+(x?h(x.v):'Unavailable')+'</span></div>';
    }).join('');
    $('tp-level').textContent=datum();
    if(localDayKey(now)+'|'+state.tz!==lastDay){
      sunCache.clear();days=boundaries(now);lastDay=localDayKey(now)+'|'+state.tz;day=0;selection=null;
    }
    if(sharedDay){
      const i=days.slice(0,7).findIndex(t=>dayKey(t)===sharedDay);
      if(i>=0){
        day=i;
        $('tp-notice').textContent='Shared chart for '+date(days[i])+'. The next tides below are for now.';
      } else $('tp-notice').textContent='The shared date is outside this week. Showing today.';
      sharedDay='';
    }
    $('tp-units').textContent=state.units==='ft'?'Feet':'Metres';
    $('tp-datum').textContent=datum().includes('MLLW')?'MLLW':'MSL';
    $('tp-datum').setAttribute('aria-label',datum()+'. Change height reference');
    $('tp-units').setAttribute('aria-label',$('tp-units').textContent+'. Change height units');
    $('tp-datum').disabled=s.mllwOffset==null;
    $('tp-credit').textContent=currentSource;
    const buttons=$('tp-days');
    const previous=buttons.dataset?.first;
    if(previous!==String(days[0])){
      if(buttons.dataset)buttons.dataset.first=String(days[0]);
      buttons.innerHTML=days.slice(0,7).map((d,i)=>
        '<button type="button" data-day="'+i+'" aria-pressed="'+(i===day)+'" aria-label="'+date(d)+'"><span>'+(i===0?'Today':format(d,{weekday:'short'}))+'</span><b>'+format(d,{day:'numeric'})+'</b></button>').join('');
    }
    markDay();
    const lows=[];
    for(let i=0;i<7&&lows.length<3;i++){
      const list=turns.filter(x=>x.type==='L'&&x.t>=Math.max(days[i],now)&&x.t<days[i+1]);
      if(!list.length)continue;
      try{
        const sun=daylight(i);
        if(!sun.rise||!sun.set||sun.set>=days[i+1])continue;
        for(const x of list)if(x.t>=sun.rise&&x.t<sun.set&&lows.length<3)lows.push({i,x});
      }catch{}
    }
    $('tp-daylight').hidden=!lows.length;
    $('tp-lows').innerHTML=lows.map(({i,x})=>'<button type="button" data-low="'+i+'" data-when="'+x.t+'"><span>'+date(x.t)+'</span><strong>'+time(x.t)+'</strong><span>'+h(x.v)+'</span></button>').join('');
    draw();
  }
  function draw(){
    const s=state.series, a=days[day],b=days[day+1],points=s.turns.filter(x=>x.t>=a&&x.t<b);
    $('tp-chart').hidden=false;
    const w=Math.max(265,$('tp-chart').clientWidth), height=w<550?210:232;
    const sample=[];
    for(let j=0;j<=288;j++){
      const t=a+(b-a)*j/288,v=heightAt(t);
      if(v!==null&&Number.isFinite(v))sample.push({t,v});
    }
    const all=sample.concat(points).sort((l,r)=>l.t-r.t);
    const lo=Math.min(...all.map(v=>v.v)),hi=Math.max(...all.map(v=>v.v));
    const X=t=>5+(w-10)*(t-a)/(b-a);
    const Y=v=>height-65-(height-127)*(v-lo)/Math.max(.01,hi-lo);
    range=all.length?{a,b,X,Y,w,height,start:all[0].t,end:all.at(-1).t}:null;
    $('tp-daytitle').textContent=date(a)+' · '+stamp((a+b)/2).split(' ').at(-1);
    $('tp-events').innerHTML=points.map((x,i)=>'<button data-kind="'+x.type+'" data-time="'+x.t+'" data-turn="'+i+'" type="button"><span>'+kind(x)+' tide</span><strong>'+time(x.t)+'</strong><span>'+h(x.v)+'</span></button>').join('')||'<p>No high or low listed for this date.</p>';
    $('tp-share').disabled=!!s.expired||!points.length;
    $('tp-chart').hidden=!range;
    $('tp-probe').hidden=!range;
    if(!range){
      $('tp-sky').innerHTML='';
      $('tp-now').hidden=false;
      $('tp-daytitle').textContent=date(a)+' · No chart available';
      return;
    }
    const sun=daylight(day);
    const valid=t=>t!=null&&t>=a&&t<b;
    const path=all.map(({t,v},i)=>(i?'L':'M')+X(t).toFixed(1)+' '+Y(v).toFixed(1)).join(' ');
    const fill=path+' L'+X(all.at(-1).t)+' '+height+' H'+X(all[0].t)+' Z';
    // Keep the time axis honest on both 23 and 25 hour days.
    const ticks=[];
    const hour=new Intl.DateTimeFormat('en-US',{hour:'numeric',hourCycle:'h23',timeZone:state.tz});
    for(let t=a;t<b;t+=3600000){
      const local=Number(hour.format(t));
      if(local%(w<550?6:3)!==0)continue;
      const x=X(t);
      const label=local===12?'Noon':(local%12||12)+(local<12?' am':' pm');
      ticks.push('<path stroke="#146984" opacity=".16" stroke-dasharray="3 5" d="M'+x+' 9V'+(height-30)+'"/>'+
        '<text font-weight="550" font-size="12" text-anchor="'+(t===a?'start':'middle')+'" x="'+(t===a?12:x)+'" y="'+(height-11)+'">'+label+'</text>');
    }
    const labels=[];
    const tags=points.map(x=>{
      const cx=X(x.t),cy=Y(x.v),lx=clamp(cx,43,w-43);
      const crowded=labels.some(p=>p.type===x.type&&Math.abs(p.x-lx)<76);
      if(!crowded)labels.push({type:x.type,x:lx});
      return '<circle cx="'+cx+'" cy="'+cy+'" r="4.7" fill="#fff" stroke="#007480" stroke-width="3"/>'+
        (crowded?'':'<text class="tp-label" text-anchor="middle" x="'+lx+'" y="'+(cy+(x.type==='H'?-43:25))+'">'+time(x.t)+'</text>');
    }).join('');
    const light=valid(sun.rise)&&valid(sun.set)&&sun.rise<sun.set?'<rect x="'+X(sun.rise)+'" width="'+(X(sun.set)-X(sun.rise))+'" height="'+height+'" fill="#fff5d7" opacity=".92"/>':'';
    $('tp-svg').setAttribute('viewBox','0 0 '+w+' '+height);
    const boat='<g id="tp-dot"><g class="tp-hull" stroke="#103a58" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round">'+
      '<path d="M-6 -9V-31M-6 -30l13 3 -13 4" fill="#ff6032"/><path d="M-11 -7l2 -13h14l5 13Z" fill="#fff9dc"/><path d="M-11 -20H6" stroke="#f05024" stroke-width="4"/>'+
      '<path d="M-5 -16v4m6 -4v4" stroke-width="3"/><path d="M-20 -9h40L12 1H-12Z" fill="#ff5b26"/><path d="M-15 -5h30" stroke="#fff7cf"/>'+
      '<path d="M-22 2q5-3 11 0t11 0t11 0t11 0" fill="none" stroke="#097d8d" stroke-width="2.5"/></g></g>';
    $('tp-svg').innerHTML='<defs><linearGradient id="tp-sea" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#67d6da"/><stop offset="1" stop-color="#c8f2f3"/></linearGradient>'+
      '<pattern id="tp-ripples" width="118" height="49" patternUnits="userSpaceOnUse"><path d="M8 17q5 4 10 0q5 4 10 0M81 38h11m-40-28h7" fill="none" stroke="white" opacity=".57" stroke-linecap="round" stroke-width="2.4"/></pattern></defs>'+light+
      '<path d="'+fill+'" fill="url(#tp-sea)"/><path d="'+fill+'" fill="url(#tp-ripples)"/><path d="'+path+'" fill="none" stroke="#008793" stroke-width="3.5"/>'+tags+
      ticks.join('')+'<g id="tp-marker"><path stroke="#145474" stroke-dasharray="4 5" opacity=".5" stroke-width="1.5" d="M0 0V'+height+'"/>'+boat+'</g>';
    $('tp-sky').innerHTML='<span>Sunrise <b>'+(valid(sun.rise)?time(sun.rise):'—')+'</b></span><span>Sunset <b>'+(valid(sun.set)?time(sun.set):'—')+'</b></span><a href="/moon/">Moon <b>'+Math.round(moonInfo((a+b)/2).frac*100)+'%</b></a>';
    probe(selection??(day?((a+b)/2):state.t),selection==null&&!day);
  }
  function probe(t,now=false){
    if(!range)return;
    const {X,Y,start,end}=range;
    t=clamp(t,start,end);
    const v=heightAt(t)??state.series.turns.find(x=>x.t===t)?.v;
    if(!Number.isFinite(v))return;
    $('tp-marker').setAttribute('transform','translate('+X(t)+' 0)');
    const boatX=clamp(X(t),23,range.w-23)-X(t);
    $('tp-dot').setAttribute('transform','translate('+boatX+' '+Y(v)+')');
    const text=(now?'Now · ':'')+time(t)+' · '+h(v);
    $('tp-probe').textContent=text;
    $('tp-now').hidden=now;
    $('tp-now').textContent='Now';
    for(const button of $('tp-events').children){
      const target=button.dataset?.time;
      if(target)button.setAttribute('aria-pressed',String(Math.abs(+target-t)<30000));
    }
    $('tp-chart').setAttribute('aria-valuetext',text);
    $('tp-chart').setAttribute('aria-valuenow',Math.round(100*(t-start)/Math.max(1,end-start)));
  }
  function changeDay(i){
    if(!Number.isInteger(i)||i<0||i>6)return;
    day=i;selection=null;
    markDay();
    draw();
  }
  function markDay(){
    for(const button of $('tp-days').children)button.setAttribute('aria-pressed',String(+button.dataset.day===day));
  }
  function selectTime(t){
    if(!range)return;
    selection=clamp(t,range.start,range.end);probe(selection);
  }
  function share(){
    if(!state.series||state.series.expired)return;
    const a=days[day],b=days[day+1];
    const ts=state.series.turns.filter(x=>x.t>=a&&x.t<b);
    const place=state.place==='Where you are'?(state.series.name||'Local coast'):state.place;
    const link=dayLink();
    $('tp-link-note').textContent=link?'Includes a link to this day and coast.':'Times only. Your coordinates stay out of the message.';
    const msg=[place+' · '+date(a)+', '+format(a,{year:'numeric'}),...ts.map(x=>kind(x)+' · '+stamp(x.t)+' · '+h(x.v)),
      currentSource+' · '+datum(),'Not for navigation or safety. Check official tables.',link].filter(Boolean).join('\n');
    $('tp-msg').value=msg;$('tp-status').textContent='';$('tp-dialog').showModal();
  }
  function suggestions(list){
    rows=list;$('tp-results').hidden=false;
    $('tp-results').innerHTML=list.map((p,i)=>'<li><button type="button" data-place="'+i+'"><span>'+e(p.name)+'</span><small>'+e(p.sub||p.tz)+'</small></button></li>').join('')||'<li>No results. Try another town.</li>';
  }
  function nearby(){
    const saved=places.map(p=>({...p,name:p.place,sub:'Recent coast'}));
    if(homePlace)saved.unshift({...homePlace,name:homePlace.place,sub:'Home'});
    return [...saved,...picks].filter((p,i,all)=>all.findIndex(x=>same(x,p))===i);
  }
  function cancel(){
    clearTimeout(timer);searchId++;$('tp-results').hidden=true;$('tp-search-msg').textContent='';
  }
  async function search(){
    const query=$('tp-q').value.trim();cancel();
    if(query.length<2){suggestions(nearby());return;}
    const seq=searchId;
    const match=nearby().filter(x=>x.name.toLowerCase().includes(query.toLowerCase()));
    if(match.length)suggestions(match);
    $('tp-search-msg').textContent='Searching…';
    try{
      const list=await geocode(query);if(seq!==searchId)return;
      suggestions([...match,...list.filter(p=>!match.some(m=>kmBetween(m.lat,m.lon,p.lat,p.lon)<8))]);
      $('tp-search-msg').textContent='';
    }catch{
      if(seq!==searchId)return;
      suggestions(match.length?match:nearby());$('tp-search-msg').textContent='Search is unavailable. Try a listed coast.';
    }
  }
  function select(p,how){
    if(!p)return;
    cancel();$('tp-q').value='';$('tp-q').blur();
    return enter(p,how);
  }
  function locate(){
    cancel();const seq=searchId;
    const fail=()=>{if(seq===searchId)$('tp-search-msg').textContent='Location unavailable. Search by town instead.';};
    if(!navigator.geolocation)return fail();
    $('tp-search-msg').textContent='Finding your coast…';
    navigator.geolocation.getCurrentPosition(p=>{
      if(seq===searchId)select({name:'Where you are',lat:p.coords.latitude,lon:p.coords.longitude,tz:Intl.DateTimeFormat().resolvedOptions().timeZone},'device');
    },fail,{timeout:12000,maximumAge:600000});
  }
  function mode(on){
    active=on;cancel();
    $('tp-main').hidden=!on;$('tp-back').hidden=on;
    document.body.classList.toggle('planning',on);
    if(on){
      if(listening)setListening(false);
      if(!el.about.hidden)showAbout(false);
      if(pendingPick)cancelPick();
      showLocate(false);
      setMode('live');state.t=Date.now();
      $('tp-q').blur();
      $('tp-explore').focus({preventScroll:true});
      if(state.located)flyToPlace();
      window.scrollTo(0,0);
    }else{
      if(!field && fieldStatus!=='pending') loadField();
      loadLand().then(loadCoast).catch(()=>{});
      // The featured coast is a starting suggestion, not the user's selection.
      if(featured && state.located && !same(homePlace,state)){
        placeVersion++;
        state.located=false;
        state.series=null;
        state.tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
        state.coastLat=state.coastLon=NaN;
        el.readout.hidden=true;
      }
      atlasHome(true);showLocate(false);clockAt=0;updateClock();
      $('tp-back').focus({preventScroll:true});
    }
    resize();dirty=true;
    if(state.located)updateReadout(true);
    else if(on)initial();
  }
  function start(){
    active=true;
    document.body.classList.add('planning');

    $('tp-main').hidden=false;
    const input=$('tp-q');
    $('tp-logo-home').onclick=ev=>{
      if(ev.ctrlKey||ev.metaKey||ev.shiftKey||ev.altKey)return;
      ev.preventDefault();
      const start=loadPlace();
      if(start)select({...start,name:start.place},'saved');
      else select(picks[0],'featured');
      window.scrollTo(0,0);
    };
    input.addEventListener('focus',()=>{if(!input.value)suggestions(nearby());});
    input.addEventListener('click',()=>{if(!input.value)suggestions(nearby());});
    input.addEventListener('input',()=>{cancel();timer=setTimeout(search,240);});
    input.addEventListener('keydown',ev=>{
      if(ev.key==='ArrowDown'&&!$('tp-results').hidden){ev.preventDefault();$('tp-results').querySelector('button')?.focus();}
    });
    $('tp-search').addEventListener('submit',ev=>{
      ev.preventDefault();
      if(!$('tp-results').hidden&&rows.length===1)select(rows[0],'search');else search();
    });
    document.addEventListener('click',ev=>{
      if(!active)return;
      const b=ev.target.closest('button');
      if(b!==$('tp-featured')&&!$('tp-find').contains(ev.target))cancel();
      if(!b)return;
      if(b.dataset.place!=null)select(rows[+b.dataset.place],'search');
      if(b.dataset.day!=null)changeDay(+b.dataset.day);
      if(b.dataset.low!=null){
        changeDay(+b.dataset.low);selectTime(+b.dataset.when);
        $('tp-chart').focus({preventScroll:true});$('tp-chart').scrollIntoView({block:'center'});
      }
      if(b.dataset.turn!=null){
        $('tp-chart').focus({preventScroll:true});
        const pts=state.series.turns.filter(x=>x.t>=days[day]&&x.t<days[day+1]);
        selectTime(pts[+b.dataset.turn].t);
      }
    });
    $('tp-find').addEventListener('keydown',ev=>{
      if(ev.key==='Escape'){input.focus();cancel();}
      if(ev.target.dataset.place==null)return;
      const i=+ev.target.dataset.place;
      if(['ArrowUp','ArrowDown'].includes(ev.key)){
        ev.preventDefault();($('tp-results').querySelector('[data-place="'+(i+(ev.key==='ArrowDown'?1:-1))+'"]')||input).focus();
      }
    });
    $('tp-find').addEventListener('focusout',ev=>{if(ev.relatedTarget&&!$('tp-find').contains(ev.relatedTarget))cancel();});
    $('tp-near').onclick=locate;
    $('tp-pin').onclick=pin;
    $('tp-featured').onclick=()=>{
      input.focus();
      suggestions(nearby());
    };
    $('tp-clear').onclick=forget;
    $('tp-explore').onclick=()=>navigate(false);
    $('tp-back').onclick=()=>navigate(true);
    window.addEventListener('popstate',syncLocation);
    window.addEventListener('hashchange',followLink);
    $('tp-retry').onclick=async()=>{
      failing=false;
      $('tp-retry').disabled=true;
      try { await loadSeries(); }
      finally { $('tp-retry').disabled=false; }
    };
    $('tp-units').onclick=()=>setUnits(state.units==='ft'?'m':'ft');
    $('tp-datum').onclick=()=>setDatum(datumNow()==='msl'?'mllw':'msl');
    $('tp-now').onclick=()=>changeDay(0);
    $('tp-share').onclick=share;
    $('tp-close').onclick=()=>$('tp-dialog').close();
    $('tp-copy').onclick=async()=>{
      try{await navigator.clipboard.writeText($('tp-msg').value);$('tp-status').textContent='Copied';}
      catch{$('tp-msg').select();$('tp-status').textContent='Text selected. Use Copy on your device.';}
    };
    $('tp-send').hidden=!navigator.share;
    $('tp-send').onclick=async()=>{
      try{await navigator.share({text:$('tp-msg').value});$('tp-dialog').close();}
      catch(err){if(err.name!=='AbortError')$('tp-status').textContent='Try Copy instead.';}
    };
    const chart=$('tp-chart');
    const move=ev=>{
      if(!range)return;
      const r=chart.getBoundingClientRect();
      selectTime(range.a+(range.b-range.a)*(ev.clientX-r.left-5)/(r.width-10));
    };
    chart.onpointerdown=ev=>{chart.setPointerCapture(ev.pointerId);move(ev);};
    chart.onpointermove=ev=>{if(chart.hasPointerCapture(ev.pointerId))move(ev);};
    chart.onkeydown=ev=>{
      if(!range)return;
      const t=selection??(day?(range.a+range.b)/2:state.t);
      const target={ArrowLeft:t-900000,ArrowRight:t+900000,Home:range.start,End:range.end}[ev.key];
      if(target!=null){ev.preventDefault();selectTime(target);}
    };
  }
  function initial(){
    if(state.located)return;
    return select(picks[0],'featured');
  }
  function switching(how,item){
    sunCache.clear();lastDay='';
    placeId=Number.isSafeInteger(item.id)?item.id:null;
    sharedDay=item.sharedDay||'';
    $('tp-notice').textContent='';
    if(how!=='shared'&&location.hash&&window.history?.replaceState){
      const url=new URL(location.href);
      url.hash='';
      window.history.replaceState(null,'',url);
    }
    featured=how==='featured';day=0;selection=null;failing=false;
  }
  return {start,initial,render,switching,home,current,readLink,openGlobe:()=>mode(false),fail(){failing=true;},get active(){return active;},get failed(){return failing;}};
})();
