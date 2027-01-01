const $=id=>document.getElementById(id);
let db,library,started=false,persisted=false;
let failedOnce=false,painted=false,watchdog;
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
}
const log=s=>{console.log(String(s).slice(0,480));$('log').textContent=($('log').textContent+'\n'+s).slice(-1100)};
function ready(x,persist){
 library=x;persisted=persist;$('play').hidden=false;$('pick').textContent='更换文件';$('pick').className='alt';
 $('msg').textContent=x.name+' · '+((x.blob.size||x.blob.byteLength)/1048576).toFixed(1)+' MiB'+(x.profile?' · 已适配':'');
 $('hint').textContent=(persist?'已保存至此浏览器。':'未保存，关闭后需重选。')+(x.profile?'横放手机后启动。':x.mods.length?'如需运行 MOD，请再选择 .mprofile 适配文件。':'请横放手机。');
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
$('canvas').addEventListener('webglcontextlost',()=>{if(started)failed('图形资源已中断。请返回游戏库，关闭其他占用较多内存的页面后重试。')});
$('play').onclick=async()=>{
 if(started)return;started=true;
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
 const profile=library.profile?await ModProfile.parse(library.profile):null;
 const overlay=ModProfile.patcher(profile);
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
 tableRotated:()=>innerHeight>=innerWidth,
 onRuntimeInitialized:()=>step(5,'正在绘制游戏画面'),
 postMainLoop:()=>{
   if(++frames===3){args.postMainLoop=null;requestAnimationFrame(finishOpening)}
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
    if(!navigator.serviceWorker.controller||!(await caches.keys()).includes('local-player-7.2'))return false;
    const cache=await caches.open('local-player-7.2');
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
