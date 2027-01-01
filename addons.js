// Local, opt-in Steamodded imports. No network, eval or Lua execution here.
// Structural checks protect the virtual filesystem. Plugins must still be trusted.
(() => {
  'use strict';
  const MiB = 1024 * 1024, MAX_ZIP = 16 * MiB, MAX_OPEN = 32 * MiB;
  const key = s => s.normalize('NFC').toLowerCase();
  const protectedIds = ['Steamodded', 'SMODS', 'Lovely', 'Balatro', 'nativefs', 'json', 'constructor', 'prototype'];
  const utf8 = new TextDecoder('utf-8', {fatal:true});
  const encode = s => new TextEncoder().encode(s);
  function check(pass, why) { if (!pass) throw new Error(why); }
  function pathCheck(name) {
    check(typeof name === 'string' && name.length && name.length <= 280 &&
      !/[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name), '文件路径无效');
    const parts = name.split('/');
    check(parts.length <= 12 && parts.every(p => p && !/^\s|[. ]$/.test(p) &&
      !/^(?:lovely|__proto__|constructor|prototype)$/i.test(p) && encode(p).length <= 180),
      '拒绝不安全的路径或 Lovely 补丁');
  }
  const crcTable = Uint32Array.from({length:256}, (_, i) => {
    for (let k = 0; k < 8; k++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1;
    return i;
  });
  function crc32(bytes) {
    let v = -1;
    for (let i = 0; i < bytes.length; i++) v = crcTable[(v ^ bytes[i]) & 255] ^ (v >>> 8);
    return (v ^ -1) >>> 0;
  }
  // Validate every central entry and local header before allocating output.
  // Ordinary stored/deflate ZIPs, including descriptors. No native filesystem extraction.
  function unpack(raw) {
    const invalid = 'ZIP 损坏或格式不支持';
    check(raw instanceof Uint8Array && raw.length >= 22 && raw.length <= MAX_ZIP, 'ZIP 应小于等于 16 MiB');
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const u16 = i => view.getUint16(i, true), u32 = i => view.getUint32(i, true);
    let end = raw.length - 22;
    while (end >= 0 && end >= raw.length - 65557 &&
      (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== raw.length)) end--;
    check(end >= 0 && end >= raw.length - 65557 && !u32(end + 4) && u32(0) === 0x04034b50, invalid);
    const count = u16(end + 10);
    let pos = u32(end + 16), total = 0;
    const central = pos;
    check(count > 0 && count <= 512 && u16(end + 8) === count, '每个 ZIP 限 1 至 512 项');
    check(central + u32(end + 12) === end, invalid);
    const records = [], names = new Set(), ranges = [];
    for (let i = 0; i < count; i++) {
      check(pos + 46 <= end && u32(pos) === 0x02014b50, invalid);
      const flags = u16(pos+8), method = u16(pos+10), crc = u32(pos+16);
      const packed = u32(pos+20), length = u32(pos+24), n = u16(pos+28), local = u32(pos+42);
      const mode = u16(pos+40) & 0xf000, next = pos + 46 + n + u16(pos+30) + u16(pos+32);
      check(next <= end && n && n <= 1024 && u16(pos+34) === 0, invalid);
      check(!(flags & ~0x80e) && (method === 0 || method === 8), '请使用未加密的普通 ZIP');
      check(length <= 8 * MiB && (total += length) <= MAX_OPEN, '单文件不能超过 8 MiB，解压后合计不能超过 32 MiB');
      check(local + 30 + n <= central && u32(local) === 0x04034b50 &&
        u16(local+6) === flags && u16(local+8) === method && u16(local+26) === n, invalid);
      const start = local + 30 + n + u16(local+28);
      check(start + packed <= central && (method !== 0 || packed === length), invalid);
      ranges.push([local, start+packed]);
      const filename = raw.subarray(pos+46, pos+46+n);
      check(filename.every((b,j) => b === raw[local+30+j]), invalid);
      const name = utf8.decode(filename), dir = name.endsWith('/'), p = dir ? name.slice(0,-1) : name;
      check(mode === 0 || mode === (dir ? 0x4000 : 0x8000), '不接受符号链接或特殊文件');
      if (dir) check(!length, invalid);
      pathCheck(p);
      check(!names.has(key(p)), '压缩包中存在重复路径');
      names.add(key(p));
      if (!dir && !/^__MACOSX\//.test(p) && !/(^|\/)\.DS_Store$/.test(p))
        records.push({p, method, crc, start, packed, length});
      pos = next;
    }
    ranges.sort((a,b) => a[0] - b[0]);
    check(pos === end && ranges.every(([lo],i) => !i || ranges[i-1][1] <= lo), invalid);
    const files = new Map(), dirs = new Set(), regular = new Set();
    const root = records.length && records[0].p.split('/')[0] + '/';
    const cut = root && records.every(r => r.p.startsWith(root)) ? root.length : 0;
    for (const {p,method,crc,start,packed,length} of records) {
      const name = p.slice(cut), parts = key(name).split('/');
      check(!parts.some(s => s.startsWith('.')) && !dirs.has(key(name)), '隐藏文件或目录名冲突');
      regular.add(key(name));
      for (let j=1; j<parts.length; j++) {
        const parent = parts.slice(0,j).join('/');
        check(!regular.has(parent), '文件名与目录名冲突');
        dirs.add(parent);
      }
      const text = /\.(lua|json|md|txt|csv|glsl|fs|vs|frag|vert)$/i.test(name) || /^(readme|license|licence)$/i.test(name);
      check(text || /\.(png|jpg|jpeg|webp|gif|bmp|ttf|otf|ogg|mp3|flac|wav)$/i.test(name),
        '只支持 Lua 和资源文件，不支持原生库或补丁。请检查 ' + name.slice(0,70));
      const data = raw.subarray(start,start+packed);
      const bytes = method ? window.fflate.inflateSync(data,{out:new Uint8Array(length+1)}) : data.slice();
      check(bytes.length === length && crc32(bytes) === crc, invalid);
      if (text) {
        const source = utf8.decode(bytes);
        check(!source.includes('\x00') && !source.startsWith('\x1b'), '只接受 UTF-8 源码和文本');
        if (/\.lua$/i.test(name)) {
          check(!/^--- STEAMODDED HEADER\r?\n/.test(source), '请仅保留一个 JSON 模组入口，移除旧式 Lua 入口');
          const code = source.replace(/^\s*--.*$/gm,'');
          check(!/\brequire\s*\(?\s*['"](?:ffi|luajit-curl|socket(?:\.[^'"]*)?)['"]|\b(?:package\.loadlib|io\.popen|os\.execute)\s*\(/.test(code),
            '发现浏览器不支持的原生或系统调用');
        }
      } else {
        const head = String.fromCharCode(...bytes.subarray(0,4));
        check(!/^(?:MZ|\x7fELF|\0asm|\x1bLua|\x1bLJ|PK\x03\x04|\xcf\xfa\xed\xfe|\xfe\xed\xfa\xcf)/.test(head),
          '资源中发现原生代码、字节码或嵌套压缩包');
      }
      files.set(name,bytes);
    }
    return {files,total};
  }
  function allowed(mod, reservedIds) {
    check(Array.isArray(reservedIds) && reservedIds.every(s => typeof s === 'string'), '内置模组清单无效');
    const reserved = new Set([...protectedIds,...reservedIds].map(key));
    check(!reserved.has(key(mod.id)) && !reserved.has(key('custom_'+mod.id)) &&
      !reserved.has(key(mod.prefix)), '与内置模组或加载器重名');
  }
  function inspect(raw, reservedIds) {
    const {files,total} = unpack(raw);
    const paths = [...files.keys()].filter(n => /\.json$/i.test(n) && !/^(assets|localization)\//i.test(n));
    check(paths.length === 1 && !paths[0].includes('/'), '需要一个根目录 Steamodded JSON 清单，最多包一层文件夹');
    const data = files.get(paths[0]);
    check(data.length <= 128*1024, '模组清单过大');
    let m;
    try { m = JSON.parse(utf8.decode(data)); } catch { throw Error('模组清单 JSON 格式错误'); }
    const label = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max &&
      !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(v);
    check(m && typeof m === 'object' && !Array.isArray(m), '无效的模组清单');
    check(label(m.id,64) && /^[a-z0-9_][a-z0-9_-]*$/i.test(m.id) && !/^__proto__$/i.test(m.id), '模组 ID 无效');
    check(label(m.name,128) && !m.name.includes('Steamodded') && typeof m.description === 'string' &&
      Array.isArray(m.author) && m.author.length && m.author.every(v=>label(v,128)), '请检查模组名称、作者数组和描述');
    check(label(m.prefix,64) && /^[a-z0-9_]+$/i.test(m.prefix), '模组前缀无效');
    check(m.version === undefined || label(m.version,64), '版本号无效');
    check(!m.provides || (Array.isArray(m.provides) && !m.provides.length), '不能替换其他模组');
    for (const field of ['dependencies','conflicts']) {
      if (m[field] != null) check(Array.isArray(m[field]) && m[field].every(s=>label(s,256)), '依赖或冲突声明无效');
    }
    pathCheck(m.main_file);
    check(/\.lua$/i.test(m.main_file) && files.get(m.main_file)?.length, 'main_file 必须指向包内已有 Lua 入口');
    if (m.config_file != null) { pathCheck(m.config_file); check(/\.lua$/i.test(m.config_file),'配置路径无效'); }
    if (m.icon_path != null) pathCheck(m.icon_path);
    const meta = {id:m.id, name:m.name.trim(), version:m.version || '0.0.0',
      enabled:true, size:raw.length, prefix:m.prefix, expanded:total};
    allowed(meta,reservedIds);
    // Canonicalize the manifest for identical decoded paths and field values in Lua.
    files.set(paths[0],encode(JSON.stringify(m)));
    return {meta,files};
  }

  // Store compressed bytes separately so a menu refresh never reads all archives.
  function storage(mode, work) {
    return new Promise((resolve,reject) => {
      const open = indexedDB.open('LocalArcadeAddons',1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('catalog');
        open.result.createObjectStore('archives');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(['catalog','archives'],mode);
        const catalog = tx.objectStore('catalog'), archives = tx.objectStore('archives');
        let result, failure;
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onabort = () => { db.close(); reject(failure || tx.error || Error('未能保存模组')); };
        const get = catalog.getAll();
        get.onsuccess = () => {
          try { result = work(get.result,catalog,archives); }
          catch (e) { failure=e; tx.abort(); }
        };
      };
    });
  }
  function checkBudget(items) {
    check(items.length <= 32 && items.reduce((n,m)=>n+m.size,0) <= 64*MiB,'本地模组限 32 个，ZIP 共 64 MiB');
    check(items.reduce((n,m)=>n+(m.enabled ? m.expanded : 0),0) <= MAX_OPEN,'同时启用的模组展开后合计不能超过 32 MiB');
  }
  const publicMeta = ({id,name,version,enabled,size}) => ({id,name,version,enabled,size});
  async function install(file,reservedIds=[]) {
    check(file && /\.zip$/i.test(file.name) && file.size > 0 && file.size <= MAX_ZIP, '请选择不超过 16 MiB 的 ZIP 文件');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const {meta} = inspect(bytes,reservedIds);
    return storage('readwrite',(all,catalog,archives) => {
      check(!all.some(m=>key(m.id)===key(meta.id) || key(m.name)===key(meta.name) || key(m.prefix)===key(meta.prefix)),
        '已存在同名、同 ID 或同前缀的模组，请先移除旧版');
      checkBudget([...all,meta]);
      catalog.add(meta,key(meta.id));
      archives.add(bytes.buffer,key(meta.id));
      return publicMeta(meta);
    });
  }
  async function list() { return storage('readonly', all => all.map(publicMeta)); }
  async function toggle(id,enabled) {
    check(typeof enabled === 'boolean','开关值无效');
    return storage('readwrite',(all,catalog) => {
      const m = all.find(row=>key(row.id)===key(id));
      check(m,'未找到模组');
      m.enabled=enabled;
      checkBudget(all);
      catalog.put(m,key(id));
      return publicMeta(m);
    });
  }
  async function remove(id) {
    return storage('readwrite',(all,catalog,archives) => {
      check(all.some(row=>key(row.id)===key(id)),'未找到模组');
      catalog.delete(key(id));
      archives.delete(key(id));
      return true;
    });
  }
  // Emscripten preRun does not await promises. Await prepare() first, then
  // call its synchronous return value after mounting the base library.
  async function prepare(reservedIds=[]) {
    const requests = await storage('readonly',(all,_,archives) => {
      checkBudget(all);
      return all.filter(m=>m.enabled).map(m=>[m,archives.get(key(m.id))]);
    });
    const packs = requests.map(([saved,r])=>{
      check(r.result instanceof ArrayBuffer,'未找到模组文件');
      const {meta,files} = inspect(new Uint8Array(r.result),reservedIds);
      check(meta.id === saved.id && meta.prefix === saved.prefix && meta.expanded === saved.expanded,
        '本地模组清单不一致，请重新导入');
      return {id:meta.id,files};
    });
    return function mountNow(fs) {
      const mounted=[];
      for (const {id,files} of packs) {
        const dir='/Mods/custom_'+id;
        fs.FS_createPath('/','Mods/custom_'+id,true,true);
        for (const [name,bytes] of files) {
          const slash = name.lastIndexOf('/');
          let parent=dir;
          if (slash>=0) {
            const sub=name.slice(0,slash);
            fs.FS_createPath(dir,sub,true,true);
            parent+='/'+sub;
          }
          fs.FS_createDataFile(parent,name.slice(slash+1),bytes,true,false,true);
        }
        mounted.push(id);
      }
      return mounted;
    };
  }
  async function mount(fs,reservedIds=[]) { return (await prepare(reservedIds))(fs); }
  window.Addons = Object.freeze({install,list,toggle,remove,mount,prepare});
})();

