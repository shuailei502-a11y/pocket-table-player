(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const list = el('mods'), master = el('master'), info = el('status'), file = el('addon-file');
  const reservedIds = Object.freeze(['StrongJokers','NeonCircus','MidwayPerf','Steamodded','Lovely','SpawnerButton','StartKit','Balatro','ncirc','mjpk']);
  const pref = 'LocalArcade.customEnabled';
  let canRun = false, active = true, busy = false, confirmId = null, revision = 0;
  try { active = localStorage.getItem(pref) !== '0'; } catch { /* Session only */ }
  const enabled = () => canRun && active;
  function status(text) {
    info.textContent = text;
    info.hidden = !text;
  }
  function update() {
    el('play').disabled = busy;
    el('add').disabled = !canRun || busy;
    master.disabled = !canRun || busy;
    packs.disabled=userMods.disabled=reset.disabled=busy;
    master.textContent = enabled() ? '已开启' : '已关闭';
    master.setAttribute('aria-checked', String(enabled()));
    el('empty-text').textContent = canRun ? '暂无自定义模组' : '请先导入网页适配包';
    list.querySelectorAll('button').forEach(b => b.disabled = busy || !canRun);
    list.setAttribute('aria-busy', String(busy));
  }
  function button(text, css, click) {
    const b = document.createElement('button');
    b.textContent = text;
    b.className = css;
    b.onclick = click;
    return b;
  }
  function row(mod) {
    const item = document.createElement('div');
    item.className = 'row';
    const caption = document.createElement('div');
    const question = confirmId === mod.id;
    caption.textContent = question ? '确认移除 ' + mod.name + '？' : mod.name;
    item.append(caption);
    if (question) {
      item.append(button('取消','cancel',() => replace(null)),
                  button('确认移除','danger',() => change(() => Addons.remove(mod.id), '已移除 ' + mod.name)));
    } else {
      const small = document.createElement('small');
      small.textContent = [mod.version, Math.max(1, Math.ceil(mod.size / 1024)) + ' KiB'].filter(Boolean).join(' · ');
      caption.append(small);
      const sw = button('', 'switch', () => change(() => Addons.toggle(mod.id, !mod.enabled)));
      sw.setAttribute('role','switch');
      sw.setAttribute('aria-label','启用 ' + mod.name);
      sw.setAttribute('aria-checked',String(mod.enabled));
      const del = button('移除','danger',() => replace(mod.id));
      del.setAttribute('aria-label','移除 ' + mod.name);
      item.append(sw, del);
    }
    function replace(id) {
      if (busy) return;
      if (id !== null && confirmId !== null && confirmId !== id) list.querySelector('.cancel')?.click();
      confirmId = id;
      const replacement = row(mod);
      item.replaceWith(replacement);
      replacement.querySelector('button').focus({preventScroll:true});
    }
    return item;
  }
  async function change(action, result) {
    if (busy && action) return;
    const id = ++revision;
    busy = true;
    confirmId = null;
    update();
    status(action ? '正在更新…' : '');
    try {
      if (action) await action();
      const imported = canRun ? await Addons.list() : [];
      PocketMods.seen(imported);
      const items = built ? PocketMods.rows() : imported;
      if (id !== revision) return;
      const top = list.scrollTop;
      list.querySelectorAll('.row').forEach(node => node.remove());
      el('empty').hidden = !!items.length;
      list.append(...items.map(built?bundled:row));
      if(built)presetLabel();
      list.scrollTop = top;
      status((built||active) ? (result || '') : canRun ? '下次启动将跳过全部自定义模组。' : '');
    } catch (err) {
      if (id === revision) status(String(err?.message || '无法读取本地模组，请检查浏览器存储权限。'));
    } finally {
      if (id === revision) { busy = false; update(); }
    }
  }
const packs=el('built'),userMods=el('user-mods'),reset=el('restore-preset'),fine=el('add').closest('section').querySelector('.fine');
  const oldFine=fine.textContent;
  let built=false;
  const panel=packs.closest('section'), expand=button('展开','expand',()=>{
    setLarge(!panel.classList.contains('full-mods'));
  });
  function setLarge(wide){
    panel.classList.toggle('full-mods',wide);
    document.querySelector('#home .left').inert=wide;
    expand.textContent=wide?'收起':'展开';
    expand.setAttribute('aria-expanded',String(wide));
  }
  expand.id='widen-mods';
  expand.setAttribute('aria-controls','mods');
  packs.parentElement.append(expand);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&built)setLarge(false)});
  function paintSwitch(b,on){
     b.setAttribute('aria-checked',String(on));
     b.textContent=on?'开':'关';
  }
  function presetLabel(){
    const n=PocketMods.rows();
    packs.textContent='本地包 '+n.length;
    const cnt=n.filter(m=>m.enabled&&!m.lock).length;
    const avail=n.filter(m=>!m.lock).length;
    fine.textContent=built?'已开 '+cnt+' / '+avail+' 项 · 切换内容模组后，切回原组合可续局。':oldFine;
  }
  function bundled(m){
    const r=document.createElement('div'), c=document.createElement('div'), sub=document.createElement('small');
    c.textContent=m.name;
    r.className='row bundled';r.append(c);
    if(m.lock){
      sub.textContent=m.lock;
      c.append(sub);
      const label=document.createElement('strong');
      label.textContent=m.enabled?'内置':m.lock==='已在自定义列表'?'自定义':'未开放';
      r.append(label);
      return r;
    }
    if(m.id==='jfmmm-MobileLikeDragging'){
       sub.textContent='关闭后使用普通点按';c.append(sub);
    }
    let value=m.enabled;
    const sw=button('', 'switch', ()=>{
      if(busy||!canRun)return;
      try{
        PocketMods.storeChoice(m.id,!value);
        value=!value;
        paintSwitch(sw,value);
        reset.textContent='恢复默认开关';
        presetLabel();status('');
      }catch(e){status(e.message)}
    });
    sw.dataset.bundle=m.id;
    sw.setAttribute('aria-label',m.name);
    sw.setAttribute('role','switch');
    paintSwitch(sw,value);r.append(sw);
    return r;
  }
  function tabs(){
    const available=canRun&&PocketMods.rows().length>0;
    built=!!(available&&built);
    packs.hidden=userMods.hidden=!available;
    el('mod-title').hidden=available;
    master.hidden=el('add').hidden=built;
    reset.hidden=!built;
    expand.hidden=!built;
    if(!built)setLarge(false);
    reset.textContent='恢复默认开关';
    packs.setAttribute('aria-pressed',String(built));
    userMods.setAttribute('aria-pressed',String(!built));
    presetLabel();
  }
  async function show(value){
    if(busy)return;
    built=value;
    tabs();
    await change();
    list.scrollTop=0;
  }
  packs.onclick=()=>show(true);
  userMods.onclick=()=>show(false);
  reset.onclick=()=>{
    if(busy||!built)return;
    if(reset.textContent!=='确认恢复默认'){
      reset.textContent='确认恢复默认';
      status('只恢复本地包开关，保留存档和自定义 MOD。');
      return;
    }
    try{PocketMods.reset();show(true)}catch(e){status(e.message)}
  };

  master.onclick = () => {
    active = !active;
    update();
    status(active ? '下次启动将加载已选模组。' : '下次启动将跳过全部自定义模组。');
    try { localStorage.setItem(pref, active ? '1' : '0'); }
    catch { status('浏览器无法保存，开关仅本次有效。'); }
  };
  el('add').onclick = () => file.click();
  file.onchange = () => {
    const zip = file.files[0];
    file.value = '';
    if (zip && canRun) change(() => Addons.install(zip,reservedIds), '已导入，开关设置在下次启动时生效。');
  };
  window.LibraryUI = Object.freeze({
    ready(x) {
      canRun = Boolean(x && x.profile);
      built=canRun; tabs();
      return change();
    },
    enabled, reservedIds
  });
  update();
})();
