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
      const items = canRun ? await Addons.list() : [];
      if (id !== revision) return;
      const top = list.scrollTop;
      list.querySelectorAll('.row').forEach(node => node.remove());
      el('empty').hidden = !!items.length;
      list.append(...items.map(row));
      list.scrollTop = top;
      status(active ? (result || '') : canRun ? '下次启动将跳过全部自定义模组。' : '');
    } catch (err) {
      if (id === revision) status(String(err?.message || '无法读取本地模组，请检查浏览器存储权限。'));
    } finally {
      if (id === revision) { busy = false; update(); }
    }
  }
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
      return change();
    },
    enabled, reservedIds
  });
  update();
})();
