const $=id=>document.getElementById(id);
// All audio stays local. Use the same graph for the test, music and effects.
// In particular, no delayed HTMLMediaElement.play() or media-element routing.
const tableAudio=(()=>{
 const files=new Map(),cache=new Map(),voices=new Set();
 const test=$('sound-test'),statusText=$('sound-status'),retry=$('enable-audio');
 const clamp=(v,hi)=>Math.max(0,Math.min(Number(v)||0,hi));
 let ac,effects,music,stream,codec,loading,watch,release,oldSession;
 let gaming=false,issue='',requested='',rate=1,level=0,fx=1,position=0;
 let blocked=false,softFX=false,voiceEpoch=0,probeCount=0,feedback='',feedbackTimer;
 let sleeping=false,exiting=false,revision=0,lastClock=0,lastCheck=0,lastGesture=-Infinity;
 let attempted=false,fxIssue=false;
 const awake=()=>!sleeping&&!exiting&&!document.hidden;
 function show(){
  const ready=ac?.state==='running'&&!blocked;
  retry.hidden=!gaming||!awake();
  retry.textContent=issue||fxIssue||blocked?'重试':!ready?'开声':feedback||(!fx&&!level?'静音':'🔊︎');
  retry.title=issue||(fxIssue?'音效解码失败，点按重试':!fx&&!level?'游戏已静音，请在游戏设置内调整':'点按重建声音并试音');
  retry.setAttribute('aria-label',retry.title);
  if(!gaming&&statusText){
   statusText.textContent=issue||(blocked?'播放受限，请再点试音':ready?'已发送测试音，没听见可点重试':'等待声音授权');
   if(test)test.textContent=issue||ready||blocked?'重试':'试音';
  }
 }
 function fault(text){
  issue=text;show();
 }
 function session(active){
  try{
   const s=navigator.audioSession;
   if(!s)return;
   if(active){
    if(oldSession===undefined)oldSession=s.type||'auto';
    if(s.type!=='playback')s.type='playback';
   }else if(oldSession!==undefined){
    if(s.type==='playback')s.type=oldSession;
    oldSession=undefined;
   }
  }catch{} // optional WebKit audio-session API
 }
 function decoder(){
  if(!loading)loading=import('./vorbis.js').then(m=>codec=m).catch(err=>{loading=null;throw err});
  return loading;
 }
 function stopEffects(){
  voiceEpoch++;
  for(const voice of voices)try{voice.stop()}catch{}
  voices.clear();
 }
 function stopTrack(keep){
  const s=stream;stream=null;
  if(!keep)position=0;
  if(!s)return;
  clearTimeout(s.timer);s.dec?.close();
  for(const item of s.queue){
   if(keep&&item.at<=ac.currentTime){
    position=item.start+Math.min(item.length,(ac.currentTime-item.at)*item.rate);
   }
   item.node.onended=null;
   try{item.node.stop();item.node.disconnect()}catch{}
  }
 }
 function queueNext(s){
  if(s!==stream)return;
  if(!awake()||ac.state!=='running'){stopTrack(true);return}
  try{
   const ahead=s.next-ac.currentTime;
   if(ahead<.85&&s.queue.size<5){
    // The same bounded libvorbis instance decodes roughly one second at
    // a time. No full-song decode, resampling pass or per-frame polling.
    if(!s.dec)s.dec=codec.open(files.get(s.key),position);
    const p=s.dec.read();
    if(p.end){s.dec.close();s.dec=null;position=0}
    const b=ac.createBuffer(p.channels.length,p.channels[0].length,p.hz);
    p.channels.forEach((a,i)=>b.getChannelData(i).set(a));
    const node=ac.createBufferSource();
    node.buffer=b;node.playbackRate.value=rate;node.connect(music);
    const at=Math.max(s.next,ac.currentTime+.008);
    const item={node,at,start:p.position,length:b.duration,rate};
    s.queue.add(item);
    node.onended=()=>{s.queue.delete(item);node.disconnect()};
    node.start(at);s.next=at+b.duration/rate;
   }
   s.timer=setTimeout(()=>queueNext(s),clamp((s.next-ac.currentTime-.8)*1000,750)+30);
  }catch{stopTrack(false);fault('音乐解码失败，点按重试')}
 }
 function playTrack(){
  if(!ac||!music||!requested||!level||!awake()||ac.state!=='running'||blocked)return;
  if(stream||issue||!files.has(requested))return;
  const s=stream={key:requested,next:0,queue:new Set()};
  decoder().then(()=>queueNext(s)).catch(()=>{
   if(stream===s){stopTrack(false);fault('本地解码器未就绪，点按重试')}
  });
 }
 // WebKit can report "running" while the audio clock is stopped. Check
 // the clock off the render loop, including after long background pauses.
 function tickClock(){
  lastClock=ac.currentTime;lastCheck=performance.now();
 }
 function stalled(){
  return performance.now()-lastCheck>=850&&ac.currentTime-lastClock<.025;
 }
 function checkAudio(){
  if(!ac||!awake())return;
  const ctx=ac;
  if(performance.now()-lastCheck<850)return;
  const stopped=ctx.state!=='running'||stalled();
  tickClock();
  if(!stopped){
   attempted=false;
   if(blocked){blocked=false;show()}
   // Also revive a decoder whose timer ran before statechange arrived.
   if(stream&&stream.next>0&&stream.next<ctx.currentTime-.75)stopTrack(true);
   if(!stream)playTrack();
   return;
  }
  if(!blocked){blocked=true;show()}
  if(attempted||ctx.state==='closed'||ctx.state==='interrupted')return;
  attempted=true;
  // Try one reset per interruption. No repeated context creation, and no
  // resumption in the background. The next real gesture can rebuild it.
  if(ctx.state!=='running'){resume();return}
  const ticket=++revision;
  stopTrack(true);stopEffects();
  try{Promise.resolve(ctx.suspend()).then(()=>{
   if(ticket===revision&&ac===ctx&&awake())resume();
  },()=>{})}catch{}
 }
 function resume(){
  if(!ac||!awake())return;
  const ctx=ac,ticket=++revision;
  session(true);tickClock();
  if(!watch)watch=setInterval(checkAudio,1000);
  if(ctx.state!=='running'){
   const settle=()=>{
    if(ticket!==revision||ac!==ctx||!awake())return;
    blocked=ctx.state!=='running';show();
    if(!blocked)playTrack();
   };
   try{Promise.resolve(ctx.resume()).then(settle,settle)}catch{settle()}
  }else playTrack();
  show();
 }
 function dispose(){
  revision++;clearInterval(watch);watch=null;clearTimeout(release);
  stopTrack(true);stopEffects();cache.clear();
  const old=ac;ac=music=effects=null;
  if(old){
   old.onstatechange=null;
   try{return Promise.resolve(old.close()).catch(()=>{})}catch{}
  }
 }
 function unlock(force,probe){
  // Called synchronously by a real start/test/retry gesture, before any
  // awaits, fullscreen requests or IndexedDB work.
  if(!awake())return;
  clearTimeout(release);
  if(force||ac?.state==='closed'||blocked||(ac&&stalled()))dispose();
  issue='';blocked=false;fxIssue=false;attempted=false;
  const Ctx=[window.AudioContext,window.webkitAudioContext].find(C=>C&&C.name!=='SilentContext');
  if(!Ctx){fault('当前浏览器没有 Web Audio');return}
  session(true);
  try{
   if(!ac){
    try{ac=new Ctx({latencyHint:'interactive'})}catch{ac=new Ctx()}
    effects=ac.createGain();music=ac.createGain();
    effects.gain.value=fx;music.gain.value=level;
    effects.connect(ac.destination);music.connect(ac.destination);
    const ctx=ac;
    ac.onstatechange=()=>{
     if(ctx!==ac||!awake())return;
     if(ctx.state==='running'){blocked=false;playTrack()}
     else{stopTrack(true);stopEffects();if(ctx.state==='closed')blocked=true}
     show();
    };
   }
   resume();
   // A short user-requested diagnostic click is independent of game volume.
   // Normal game launch only primes the graph with silence.
   const sampleRate=ac.sampleRate,node=ac.createBufferSource();
   const buf=ac.createBuffer(1,probe?Math.ceil(sampleRate*.22):128,sampleRate);
   if(probe){
    const samples=buf.getChannelData(0);
    for(let i=0;i<samples.length;i++){
     const t=i/sampleRate;
     samples[i]=.075*(gaming?Math.min(fx,1):1)*Math.min(1,200*t)*Math.exp(-16*t)*Math.sin(2*Math.PI*660*t);
    }
   }
   node.buffer=buf;node.connect(probe?ac.destination:effects);
   node.onended=()=>node.disconnect();node.start();
   if(gaming){
    decoder().catch(()=>{if(!codec)fault('本地解码器未就绪，点按重试')});
    playTrack();
   }else release=setTimeout(()=>{if(!gaming){dispose();session(false)}},4500);
  }catch{dispose();session(false);fault('声音启动失败，请再点一次')}
 }
 function remember(name,bytes){
  const m=/^resources\/sounds\/([\w-]+)\.ogg$/i.exec(name);
  if(m&&bytes.byteLength<=16*1024*1024)files.set(m[1],bytes);
 }
 async function decodeEffect(ctx,data){
  if(!softFX&&ctx.decodeAudioData){
   let timeout;
   try{
    // copy: decodeAudioData takes ownership of its buffer, but the mounted
    // game and our fallback must retain the unmodified compressed bytes.
    const native=new Promise((resolve,reject)=>{
     const promise=ctx.decodeAudioData(data.slice().buffer,resolve,reject);
     promise?.then(resolve,reject);
    });
    const result=await Promise.race([native,new Promise((_,reject)=>{timeout=setTimeout(reject,250)})]);
    if(result?.length)return result;
   }catch{}finally{clearTimeout(timeout)}
   softFX=true;
  }
  return (await decoder()).effect(ctx,data);
 }
 function playEffect(key,vol,speed){
  const data=files.get(key);
  if(!ac||!effects||!data||data.byteLength>2*1024*1024||!awake()||!(vol>0)||!fx||blocked)return;
  const ctx=ac,epoch=voiceEpoch;
  if(!cache.has(key)){
   if(cache.size>=24)cache.delete(cache.keys().next().value);
   cache.set(key,decodeEffect(ctx,data));
  }
  const at=performance.now(),pending=cache.get(key);
  pending.then(buffer=>{
   if(epoch!==voiceEpoch||!awake()||performance.now()-at>460||ctx.state!=='running'||!fx)return;
   if(voices.size>=18){const oldest=voices.values().next().value;oldest.stop();voices.delete(oldest)}
   const v=ctx.createBufferSource(),gain=ctx.createGain();
   v.buffer=buffer;v.playbackRate.value=speed;gain.gain.value=vol;
   v.connect(gain);gain.connect(effects);voices.add(v);
   v.onended=()=>{voices.delete(v);v.disconnect();gain.disconnect()};
   v.start();
  }).catch(()=>{
   if(cache.get(key)===pending)cache.delete(key);
   if(ctx===ac&&epoch===voiceEpoch){fxIssue=true;show()}
  });
 }
 function message(s){
  if(exiting)return;
  const [,type,key,v,r]=s.split('|'),vol=clamp(v,2),speed=Math.max(.25,clamp(r,4));
  if(type==='fx'){
   fx=vol;if(effects)effects.gain.setTargetAtTime(fx,ac.currentTime,.01);
   if(!vol)stopEffects();show();return;
  }
  if(type==='play'){playEffect(key,vol,speed);return}
  if(type==='stop'){requested='';stopTrack(false);stopEffects();return}
  if(type!=='track')return;
  if(key!==requested||!vol)stopTrack(!!key);
  const changed=!!level!==!!vol;
  requested=key;level=vol;rate=speed;
  if(changed)show();
  if(music)music.gain.setTargetAtTime(level,ac.currentTime,.025);
  playTrack();
 }
 if(test)test.onclick=()=>unlock(++probeCount>1,true);
 retry.onclick=()=>{
  clearTimeout(feedbackTimer);
  feedback=fx?'试音':'静音';
  unlock(true,fx>0);
  feedbackTimer=setTimeout(()=>{feedback='';show()},950);
 };
 function gesture(e){
  if(!gaming||!awake()||e.target===retry||e.target===$('back'))return;
  if(ac&&ac.state==='running'&&!blocked&&!stalled())return;
  const now=performance.now();
  if(now-lastGesture<300)return;
  lastGesture=now;
  if(!ac||ac.state==='closed'||blocked||stalled())unlock(true,false);
  else resume();
 }
 for(const e of ['touchend','pointerup','keydown'])document.addEventListener(e,gesture,{capture:true,passive:true});
 function pause(){
  if(sleeping||exiting)return;
  sleeping=true;revision++;clearInterval(watch);watch=null;
  if(!ac)return;
  stopTrack(true);stopEffects();
  const ctx=ac;
  try{Promise.resolve(ctx.suspend()).then(()=>{
   // The background suspend can finish after the foreground resume.
   if(ac===ctx&&gaming&&awake()&&ctx.state==='suspended')resume();
  },()=>{})}catch{}
  session(false);show();
 }
 function back(){
  if(exiting||document.hidden)return;
  const wasSleeping=sleeping;sleeping=false;
  if(!gaming)return;
  if(!ac||ac.state==='closed'){blocked=true;show();return}
  if(wasSleeping){attempted=false;resume()}
  else checkAudio();
 }
 function close(){
  if(exiting)return;
  exiting=true;gaming=false;
  clearTimeout(feedbackTimer);
  const finished=dispose();
  session(false);show();
  return finished;
 }
 document.addEventListener('visibilitychange',()=>document.hidden?pause():back());
 window.addEventListener('pagehide',e=>e.persisted?pause():close());
 window.addEventListener('pageshow',back);
 window.addEventListener('focus',back);
 return {open(){gaming=true;unlock(!!ac&&ac.state!=='running',false)},remember,message,close};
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
let quality=4,keepCRT=false,showFPS=true;
try{
 const saved=Number(localStorage.getItem('LocalArcade.renderLevel'));
 if([1,2,3,4].includes(saved))quality=saved;
 keepCRT=quality!==4&&localStorage.getItem('LocalArcade.crt')==='1';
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
 const ratio=Math.min(Math.max(1,devicePixelRatio||1),level===4?1.75:level,4096/w,Math.sqrt(4000000/(w*h)));
 return [Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio))];
}
function qualityView(){
 const pixels=tablePixels().join(' × ');
 let prior='';
 for(const b of qualityButtons){
   const v=tablePixels(Number(b.dataset.quality)).join(' × ');
   const fast=Number(b.dataset.quality)===4;
   b.hidden=!fast&&prior===v;
   b.setAttribute('aria-pressed',String(!b.hidden&&fast===(quality===4)&&v===pixels));
   b.title=v;
   if(!fast)prior=v;
 }
 $('definition').textContent=pixels+' · ';
 $('crt').disabled=quality===4;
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
 if(quality===4)keepCRT=false;
 try{
   localStorage.setItem('LocalArcade.renderLevel',String(quality));
   if(quality!==4)keepCRT=localStorage.getItem('LocalArcade.crt')==='1';
 }catch{}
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
 if(PocketMods.signal(s))return;
 if(typeof s==='string'&&s.startsWith('@pkey|')){PocketKeyboard.receive(s);return}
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
 PocketMods.ready(x);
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
let closingPlayer=false;
async function returnToLibrary(runtime){
 if(closingPlayer)return;
 closingPlayer=true;
 try{
  runtime?.pauseMainLoop?.();
  await PocketMods.flush();
  // A suspended context still belongs to this page. Release both mixers
  // before navigating so they cannot interrupt the next launch on iOS.
  await Promise.race([
   Promise.allSettled([tableAudio.close(),runtime?.closeGameAudio?.()]),
   new Promise(resolve=>setTimeout(resolve,450))
  ]);
 }finally{location.reload()}
}
$('return').onclick=$('back').onclick=()=>returnToLibrary();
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
 // SDL may request canvas-only fullscreen on the first in-game tap.
 // Keep the whole shell visible so touch controls and safe insets survive.
 if(!navigator.standalone&&!document.fullscreenElement&&document.fullscreenEnabled){
   (async()=>{try{await document.documentElement.requestFullscreen();await screen.orientation?.lock?.('landscape')}catch{}})();
 }
 try{
 await pauseForPaint();
 fitTable();
 const profile=library.profile?await ModProfile.parse(library.profile):null;
 if(profile)PocketMods.seen(await Addons.list().catch(()=>[]));
 const overlay=ModProfile.patcher(profile,{keepCRT,highFrame:quality===4});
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
 const patched=overlay.apply(name,bytes);
 fs.FS_createDataFile('/'+path,name.slice(i+1),library.isPack?PocketKeyboard.apply(name,patched):patched,true,false,true)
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
 if(library.isPack)PocketKeyboard.mount(fs);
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
 if(await sync()){clearInterval(schedule);await returnToLibrary(module);return}
 $('back').textContent='重试';$('back').title='保存失败，轻点重试';leaving=false
};
 }catch(e){failed(e)}
};
if(location.protocol!=='file:'&&'serviceWorker' in navigator){
 const info=$('install');
 info.textContent='正在准备离线组件…';
 async function cached(){
    if(!navigator.serviceWorker.controller||!(await caches.keys()).includes('local-player-7.7.1'))return false;
    const cache=await caches.open('local-player-7.7.1');
    const all=['./','./index.html','./player.js','./keyboard.js','./compat.js','./fflate.js','./love.js','./love.wasm','./manifest.webmanifest','./icon.png','./addons.js','./modprofile.js','./library-ui.js','./vorbis.js','./vorbis.LICENSE.txt'];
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
