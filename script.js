/* ===== CONFIG: switch to real data later =====
   mode 'sim'  : generated demo data (default)
   mode 'http' : polls CONFIG.url every 2 s; it must return JSON like the "Latest data packet" box
   Your ARM board / ESP gateway / cloud (e.g. MQTT bridge) just needs to expose that JSON. */
const CONFIG={mode:'sim',url:'/api/latest',destUrl:'',commandUrl:'/api/command',interval:2000}; // destUrl: optional endpoint that receives the Start/End points (POST)
const MAXPTS=12, SENS=[['Temperature (°C)','temp','#ef4444'],['Humidity (%)','hum','#3b82f6'],['Gas/Smoke (ppm)','gas','#22a06b'],['Light (lux)','lux','#f59e0b'],['Air quality (AQI)','aqi','#7c3aed']];
const DIRS=['Forward','Backward','Left','Right'];
const S={hist:[],sum:{},n:0,pk:0,ok:{sens:0,gps:0,up:0,cmd:0},tot:{sens:0,gps:0,up:0,cmd:0},net:[48,48,48,47],resp:[.8,.9,.7,.8],trail:[],dist:0};
const css=v=>getComputedStyle(document.documentElement).getPropertyValue(v).trim();
Chart.defaults.color=css('--mut');Chart.defaults.borderColor=css('--bd');Chart.defaults.font.family='"Segoe UI",system-ui,sans-serif';
const lab=(c,t)=>({beforeDatasetsDraw:0});
const valLabels={id:'vl',afterDatasetsDraw(ch){const x=ch.ctx;x.save();x.fillStyle=css('--tx');x.font='600 12px sans-serif';x.textAlign='center';ch.getDatasetMeta(0).data.forEach((b,i)=>{x.fillText(ch.data.datasets[0].data[i],b.x,b.y-5)});x.restore()}};
const bar=(id,labels,data,colors,ytitle,max)=>new Chart(document.getElementById(id),{type:'bar',data:{labels,datasets:[{data,backgroundColor:colors,borderRadius:4}]},options:{maintainAspectRatio:false,animation:{duration:300},plugins:{legend:{display:false}},layout:{padding:{top:16}},scales:{y:{beginAtZero:true,max,title:{display:true,text:ytitle}}}},plugins:[valLabels]});
const cLine=new Chart(document.getElementById('cLine'),{type:'line',data:{labels:[],datasets:SENS.map(s=>({label:s[0],data:[],borderColor:s[2],backgroundColor:s[2],tension:.25,pointRadius:3,borderWidth:2}))},options:{maintainAspectRatio:false,animation:false,plugins:{legend:{position:'top',labels:{boxWidth:10,usePointStyle:true,font:{size:11}}}},scales:{y:{beginAtZero:true,title:{display:true,text:'Sensor value'}}}}});
const cAvg=bar('cAvg',['Temp (°C)','Humidity (%)','Gas (ppm)','Light (lux)','AQI'],[0,0,0,0,0],SENS.map(s=>s[2]),'Average value');
const cNet=bar('cNet',['Sensor','GPS','Status','Commands'],S.net,['#3b82f6','#22a06b','#f59e0b','#8b5cf6'],'Packets / min',60);
const cRes=bar('cRes',DIRS,S.resp,['#1e5a96','#22a06b','#e8892b','#ef4444'],'Response time (s)',2);

/* rings */
const RINGS=[['Sensor data acquisition','sens','#22a06b'],['GPS data reception','gps','#3b82f6'],['Data upload to cloud','up','#f59e0b'],['Command execution (motor control)','cmd','#7c3aed']];
document.getElementById('rings').innerHTML=RINGS.map((r,i)=>`<div><div class="ring"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="var(--bd)" stroke-width="10"/><circle id="rg${i}" cx="50" cy="50" r="40" fill="none" stroke="${r[2]}" stroke-width="10" stroke-linecap="round" stroke-dasharray="251.3" stroke-dashoffset="251.3" transform="rotate(-90 50 50)"/></svg><b id="rt${i}">0%</b></div>${r[0]}</div>`).join('');

/* ===== MAP (Leaflet + OpenStreetMap, free, no API key) ===== */
const hav=(a,b)=>{const R=6371000,d=Math.PI/180,x=(b[0]-a[0])*d,y=(b[1]-a[1])*d,h=Math.sin(x/2)**2+Math.cos(a[0]*d)*Math.cos(b[0]*d)*Math.sin(y/2)**2;return 2*R*Math.asin(Math.sqrt(h))};
const f4=n=>n.toFixed(4);
const fm=m=>m>=1000?(m/1000).toFixed(2)+' km':Math.round(m)+' m';
const $=id=>document.getElementById(id);
const DEF={start:[17.4412,78.3910],end:[17.4458,78.3995]};
const M={start:null,end:null,sM:null,eM:null,rM:null,route:[],cum:[0],total:0,pick:null,tok:0,simD:0,step:25};
let MS=null;const A={pts:[],done:false,m2:0};
const map=L.map('map').setView(DEF.start,15);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(map);
const pin=(c,t)=>L.divIcon({className:'',html:`<div class="pin" style="background:${c}"><span>${t}</span></div>`,iconSize:[26,26],iconAnchor:[13,31]});
const routeL=L.polyline([],{color:'#3b82f6',weight:6,opacity:.45}).addTo(map);
const trailL=L.polyline([],{color:'#1d4ed8',weight:4,dashArray:'6 6'}).addTo(map);
let saved=null;try{saved=JSON.parse(localStorage.getItem('robotPts'))}catch(e){}
M.start=(saved&&saved.start)||DEF.start;M.end=(saved&&saved.end)||DEF.end;
const save=()=>{try{localStorage.setItem('robotPts',JSON.stringify({start:M.start,end:M.end}))}catch(e){}};
function hint(){[['bS','start'],['bE','end'],['bA','area']].forEach(x=>$(x[0]).classList.toggle('on',M.pick===x[1]));$('map').classList.toggle('picking',!!M.pick);
  $('hint').textContent=M.pick==='area'?`Click the map to add the corners of the survey area (${A.pts.length} so far), then press Finish area.`:M.pick?`Click the map to place the ${M.pick} point.`:'Choose Set start or Set end, then click the map or search a place. Use the area survey tools to cover a whole area.'}
function placeMarker(k){const m=k==='start'?'sM':'eM';if(!M[k]){if(M[m]){map.removeLayer(M[m]);M[m]=null}$(k==='start'?'sLoc':'tLoc').textContent='not set';return}
  if(M[m])M[m].setLatLng(M[k]);else M[m]=L.marker(M[k],{icon:pin(k==='start'?'#22a06b':'#ef4444',k==='start'?'S':'E')}).addTo(map);
  $(k==='start'?'sLoc':'tLoc').textContent=`${f4(M[k][0])}° N, ${f4(M[k][1])}° E`}
function setPoint(k,ll){M[k]=ll;placeMarker(k);save();planRoute();sendDest()}
async function planRoute(){
  if(!M.start||!M.end){routeL.setLatLngs([]);M.route=[];M.cum=[0];M.total=0;$('plan').textContent='-';MS=null;showMission();return}
  const tok=++M.tok;let coords=[M.start,M.end],src='straight line';
  try{const r=await fetch(`https://router.project-osrm.org/route/v1/driving/${M.start[1]},${M.start[0]};${M.end[1]},${M.end[0]}?overview=full&geometries=geojson`);
    const d=await r.json();if(d.routes&&d.routes[0]){coords=d.routes[0].geometry.coordinates.map(c=>[c[1],c[0]]);src='road route'}}catch(e){}
  if(tok!==M.tok)return;
  M.route=coords;M.cum=[0];for(let i=1;i<coords.length;i++)M.cum.push(M.cum[i-1]+hav(coords[i-1],coords[i]));M.total=M.cum[M.cum.length-1];
  routeL.setLatLngs(coords);map.fitBounds(routeL.getBounds(),{padding:[30,30]});
  $('plan').textContent=`${fm(M.total)} (${src})`;
  S.trail=[];S.dist=0;M.simD=0;trailL.setLatLngs([]);
  routeL.setStyle({color:'#3b82f6'});M.step=Math.max(25,M.total/90);MS=gotoMission();clearData();showMission();
}
async function sendDest(){if(CONFIG.mode!=='http'||!CONFIG.destUrl||!M.start||!M.end)return;
  try{await fetch(CONFIG.destUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'goto',start:M.start,end:M.end})})}catch(e){}}
map.on('click',e=>{if(!M.pick)return;const ll=[e.latlng.lat,e.latlng.lng];if(M.pick==='area'){addVertex(ll);return}const k=M.pick;M.pick=null;hint();setPoint(k,ll)});
$('bS').onclick=()=>{M.pick=M.pick==='start'?null:'start';hint()};
$('bE').onclick=()=>{M.pick=M.pick==='end'?null:'end';hint()};
$('bR').onclick=()=>{const e=S.trail[S.trail.length-1];if(e)setPoint('start',e);else $('hint').textContent='No robot position received yet.'};
$('bC').onclick=()=>{M.start=M.end=null;M.pick=null;placeMarker('start');placeMarker('end');save();planRoute();hint()};
async function search(){const q=$('q').value.trim();if(!q)return;
  try{const r=await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q='+encodeURIComponent(q));const d=await r.json();
    if(!d[0]){$('hint').textContent='No place found.';return}
    const ll=[+d[0].lat,+d[0].lon];if(M.pick==='start'||M.pick==='end'){const k=M.pick;M.pick=null;hint();setPoint(k,ll)}else if(M.pick==='area'){addVertex(ll);map.setView(ll,16)}else map.setView(ll,16)}
  catch(e){$('hint').textContent='Search is unavailable right now.'}}
$('go').onclick=search;$('q').addEventListener('keydown',e=>{if(e.key==='Enter')search()});
/* ===== AREA SURVEY: cover a drawn area in lanes, collect data, return to start ===== */
const areaL=L.polygon([],{color:'#f59e0b',weight:2,fillOpacity:.12,dashArray:'4 4',interactive:false}).addTo(map);
const vertL=L.layerGroup().addTo(map),dataL=L.layerGroup().addTo(map);
const tc=document.createElement('div');tc.id='toasts';tc.setAttribute('role','status');tc.setAttribute('aria-live','polite');document.body.appendChild(tc);
function toast(title,kind,text,ms){const d=document.createElement('div');d.className='toast '+(kind||'info');d.innerHTML='<b></b><span></span><button aria-label="Dismiss">×</button>';
  d.children[0].textContent=title;d.children[1].textContent=text||'';d.lastChild.onclick=()=>d.remove();tc.appendChild(d);setTimeout(()=>d.remove(),ms||9000)}
const fmA=m=>m>=10000?(m/10000).toFixed(2)+' ha':Math.round(m)+' m²';
function polyArea(p){const o=p[0],kx=111320*Math.cos(o[0]*Math.PI/180),ky=110540,q=p.map(a=>[(a[1]-o[1])*kx,(a[0]-o[0])*ky]);let s=0;
  for(let i=0;i<q.length;i++){const a=q[i],b=q[(i+1)%q.length];s+=a[0]*b[1]-b[0]*a[1]}return Math.abs(s)/2}
function updArea(){A.m2=A.pts.length>=3?polyArea(A.pts):0;$('areaInfo').textContent=A.done?'Area ready: '+fmA(A.m2):(A.pts.length?A.pts.length+' corners':'No area')}
function drawVerts(){vertL.clearLayers();if(!A.done)A.pts.forEach(p=>vertL.addLayer(L.circleMarker(p,{radius:5,color:'#f59e0b',fillColor:'#fff',fillOpacity:1,weight:2,interactive:false})));areaL.setLatLngs(A.pts)}
function addVertex(ll){if(A.done){A.pts=[];A.done=false;clearData()}A.pts.push(ll);drawVerts();updArea();hint()}
function clearArea(){A.pts=[];A.done=false;drawVerts();updArea();hint()}
function finishArea(){if(A.pts.length<3){toast('Add at least 3 corners','warn','Click the map to add the corners of the area first.');return}
  A.done=true;M.pick=null;drawVerts();updArea();map.fitBounds(areaL.getBounds(),{padding:[30,30]});hint()}
/* lanes run east-west, spaced "gap" metres apart, alternating direction (works best for simple shapes) */
function lawnmower(poly,gap){
  const la=poly.reduce((s,p)=>s+p[0],0)/poly.length,lo=poly.reduce((s,p)=>s+p[1],0)/poly.length,kx=111320*Math.cos(la*Math.PI/180),ky=110540;
  const P=poly.map(p=>[(p[1]-lo)*kx,(p[0]-la)*ky]),ys=P.map(p=>p[1]),y0=Math.min(...ys),y1=Math.max(...ys),Y=[];
  for(let y=y0+gap/2;y<y1;y+=gap)Y.push(y);if(!Y.length)Y.push((y0+y1)/2);
  const out=[];let dir=1;
  Y.forEach(y=>{const xs=[];
    for(let i=0;i<P.length;i++){const a=P[i],b=P[(i+1)%P.length];if((a[1]<=y&&b[1]>y)||(b[1]<=y&&a[1]>y))xs.push(a[0]+(y-a[1])/(b[1]-a[1])*(b[0]-a[0]))}
    xs.sort((p,q)=>p-q);const segs=[];for(let i=0;i+1<xs.length;i+=2)segs.push([xs[i],xs[i+1]]);
    if(dir<0)segs.reverse();
    segs.forEach(s=>{out.push(dir>0?[s[0],y]:[s[1],y]);out.push(dir>0?[s[1],y]:[s[0],y])});
    if(segs.length)dir=-dir});
  return out.map(p=>[la+p[1]/ky,lo+p[0]/kx]);
}
const wpR=()=>Math.max(15,CONFIG.mode==='sim'?M.step/2+3:0);
function buildPts(m){m.pts=[M.start,...m.wps];m.cum=[0];for(let i=1;i<m.pts.length;i++)m.cum.push(m.cum[i-1]+hav(m.pts[i-1],m.pts[i]));m.len=m.cum[m.cum.length-1]||1}
function gotoMission(){if(!M.end||!M.start)return null;const m={type:'goto',wps:[M.end],n:1,idx:0,R:wpR(),done:false,status:'Heading to the end point',pct:0,t0:Date.now()};buildPts(m);return m}
function clearData(){dataL.clearLayers()}
function showMission(){const m=MS;$('mstat').textContent=m?m.status:'Idle';$('mbar').style.width=(m?m.pct||0:0)+'%';
  $('msamp').textContent=m&&m.type==='survey'?m.samples:'-';$('bSx').disabled=!(m&&m.type==='survey'&&!m.done)}
function startSurvey(){
  if(!M.start){toast('Set a start point first','warn','The rover returns to the start point after the survey.');return}
  if(!A.done){toast('Draw and finish an area first','warn','Use Draw area, click the corners, then Finish area.');return}
  const gap=Math.max(3,Math.min(200,+$('gap').value||15)),lanes=lawnmower(A.pts,gap);
  if(lanes.length<2){toast('Area is too small','warn','Try a bigger area or a smaller lane gap.');return}
  M.tok++;const route=[M.start,...lanes,M.start];
  M.route=route;M.cum=[0];for(let i=1;i<route.length;i++)M.cum.push(M.cum[i-1]+hav(route[i-1],route[i]));M.total=M.cum[M.cum.length-1];M.step=Math.max(25,M.total/90);M.simD=0;
  routeL.setLatLngs(route);routeL.setStyle({color:'#f59e0b'});map.fitBounds(routeL.getBounds(),{padding:[30,30]});
  S.trail=[];S.dist=0;trailL.setLatLngs([]);clearData();
  MS={type:'survey',wps:[...lanes,M.start],n:lanes.length,idx:0,R:wpR(),done:false,status:'Heading to the area',pct:0,t0:Date.now(),samples:0,sum:{temp:0,hum:0,gas:0,lux:0,aqi:0},gasMax:0};buildPts(MS);
  $('plan').textContent=`${fm(M.total)} survey route`;$('report').textContent='';showMission();
  toast('Survey started','info',`Covering ${fmA(A.m2)} in lanes ${gap} m apart, then returning to the start point.`);
  if(CONFIG.mode==='http'&&CONFIG.destUrl)fetch(CONFIG.destUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'survey',start:M.start,area:A.pts,laneGap:gap,path:MS.wps})}).catch(()=>{});
}
function collect(p){const m=MS;if(!m||m.type!=='survey'||m.done||m.idx<1||m.idx>=m.n)return;
  m.samples++;for(const k in m.sum)m.sum[k]+=p[k];m.gasMax=Math.max(m.gasMax,p.gas);
  L.circleMarker(S.trail[S.trail.length-1],{radius:4,weight:1,color:'#fff',fillOpacity:.9,fillColor:p.gas<100?'#22a06b':p.gas<130?'#f59e0b':'#ef4444'})
   .bindTooltip(`${p.t}: ${p.temp} °C, ${p.hum} %, gas ${p.gas} ppm, ${p.lux} lux, AQI ${p.aqi}`).addTo(dataL);
  showMission()}
function track(e){
  const m=MS;if(!m||m.done)return;
  /* advance when the robot is near the next waypoint (looks 2 ahead so a missed waypoint cannot stall the mission) */
  for(let go=true;go;){go=false;let hit=-1;
    for(let k=0;k<3&&m.idx+k<m.wps.length;k++)if(hav(e,m.wps[m.idx+k])<m.R)hit=m.idx+k;
    if(hit>=0){let ni=hit+1;if(m.type==='survey'&&!m.f2&&ni>m.n)ni=m.n;if(ni>m.idx){m.idx=ni;go=m.type==='goto'?false:false}}}
  if(m.type==='goto'){
    if(m.idx>=1){m.done=true;m.pct=100;m.status='Arrived at the end point';toast('Rover reached the end point','success',`Trip finished after ${fm(S.dist)}.`);showMission()}
    else{const d=hav(e,m.wps[0]);m.pct=Math.round(Math.max(0,Math.min(1,1-d/m.len))*100);showMission()}
    return}
  if(m.idx>=1&&!m.f1){m.f1=1;m.status='Surveying the area';toast('Rover reached the survey area','info','Data collection has started.')}
  if(m.idx>=m.n&&!m.f2){m.f2=1;m.status='Returning to the start point';toast('Area survey complete','success','All lanes are covered. The rover is returning to the start point.')}
  if(m.idx>m.n&&!m.f3){m.f3=1;m.done=true;m.pct=100;m.status='Mission complete';
    const s=Math.round((Date.now()-m.t0)/1000),n=Math.max(1,m.samples),av=k=>(m.sum[k]/n).toFixed(k==='temp'?1:0);
    const msg=`Collected ${m.samples} samples over ${fmA(A.m2)} (${fm(S.dist)} driven in ${Math.floor(s/60)} min ${s%60} s). Average: ${av('temp')} °C, ${av('hum')} % humidity, gas ${av('gas')} ppm (max ${m.gasMax}), ${av('lux')} lux, AQI ${av('aqi')}.`;
    toast('Rover is back at the start point','success','The trip is finished.');
    setTimeout(()=>toast('Survey mission complete','success',msg,20000),700);
    $('report').textContent='Last survey: '+msg;showMission();return}
  const i=Math.min(m.idx,m.wps.length-1),seg=m.cum[i+1]-m.cum[i],f=seg>1?Math.max(0,Math.min(1,1-hav(e,m.wps[i])/seg)):1;
  m.pct=Math.round((m.cum[i]+seg*f)/m.len*100);$('rem').textContent=m.pct+'% of mission';showMission();
}
$('bA').onclick=()=>{if(A.done)clearArea();M.pick=M.pick==='area'?null:'area';hint()};
$('bAu').onclick=()=>{if(A.done)return;A.pts.pop();drawVerts();updArea();hint()};
$('bAf').onclick=finishArea;$('bAc').onclick=clearArea;$('bSv').onclick=startSurvey;
$('bSx').onclick=()=>{if(MS&&MS.type==='survey'&&!MS.done){toast('Survey cancelled','warn','The rover goes back to the normal start to end trip.');planRoute()}};
updArea();showMission();

placeMarker('start');placeMarker('end');hint();planRoute();
setTimeout(()=>map.invalidateSize(),300);

/* test mode: if the Manual sensor values panel is ON, its numbers replace the sensor readings */
function applyManual(p){
  const M2=window.MANUAL;if(!M2||!M2.on)return p;
  const q=Object.assign({},p);
  for(const k in M2.v){const v=M2.v[k],n=M2.noise?v*(1+(Math.random()-.5)*.04):v;q[k]=k==='temp'?+n.toFixed(1):Math.round(n)}
  q.manual=true;return q;
}
function ingest(p){
  p=applyManual(p);
  S.pk++;
  const t=p.t||new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  S.tot.sens++;S.tot.gps++;S.tot.up++;
  if(SENS.every(s=>typeof p[s[1]]==='number'))S.ok.sens++;
  if(typeof p.lat==='number'&&typeof p.lon==='number')S.ok.gps++;
  if(p.uploaded!==false)S.ok.up++;
  S.hist.push(p);S.n++;addHistory(p);
  SENS.forEach(s=>S.sum[s[1]]=(S.sum[s[1]]||0)+p[s[1]]);
  cLine.data.labels.push(t);cLine.data.datasets.forEach((d,i)=>d.data.push(p[SENS[i][1]]));
  if(cLine.data.labels.length>MAXPTS){cLine.data.labels.shift();cLine.data.datasets.forEach(d=>d.data.shift())}
  cLine.update();
  cAvg.data.datasets[0].data=SENS.map(s=>+(S.sum[s[1]]/S.n).toFixed(1));cAvg.update();
  const pos=[p.lat,p.lon],last=S.trail[S.trail.length-1];
  if(last)S.dist+=hav(last,pos);S.trail.push(pos);
  S.net=[S.net[0],S.net[1],S.net[2],S.net[3]].map((v,i)=>Math.max(40,Math.min(50,Math.round(v+(Math.random()-.5)*2))));
  cNet.data.datasets[0].data=S.net;cNet.update();
  document.getElementById('pk').textContent=S.pk;
  document.getElementById('pkt').textContent=JSON.stringify(p);
  updateIntelligence(p);
  evaluateSafety(p);
  collect(p);draw();rings();recordHistories(p);
  if(window.__testOut)window.__testOut(p);
}
function draw(){
  if(!S.trail.length)return;
  const e=S.trail[S.trail.length-1];
  trailL.setLatLngs(S.trail);
  if(M.rM)M.rM.setLatLng(e);else M.rM=L.marker(e,{icon:pin('#3b82f6','R'),zIndexOffset:1000}).addTo(map);
  if($('follow').checked&&!map.getBounds().contains(e))map.panTo(e);
  $('eLoc').textContent=`${f4(e[0])}° N, ${f4(e[1])}° E`;
  $('dist').textContent=fm(S.dist);
  if(M.end){const r=hav(e,M.end);$('rem').textContent=r<15?'Reached destination':fm(r)}
  track(e);
}
function rings(){RINGS.forEach((r,i)=>{const k=r[1],v=S.tot[k]?Math.round(S.ok[k]/S.tot[k]*100):0;
  document.getElementById('rg'+i).setAttribute('stroke-dashoffset',251.3*(1-v/100));document.getElementById('rt'+i).textContent=v+'%'})}

/* Two-axis differential-drive joystick. Live mode POSTs motor commands to CONFIG.commandUrl. */
const joy=$('joystick'),knob=$('joyKnob'),speed=$('speed');
let joyActive=false,joyX=0,joyY=0,lastCommandAt=0,emergencyLatched=false;
function motorCommand(x,y){
  const max=+speed.value/100, left=Math.max(-1,Math.min(1,y+x))*max, right=Math.max(-1,Math.min(1,y-x))*max;
  const pct=v=>Math.round(v*100);
  $('leftMotor').textContent=pct(left)+'%';$('rightMotor').textContent=pct(right)+'%';
  const dir=Math.hypot(x,y)<.12?'STOP':Math.abs(y)>Math.abs(x)?(y>0?'FORWARD':'BACKWARD'):x<0?'LEFT':'RIGHT';
  $('joyDirection').textContent=dir;$('joyState').textContent=dir==='STOP'?'STOPPED':'MOVING';
  $('joyCommand').textContent=`L ${pct(left)} / R ${pct(right)}`;
  const payload={mode:'manual',x:+x.toFixed(2),y:+y.toFixed(2),speed:+speed.value,left:+left.toFixed(2),right:+right.toFixed(2),leftPercent:pct(left),rightPercent:pct(right),stop:dir==='STOP'};
  if(CONFIG.mode==='http'&&CONFIG.commandUrl&&Date.now()-lastCommandAt>100){
    lastCommandAt=Date.now();fetch(CONFIG.commandUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(r=>{if(!r.ok)throw Error('command rejected');cmdDone(0,.2,true)}).catch(()=>{$('joyCommand').textContent='Command link error';});
  } else if(CONFIG.mode==='sim'&&dir!=='STOP') setTimeout(()=>cmdDone(0,.2+Math.random()*.3,true),150);
}
function placeKnob(x,y){const r=joy.getBoundingClientRect(),cx=r.width/2,cy=r.height/2,limit=r.width*.34,mag=Math.hypot(x,y),scale=mag>limit?limit/mag:1;
  const px=x*scale,py=y*scale;knob.style.left=(cx+px)+'px';knob.style.top=(cy+py)+'px';
  joyX=px/limit;joyY=py/limit;motorCommand(joyX,-joyY);
}
function joyPoint(e){const r=joy.getBoundingClientRect();placeKnob(e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2)}
joy.addEventListener('pointerdown',e=>{if(emergencyLatched)return;joyActive=true;joy.setPointerCapture(e.pointerId);joyPoint(e)});
joy.addEventListener('pointermove',e=>{if(joyActive&&!emergencyLatched)joyPoint(e)});
function releaseJoy(){joyActive=false;knob.style.left='50%';knob.style.top='50%';joyX=joyY=0;motorCommand(0,0)}
joy.addEventListener('pointerup',releaseJoy);joy.addEventListener('pointercancel',releaseJoy);
speed.addEventListener('input',()=>{$('speedVal').textContent=speed.value+'%';if(joyActive)motorCommand(joyX,-joyY)});
$('emergencyStop').onclick=()=>{
  emergencyLatched=true;releaseJoy();motorCommand(0,0);
  $('joyState').textContent='EMERGENCY STOP';$('joyCommand').textContent='MOTORS LOCKED';
  showToast('EMERGENCY STOP ACTIVATED','Rover movement has been halted. Reset the stop before driving again.','danger',0);
  showAlert('EMERGENCY STOP','Manual emergency stop pressed. Rover movement is locked until reset.','emergency');
  const reset=$('resetEmergency');if(reset)reset.hidden=false;
};
function cmdDone(d,sec,ok){S.tot.cmd++;if(ok)S.ok.cmd++;S.resp[0]=+sec.toFixed(1);cRes.data.datasets[0].data=S.resp;cRes.update();rings()}



/* On-screen safety notifications and environmental danger state. */
const activeAlerts=new Set();
function showToast(title,message,kind='warn',duration=6500){
  const region=$('toastRegion');if(!region)return;
  const item=document.createElement('div');item.className='toast '+kind;
  const heading=document.createElement('b');heading.textContent=title;
  const detail=document.createElement('span');detail.textContent=message;
  const close=document.createElement('button');close.type='button';close.setAttribute('aria-label','Dismiss notification');close.textContent='×';close.onclick=()=>item.remove();
  item.append(heading,detail,close);region.appendChild(item);
  if(duration>0)setTimeout(()=>item.remove(),duration);
}
function showAlert(title,message,key){
  $('alertTitle').textContent=title;$('alertMessage').textContent=message;
  $('alertBanner').hidden=false;
  if(key==='emergency'){$('dangerVeil').hidden=false;$('dangerHeading').textContent='EMERGENCY STOP';$('dangerText').textContent=message;}
}
function clearAlert(){
  $('alertBanner').hidden=true;$('dangerVeil').hidden=true;
}
$('dismissAlert').onclick=()=>{$('alertBanner').hidden=true;};
$('ackDanger').onclick=()=>{$('dangerVeil').hidden=true;};
$('resetEmergency').onclick=()=>{
  emergencyLatched=false;$('resetEmergency').hidden=true;$('joyState').textContent='STOPPED';
  $('joyCommand').textContent='Ready';$('joyDirection').textContent='STOP';
  motorCommand(0,0);clearAlert();showToast('Emergency stop reset','Rover remains stationary. Move the joystick when it is safe.','success');
};
function evaluateSafety(p){
  const flags=[];
  if(Number(p.gas)>=150)flags.push(`Gas/smoke ${p.gas} ppm (limit 150 ppm)`);
  if(Number(p.aqi)>=120)flags.push(`Air quality AQI ${p.aqi} (limit 120)`);
  if(Number(p.temp)>=40)flags.push(`Temperature ${p.temp} °C (limit 40 °C)`);
  if(Number(p.hum)>=85)flags.push(`Humidity ${p.hum}% (limit 85%)`);
  const key=flags.slice().sort().join('|');
  if(flags.length){
    document.body.classList.add('danger-mode');
    $('alertBanner').hidden=false;
    $('alertTitle').textContent='DANGER: SENSOR LIMIT EXCEEDED';
    $('alertMessage').textContent=flags.join(' · ');
    $('dangerVeil').hidden=false;
    $('dangerHeading').textContent='ENVIRONMENTAL DANGER';
    $('dangerText').textContent=flags.join('. ')+'. Stop the rover and inspect the area.';
    if(!activeAlerts.has(key)){showToast('DANGER DETECTED',flags.join(' · '),'danger',0);activeAlerts.add(key);}
  }else{
    document.body.classList.remove('danger-mode');
    $('dangerVeil').hidden=true;
    if(activeAlerts.size){showToast('Sensor readings back within configured limits','Continue monitoring the environment.','success');}
    activeAlerts.clear();
    if(!emergencyLatched)$('alertBanner').hidden=true;
  }
}

/* Transparent demo risk screening. This is NOT a trained ML model yet.
   It provides a baseline while real sensor samples are collected for model training. */
function updateIntelligence(p){
  const flags=[];
  if(p.gas>=150)flags.push('High gas reading');
  if(p.aqi>=120)flags.push('Poor air quality');
  if(p.temp>=40)flags.push('High temperature');
  if(p.hum>=85)flags.push('High humidity');
  const score=Math.min(100,flags.length*25+(p.gas>=130?10:0)+(p.aqi>=100?10:0));
  const risk=score>=60?'HIGH':score>=25?'MODERATE':'LOW';
  $('anomalyScore').textContent=score+'/100';$('anomalyLabel').textContent=flags.length?flags.join(' · '):'No threshold anomaly detected';
  $('riskLevel').textContent=risk;$('riskAdvice').textContent=risk==='HIGH'?'Stop and investigate environment':risk==='MODERATE'?'Monitor and consider rerouting':'Conditions within demo limits';
  $('mlFinding').textContent=flags.length?flags[0]:'No immediate environmental warning';
  $('mlStatus').textContent='BASELINE SCREENING · NOT ML';
  $('mlAdvice').textContent='Current demo assessment uses fixed thresholds, not machine learning. Next: collect labelled rover data, train an anomaly classifier (e.g. Random Forest) and validate it before enabling ML-based alerts or autonomous decisions.';
}

/* data sources */
function posAt(d){const R=M.route,c=M.cum;if(R.length<2)return M.start||DEF.start;if(d>=M.total)return R[R.length-1];let i=1;while(c[i]<d)i++;
  const f=(d-c[i-1])/((c[i]-c[i-1])||1);return[R[i-1][0]+(R[i][0]-R[i-1][0])*f,R[i-1][1]+(R[i][1]-R[i-1][1])*f]}
function sim(){
  const a=posAt(M.simD),k=S.pk,w=n=>(Math.random()-.5)*n,jt=M.simD<M.total?1:0;
  M.simD+=M.step; /* demo speed: whole mission takes about 3 minutes */
  ingest({t:new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'}),
   temp:+(28.5+w(1.2)).toFixed(1),hum:Math.round(62+w(8)),gas:Math.round(115+Math.sin(k/5)*20+w(10)),
   lux:Math.round(380+Math.min(k,40)*2+w(40)),aqi:Math.round(75+w(10)),
   lat:a[0]+w(.00001)*jt,lon:a[1]+w(.00001)*jt,uploaded:Math.random()>.03});
}
async function poll(){try{const r=await fetch(CONFIG.url);ingest(await r.json())}catch(e){document.getElementById('mode').textContent='Waiting for data'}}
document.getElementById('mode').textContent=CONFIG.mode==='sim'?'Simulation mode':'Live: '+CONFIG.url;
setInterval(CONFIG.mode==='sim'?sim:poll,CONFIG.interval);
setInterval(()=>document.getElementById('clock').textContent=new Date().toLocaleTimeString(),1000);
CONFIG.mode==='sim'?sim():poll();


/* Local camera preview. For a rover-mounted camera, replace with the ESP32-CAM
   stream URL when the camera module and network endpoint are selected. */
let cameraStream=null;
$('startCamera').onclick=async()=>{
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('Camera access requires HTTPS or localhost in a supported browser.');
    cameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'},audio:false});
    $('cameraVideo').srcObject=cameraStream;$('cameraPlaceholder').hidden=true;
    $('cameraStatus').textContent='LIVE PREVIEW';$('cameraStatus').classList.add('live');
    $('startCamera').disabled=true;$('stopCamera').disabled=false;
    showToast('Camera preview started','Browser camera is streaming in the dashboard.','success');
  }catch(err){showToast('Camera unavailable',err.message||'Allow camera permission and try again.','warn',9000);}
};
$('stopCamera').onclick=()=>{
  if(cameraStream)cameraStream.getTracks().forEach(t=>t.stop());
  cameraStream=null;$('cameraVideo').srcObject=null;$('cameraPlaceholder').hidden=false;
  $('cameraStatus').textContent='CAMERA OFFLINE';$('cameraStatus').classList.remove('live');
  $('startCamera').disabled=false;$('stopCamera').disabled=true;
};
window.addEventListener('beforeunload',()=>{if(cameraStream)cameraStream.getTracks().forEach(t=>t.stop());});

/* ===== DATA HISTORY table (newest first, live) ===== */
function addHistory(p){
  const HIST_ROWS=60,HIST_KEEP=5000;
  if(S.hist.length>HIST_KEEP)S.hist.shift();
  const tb=document.getElementById('histBody');if(!tb)return;
  const tr=document.createElement('tr'),bad={gas:p.gas>=150,aqi:p.aqi>=120,temp:p.temp>=40,hum:p.hum>=85};
  [['t',p.t],['temp',p.temp],['hum',p.hum],['gas',p.gas],['lux',p.lux],['aqi',p.aqi],['lat',(+p.lat).toFixed(5)],['lon',(+p.lon).toFixed(5)]].forEach(c=>{
    const td=document.createElement('td');td.textContent=c[1];if(bad[c[0]])td.className='bad';tr.appendChild(td)});
  tb.insertBefore(tr,tb.firstChild);while(tb.children.length>HIST_ROWS)tb.removeChild(tb.lastChild);
  document.getElementById('histCount').textContent=`${S.hist.length} readings · showing last ${tb.children.length}`;
}
document.getElementById('histClear').onclick=()=>{S.hist.length=0;document.getElementById('histBody').textContent='';document.getElementById('histCount').textContent='0 readings'};
document.getElementById('histCsv').onclick=()=>{
  const cols=['t','temp','hum','gas','lux','aqi','lat','lon'];
  const csv=[cols.join(',')].concat(S.hist.map(p=>cols.map(c=>p[c]).join(','))).join('\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='rover-data-history.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};

/* ===== history tables for cards 4 and 5 (no top-level const/let here: ingest() runs before this part of the file) ===== */
function histTable(id,file){
  const H=(window.__H=window.__H||{});if(H[id])return H[id];
  const host=document.getElementById(id);if(!host)return null;
  host.innerHTML='<div class="hist-head"><b></b><span class="sub"></span><span class="hist-btns"><button>Download CSV</button><button>Clear</button></span></div><div class="hist-scroll"><table><thead><tr></tr></thead><tbody></tbody></table></div>';
  const h=H[id]={rows:[],cols:null,tb:host.querySelector('tbody'),cnt:host.querySelector('.sub'),head:host.querySelector('thead tr'),title:host.querySelector('b')};
  const btn=host.querySelectorAll('button');
  btn[0].onclick=()=>{const csv=[h.cols.join(',')].concat(h.rows.map(r=>r.join(','))).join('\n');
    const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)};
  btn[1].onclick=()=>{h.rows.length=0;h.tb.textContent='';h.cnt.textContent='0 snapshots'};
  return h;
}
function histAdd(id,file,title,cols,vals,cls){
  const h=histTable(id,file);if(!h)return;
  if(!h.cols){h.cols=cols;h.title.textContent=title;cols.forEach((c,i)=>{const th=document.createElement('th');th.textContent=c;h.head.appendChild(th)})}
  h.rows.push(vals);if(h.rows.length>5000)h.rows.shift();
  const tr=document.createElement('tr');vals.forEach((v,i)=>{const td=document.createElement('td');td.textContent=v;if(cls&&cls[i])td.className=cls[i];tr.appendChild(td)});
  h.tb.insertBefore(tr,h.tb.firstChild);while(h.tb.children.length>60)h.tb.removeChild(h.tb.lastChild);
  h.cnt.textContent=`${h.rows.length} snapshots · last ${h.tb.children.length}`;
}
function recordHistories(p){
  const pc=k=>S.tot[k]?Math.round(S.ok[k]/S.tot[k]*100):null,cl=v=>v==null?'':v<70?'bad':v<90?'low':'';
  const a=pc('sens'),g=pc('gps'),u=pc('up'),m=pc('cmd'),f=v=>v==null?'—':v;
  histAdd('perfHist','system-performance-history.csv','System performance history',['Time','Sensor %','GPS %','Upload %','Command %'],[p.t,f(a),f(g),f(u),f(m)],['',cl(a),cl(g),cl(u),cl(m)]);
  histAdd('netHist','network-history.csv','Network history (packets / min)',['Time','Sensor','GPS','Status','Commands'],[p.t].concat(S.net));
}
