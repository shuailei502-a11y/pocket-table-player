const $=id=>document.getElementById(id);
// Only local audio from the mounted, user-selected library. Effects use a
// bounded decode cache. Stream one track instead of decoding all tracks.
const tableAudio=(()=>{
 const files=new Map(),cache=new Map(),voices=new Set();
 let ac,effects,music,media,track='',src='',requested='',rate=1,level=0;
 let rejected=false,playing=false;
 const clamp=(v,hi)=>Math.max(0,Math.min(Number(v)||0,hi));
 function status(){
  $('enable-audio').hidden=!ac||document.hidden||
    (ac.state==='running'&&(!rejected||!requested||level===0));
 }
 function onTap(){
  if(!ac||document.hidden)return;
  if(ac.state!=='running')ac.resume().then(status,status);
  if(media&&media.paused&&track&&level>0&&!playing)startTrack();
 }
 function startTrack(){
  if(!media||playing||!track||document.hidden||!level)return;
  const key=track;
  playing=true;
  media.play().then(()=>{if(key===track)rejected=false},()=>{
    if(key===track)rejected=true;
  }).finally(()=>{if(key===track)playing=false;status()});
 }
 function open(){
  if(ac||!window.AudioContext?.prototype.decodeAudioData)return;
  try{
   ac=new AudioContext({latencyHint:'interactive'});
   effects=ac.createGain();music=ac.createGain();
   effects.connect(ac.destination);music.connect(ac.destination);
   media=new Audio();media.loop=true;media.preload='auto';
   media.preservesPitch=false;
   ac.createMediaElementSource(media).connect(music);
   ac.onstatechange=status;
   try{if(navigator.audioSession)navigator.audioSession.type='playback'}catch{}
   onTap();
   const silent=ac.createBufferSource();
   silent.buffer=ac.createBuffer(1,1,ac.sampleRate);
   silent.connect(effects);silent.start();
  }catch(e){console.warn('音频启动未完成',e.name);status()}
 }
 function remember(name,bytes){
  if(!ac)return;
  const m=/^resources\/sounds\/([\w-]+)\.ogg$/i.exec(name);
  if(m)files.set(m[1],new Blob([bytes],{type:'audio/ogg'}));
 }
 function playEffect(key,vol,speed){
  if(!files.has(key)||document.hidden||!(vol>0)||!effects)return;
  if(!cache.has(key)){
   if(cache.size>=36)cache.delete(cache.keys().next().value);
   const file=files.get(key);
   if(file.size>2*1024*1024)return;
   cache.set(key,file.arrayBuffer().then(buf=>ac.decodeAudioData(buf)).catch(()=>null));
  }
  const at=performance.now();
  cache.get(key).then(buffer=>{
   if(!buffer||document.hidden||performance.now()-at>350||ac.state!=='running')return;
   if(voices.size>=18){const oldest=voices.values().next().value;oldest.stop();voices.delete(oldest)}
   const v=ac.createBufferSource(),gain=ac.createGain();
   v.buffer=buffer;v.playbackRate.value=speed;gain.gain.value=vol;
   v.connect(gain);gain.connect(effects);voices.add(v);
   v.onended=()=>{voices.delete(v);v.disconnect();gain.disconnect()};
   v.start();
  }).catch(()=>{});
 }
 function stopTrack(){
  if(!media)return;
  media.pause();track='';playing=false;rejected=false;
  if(src){media.removeAttribute('src');media.load();URL.revokeObjectURL(src);src=''}
  status();
 }
 function message(s){
  if(!ac||!media||!music||!effects)return;
  const [,type,key,v,r]=s.split('|'),vol=clamp(v,2),speed=Math.max(0.25,clamp(r,4));
  if(type==='fx'){effects.gain.setTargetAtTime(vol,ac.currentTime,.01);return}
  if(type==='play'){playEffect(key,vol,speed);return}
  if(type==='stop'){
   requested='';stopTrack();
   for(const voice of voices)voice.stop();
   voices.clear();return;
  }
  if(type!=='track')return;
  requested=key;level=vol;rate=speed;
  if(!key||!files.has(key)){stopTrack();return}
  if(level===0){media.pause();status();return}
  if(track!==key){
   const previous=media.currentTime||0;
   stopTrack();track=key;src=URL.createObjectURL(files.get(key));
   media.src=src;
   if(previous)try{media.currentTime=previous}catch{}
  }
  media.playbackRate=rate;music.gain.setTargetAtTime(level,ac.currentTime,.025);
  if(media.paused&&!rejected)startTrack();
 }
 $('enable-audio').onclick=onTap;
 for(const event of ['touchend','pointerup','keydown'])document.addEventListener(event,onTap,{capture:true,passive:true});
 document.addEventListener('visibilitychange',()=>{
  if(!ac)return;
  if(document.hidden){media?.pause();ac.suspend().catch(()=>{})}
  else onTap();
 });
 window.addEventListener('pagehide',()=>{media?.pause()});
 return {open,remember,message};
})();
// Safari exposes a native switch tap on supported iPhones, but no
// vibration motor API. Run only once per direct finger tap, never on drag.
let touchFeedback=true,downTap;
try{touchFeedback=localStorage.getItem('LocalArcade.touch')!=='0'}catch{}
function pulse(){
 if(!touchFeedback)return;
 try{
  if(navigator.vibrate){navigator.vibrate(10);return}
  const button=document.createElement('input');
  // Some iOS releases implement the attribute without its IDL property.
  if(!('switch' in button)&&!/iPhone|iPad|iPod/.test(navigator.userAgent))return;
  button.type='checkbox';button.setAttribute('switch','');button.tabIndex=-1;
  const label=document.createElement('label');
  label.setAttribute('aria-hidden','true');
  label.style.cssText='position:fixed;left:-80px;top:0;opacity:0;pointer-events:none';
  label.appendChild(button);document.body.appendChild(label);
  try{label.click()}finally{label.remove()}
 }catch{}
}
$('touch-toggle').setAttribute('aria-pressed',String(touchFeedback));
$('touch-toggle').onclick=()=>{
 touchFeedback=!touchFeedback;
 $('touch-toggle').setAttribute('aria-pressed',String(touchFeedback));
 try{localStorage.setItem('LocalArcade.touch',touchFeedback?'1':'0')}catch{}
 pulse();
};
$('canvas').addEventListener('pointerdown',e=>{
 if(e.pointerType==='touch'&&e.isPrimary)downTap={id:e.pointerId,x:e.clientX,y:e.clientY};
},{passive:true});
$('canvas').addEventListener('pointercancel',()=>{downTap=null},{passive:true});
$('canvas').addEventListener('pointerup',e=>{
 if(downTap&&downTap.id===e.pointerId&&Math.hypot(e.clientX-downTap.x,e.clientY-downTap.y)<10)pulse();
 downTap=null;
},{passive:true});
let db,library,started=false,persisted=false;
let failedOnce=false,painted=false,watchdog;
// Only the framebuffer scales. The page, safe areas and pointer coordinates
// stay in CSS pixels. Bound the cost on tablets and other oversized displays.
const qualityButtons=Array.from(document.querySelectorAll('[data-quality]'));
let quality=3,keepCRT=false,showFPS=true;
try{
 const saved=Number(localStorage.getItem('LocalArcade.quality'));
 if([1,2,3].includes(saved))quality=saved;
 keepCRT=localStorage.getItem('LocalArcade.crt')==='1';
 showFPS=localStorage.getItem('LocalArcade.showFPS')!=='0';
}catch{}
function viewport(){
 const vertical=innerHeight>=innerWidth;
 const edge=!!(navigator.standalone||document.fullscreenElement||
    matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches);
 const long=Math.max(1,innerWidth,innerHeight),short=Math.max(1,Math.min(innerWidth,innerHeight));
 // Some installed WebKit views report one status-bar inset less than the
 // area actually painted. Only extend a near-fullscreen, unzoomed window.
 // Never size an ordinary browser tab or a split view to the whole screen.
 const full=Math.max(screen.width,screen.height),across=Math.min(screen.width,screen.height);
 const match=edge&&Math.abs((window.visualViewport?.scale||1)-1)<0.02&&
    full>=long&&across>=short&&full-long<=Math.min(100,0.13*full)&&across-short<=Math.min(80,0.16*across);
 return {vertical,edge,long:match?full:long,short:match?across:short,end:match?full-long:0};
}
function fitTable(){
 const v=viewport(),r=document.documentElement;
 r.toggleAttribute('data-portrait',v.vertical);
 r.toggleAttribute('data-edge',v.edge);
 for(const [key,value] of Object.entries({
   long:v.long,short:v.short,'view-w':v.vertical?v.short:v.long,
   'view-h':v.vertical?v.long:v.short,'end-gap':v.end
 }))r.style.setProperty('--'+key,value+'px');
 if(!started)qualityView();
}
function tablePixels(level=quality){
 const {long:w,short:h}=viewport();
 const ratio=Math.min(Math.max(1,devicePixelRatio||1),level,4096/w,Math.sqrt(4000000/(w*h)));
 return [Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio))];
}
function qualityView(){
 const pixels=tablePixels().join(' × ');
 let prior='';
 for(const b of qualityButtons){
   const v=tablePixels(Number(b.dataset.quality)).join(' × ');
   b.hidden=prior===v;
   b.setAttribute('aria-pressed',String(!b.hidden&&v===pixels));
   b.title=v;
   prior=v;
 }
 $('definition').textContent=pixels+' · ';
 $('crt').setAttribute('aria-checked',String(keepCRT));
 $('fps-toggle').setAttribute('aria-pressed',String(showFPS));
}
$('fps-toggle').onclick=()=>{
 showFPS=!showFPS;
 try{localStorage.setItem('LocalArcade.showFPS',showFPS?'1':'0')}catch{}
 qualityView();
};
// Sample completed iterations of the LÖVE render loop, independently of
// simulation speed. Never count a suspended/background interval as frames.
let windowStart=0,drawn=0;
document.addEventListener('visibilitychange',()=>{windowStart=drawn=0});
function sampleFrame(){
 if(document.hidden)return;
 const t=performance.now();
 if(!windowStart){windowStart=t;return}
 drawn++;
 if(t-windowStart>=1000){
  const value=Math.round(1000*drawn/(t-windowStart))+' FPS';
  if($('fps').textContent!==value)$('fps').textContent=value;
  windowStart=t;drawn=0;
 }
}
for(const b of qualityButtons)b.onclick=()=>{
 quality=Number(b.dataset.quality);
 try{localStorage.setItem('LocalArcade.quality',String(quality))}catch{}
 qualityView();
};
$('crt').onclick=()=>{
 keepCRT=!keepCRT;
 try{localStorage.setItem('LocalArcade.crt',keepCRT?'1':'0')}catch{}
 qualityView();
};
fitTable();
for(const type of ['resize','orientationchange','fullscreenchange','pageshow']){
 addEventListener(type,fitTable);
}
window.visualViewport?.addEventListener('resize',fitTable);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)fitTable()});
const pauseForPaint=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
function step(n,label){
 if(failedOnce||painted)return;
 $('step').textContent=label;
 Array.from($('ticks').children).forEach((bar,i)=>bar.classList.toggle('done',i<n));
}
function finishOpening(){
 if(failedOnce||painted)return;
 painted=true;
 clearTimeout(watchdog);
 $('launch').hidden=true;
 $('back').hidden=false;
 $('fps').hidden=!showFPS;
}
const log=s=>{
 if(typeof s==='string'&&s.startsWith('@ptable|')){
  try{tableAudio.message(s)}catch(e){console.warn('音频事件未完成',e.name)}
  return;
 }
 // Avoid a hidden DOM rewrite and a console message for every slow frame.
 if(typeof s==='string'&&s.startsWith('LONG DT @ '))return;
 console.log(String(s).slice(0,480));
 $('log').textContent=($('log').textContent+'\n'+s).slice(-1100);
};
function ready(x,persist){
 library=x;persisted=persist;$('play').hidden=false;$('pick').textContent='更换文件';$('pick').className='alt';
 $('msg').textContent=x.name+' · '+((x.blob.size||x.blob.byteLength)/1048576).toFixed(1)+' MiB'+(x.profile?' · 已适配':'');
 $('hint').textContent=(persist?'已保存至此浏览器。':'未保存，关闭后需重选。')+(x.profile?'横放手机后启动。':x.mods.length?'如需运行 MOD，请再选择 .mprofile 适配文件。':'请横放手机。');
 $('crt').hidden=!x.profile;
 LibraryUI.ready(x);
}
async function stored(){
 try{db=await new Promise((res,rej)=>{let r=indexedDB.open('LocalArcade',1);r.onupgradeneeded=()=>r.result.createObjectStore('library');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
 let r=db.transaction('library').objectStore('library').get('active');r.onsuccess=()=>{if(r.result&&!library)ready(r.result,true);else if(!library)$('msg').textContent='选择游戏文件，导入一次后即可离线打开。'};}
 catch{$('msg').textContent='此浏览器仅支持本次导入。'}
}
stored();
$('pick').onclick=()=>$('file').click();
$('file').onchange=async e=>{
 let files=Array.from(e.target.files);e.target.value='';if(!files.length)return;
 if(started)return;
 $('play').disabled=$('pick').disabled=true;
 $('log').textContent='';$('msg').textContent='正在校验本地文件…';
 try{
 const parts=files.filter(f=>/\.mprofile$/i.test(f.name)), games=files.filter(f=>!parts.includes(f));
 if(parts.length>1||games.length>1)throw Error('每次请选择一个游戏包和一个适配文件');
 const f=games[0];
 if(!f&&!library)throw Error('请先选择 .mpack 或同时选择两个文件');
 if((f?.size||0)>512*1024*1024)throw Error('文件超过 512 MiB');
 if(parts[0]?.size>4194304)throw Error('适配文件过大');
 const profile=parts.length?await parts[0].arrayBuffer():null;
 const meta=profile?await ModProfile.parse(profile):null;
 let data=new Uint8Array(f?await f.arrayBuffer():library.blob),isPack=false,hasMain=false;
 let z=fflate.unzipSync(data,{filter:h=>{if(h.name==='game.love')isPack=true;if(h.name==='main.lua')hasMain=true;return h.name==='library.json'&&h.originalSize<2000000}});
 let mods=[];
 if(isPack){
 let a=JSON.parse(fflate.strFromU8(z['library.json']));if(a.format!=='LoveLibrary1'||!Array.isArray(a.mods))throw Error('文件清单不符');mods=a.mods;
 if(meta && meta.game!==a.files['game.love'])throw Error('适配文件与游戏包不匹配')
 }else if(!hasMain)throw Error('未发现入口 main.lua');
 if(meta&&!isPack)throw Error('请搭配 .mpack 使用适配文件');
 let x={name:f?f.name:library.name,blob:data.buffer,isPack,mods,profile};let saved=false;
 if(db)try{await new Promise((res,rej)=>{let t=db.transaction('library','readwrite');t.oncomplete=res;t.onabort=()=>rej(t.error);t.objectStore('library').put(x,'active')});saved=true}catch(err){log(String(err))}
 ready(x,saved);
 }catch(err){$('msg').textContent='导入失败，之前的游戏仍保留';log(err)}
 finally{$('pick').disabled=false;if(!$('mods').matches('[aria-busy="true"]'))$('play').disabled=false}
};
function failed(err){
 if(failedOnce)return;
 failedOnce=true;
 clearTimeout(watchdog);
 $('launch').hidden=false;
 $('step').textContent=painted?'游戏画面已中断':'启动未完成';
 $('waitHint').textContent=String(err?.message||err||'请重新打开再试。').slice(0,200);
 $('return').hidden=false;
 $('back').hidden=true;
 log(err);
}
$('return').onclick=()=>location.reload();
$('back').onclick=()=>location.reload();
window.addEventListener('error',e=>{if(started)failed(e.message)});
window.addEventListener('unhandledrejection',e=>{if(started&&!painted)failed(e.reason)});
$('canvas').addEventListener('webglcontextlost',()=>{if(started)failed('图形资源已中断。请返回游戏库，选择均衡或流畅后重试。')});
$('play').onclick=async()=>{
 if(started)return;started=true;
 if(library.profile)tableAudio.open();
 $('home').hidden=true;
 $('launch').hidden=false;
 step(1,'正在检查本机文件');
 watchdog=setTimeout(()=>{
   if(painted||failedOnce)return;
   $('waitHint').textContent='首次启动可能较慢。可继续等待，或返回游戏库重试。';
   $('return').hidden=false;
 },25000);
 // Never block the game on a platform fullscreen/orientation prompt.
 if(!navigator.standalone&&!document.fullscreenElement&&document.fullscreenEnabled){
   (async()=>{try{await document.documentElement.requestFullscreen();await screen.orientation?.lock?.('landscape')}catch{}})();
 }
 try{
 await pauseForPaint();
 fitTable();
 const profile=library.profile?await ModProfile.parse(library.profile):null;
 const overlay=ModProfile.patcher(profile,{keepCRT});
 const custom=profile&&LibraryUI.enabled()?await Addons.prepare([...LibraryUI.reservedIds,'ncirc','mjpk']):null;
 step(2,'正在展开本地游戏');
 await pauseForPaint();
 let data=new Uint8Array(library.blob instanceof ArrayBuffer?library.blob:await library.blob.arrayBuffer()),game=data;
 if(library.isPack){
 let z=fflate.unzipSync(data,{filter:h=>h.name==='game.love'||h.name==='library.json'});
 game=z['game.love'];let info=JSON.parse(fflate.strFromU8(z['library.json']));
 if(crypto.subtle){let h=await ModProfile.sha(game);if(h!==info.files['game.love']||(profile&&h!==profile.game))throw Error('游戏文件校验失败')}
 }
 step(3,'正在读取存档和运行组件');
 await pauseForPaint();
 let frames=0;
 let args={arguments:['./'],canvas:$('canvas'),INITIAL_MEMORY:134217728,print:log,printErr:log,onAbort:failed,
 tableRotated:()=>innerHeight>=innerWidth,tablePixels,
 onRuntimeInitialized:()=>step(5,'正在绘制游戏画面'),
 postMainLoop:()=>{
   if(++frames===3){if(!showFPS)args.postMainLoop=null;requestAnimationFrame(finishOpening)}
   if(showFPS&&painted)sampleFrame();
 },
 preRun:[function(m){let fs=m||args;
 step(4,profile?'正在载入游戏和模组':'正在载入游戏');
 function mount(zip,prefix,filter){
 let total=0;
 const files=fflate.unzipSync(zip,{filter:h=>{
 if(!filter(h.name)||h.name.endsWith('/'))return false;
 if(!h.name||h.name.startsWith('/')||h.name.includes('\\')||h.name.split('/').some(t=>t==='.'||t==='..'||!t)||h.name.includes('\0')||/^(dev|proc|sys|home|tmp)\//i.test(h.name))throw Error('文件路径无效');
 if((total+=h.originalSize)>310000000)throw Error('展开数据超出本机限制');return true}});
 for(let [name,bytes] of Object.entries(files)){
 if(!prefix&&profile)tableAudio.remember(name,bytes);
 let i=name.lastIndexOf('/'),path=prefix+name.slice(0,i+1);if(path)fs.FS_createPath('/',path,true,true);
 fs.FS_createDataFile('/'+path,name.slice(i+1),overlay.apply(name,bytes),true,false,true)
 }}
 // Some fused LÖVE bundles retain offsets relative to the original container.
 let v=new DataView(game.buffer,game.byteOffset,game.byteLength),e=game.length-22;
 if(e>0&&v.getUint32(e,true)===0x06054b50){
  let start=e-v.getUint32(e+12,true),base=v.getUint32(e+16,true)-start;
  if(start>=0&&base>0&&v.getUint32(start,true)===0x02014b50){
    v.setUint32(e+16,start,true);
    for(let i=start;i<e;){
      if(v.getUint32(i,true)!==0x02014b50)throw Error('目录损坏');
      v.setUint32(i+42,v.getUint32(i+42,true)-base,true);
      i+=46+v.getUint16(i+28,true)+v.getUint16(i+30,true)+v.getUint16(i+32,true)
    }
  }
 }
 mount(game,'',()=>true);try{fs.FS_createDataFile('/','bit.lua',fflate.strToU8(luaBits),true,false,true)}catch{}
 if(library.isPack)mount(data,'',overlay.include);
 overlay.check();
 if(custom)log('已载入自定义 MOD 文件 '+custom(fs).length+' 组');
 if(persisted)library.blob=null;
 data=game=null;
 }]};
 if(window.embeddedWasm)args.wasmBinary=window.embeddedWasm;
 let module=await Love(args),pending=Promise.resolve(),leaving=false;
 let sync=()=>pending=pending.then(()=>new Promise(done=>{
   if(!module.persistLocal){log('本次无法保存进度');done(false);return}
   try{module.persistLocal(err=>{if(err)log('存档写入失败');done(!err)})}catch(e){log('存档写入失败');done(false)}
 }));
 const schedule=setInterval(()=>{if(!leaving)sync()},3000);
document.addEventListener('visibilitychange',()=>{if(document.hidden)sync()});
$('back').onclick=async()=>{
 if(leaving)return;
 leaving=true;$('back').textContent='保存中';
 if(await sync()){clearInterval(schedule);location.reload();return}
 $('back').textContent='无法保存 · 重试';leaving=false
};
 }catch(e){failed(e)}
};
if(location.protocol!=='file:'&&'serviceWorker' in navigator){
 const info=$('install');
 info.textContent='正在准备离线组件…';
 async function cached(){
    if(!navigator.serviceWorker.controller||!(await caches.keys()).includes('local-player-7.5'))return false;
    const cache=await caches.open('local-player-7.5');
    const all=['./','./index.html','./player.js','./compat.js','./fflate.js','./love.js','./love.wasm','./manifest.webmanifest','./icon.png','./addons.js','./modprofile.js','./library-ui.js'];
    return (await Promise.all(all.map(name=>cache.match(name,{ignoreVary:true})))).every(r=>r&&r.ok);
 }
 (async()=>{
    // An offline update check can fail while a complete installed shell works.
    const refresh=navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>null);
    let ok=await cached();
    if(!ok){
      if(await refresh){
        await Promise.race([navigator.serviceWorker.ready,new Promise(resolve=>setTimeout(resolve,20000))]);
        if(!navigator.serviceWorker.controller)await new Promise(resolve=>{navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true});setTimeout(resolve,2100)});
      }
      ok=await cached();
    }
    info.textContent=ok?'已准备好离线启动':'离线缓存未完成，请联网刷新';
    if(ok&&!navigator.standalone&&!matchMedia('(display-mode: standalone)').matches)
      info.textContent+=' · 请先添加到主屏幕，再从图标导入';
 })().catch(()=>info.textContent='离线缓存失败，请联网刷新');
}
