// Local-only, versioned add-on overlays. No game data is bundled in this site.
(() => {
 'use strict';
 const trusted=['c3c6354686248bd54711b5a6511c9116ce76991aab0339b076dc1e795556846c'];
 async function sha(data){
    if(!globalThis.crypto?.subtle)throw Error('请在 HTTPS 网址中导入适配文件');
    const h=await crypto.subtle.digest('SHA-256',data);
    return Array.from(new Uint8Array(h),x=>x.toString(16).padStart(2,'0')).join('');
 }
 async function parse(buffer){
    if(!buffer || buffer.byteLength>4194304 || !trusted.includes(await sha(buffer)))throw Error('适配文件版本不匹配或已损坏');
    const obj=JSON.parse(new TextDecoder().decode(buffer));
    if(obj.type!=='LocalLoveProfile1')throw Error('无法读取适配文件');
    return obj;
 }
 function patcher(profile){
    if(!profile)return {include:name=>name.startsWith('Mods/'),apply:(name,bytes)=>bytes,check(){}};
    const seen=new Set(), allowed=new Set(profile.include);
    const include=name=>name.startsWith('Mods/')&&allowed.has(name.split('/')[1]);
    function apply(name,bytes){
       if(!Object.hasOwn(profile.patches,name))return bytes;
       if(seen.has(name))throw Error('重复模块 '+name);
       seen.add(name);
       const lines=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes).replace(/\r\n/g,'\n').split('\n');
       let cursor=0, output=[];
       for(const [start,end,insert] of profile.patches[name]){
          if(start<cursor||end<start||end>lines.length)throw Error('本地包的模块不匹配 '+name);
          while(cursor<start)output.push(lines[cursor++]);
          for(const line of insert)output.push(line);
          cursor=end;
       }
       while(cursor<lines.length)output.push(lines[cursor++]);
       if(name==='main.lua'){output.unshift(profile.boot);output.push(profile.after)}
       return fflate.strToU8(output.join('\n'));
    }
    function check(){if(seen.size!==Object.keys(profile.patches).length)throw Error('适配文件与本地模块不完整')}
    return {include,apply,check}
 }
 window.ModProfile={parse,patcher,sha}
})();
