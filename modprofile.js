// Local-only, versioned add-on overlays. No game data is bundled in this site.
(() => {
 'use strict';
 const trusted=['1a19c69f25e4ef600b0d6ed26ccdfdcdd99ba7cd904c1a449cd45e50d764c6ef'];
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
 // The web build's Lua 5.1 randomseed truncates numeric inputs to int32.
 // Spread a fractional game seed across positive int32 values. Do not
 // touch the PRNG stream or change calls made with integer seeds.
 const webSeeds=`
do
    local nativeSeed=math.randomseed
    math.randomseed=function(x)
        if type(x)=="number" and x~=math.floor(x) then
            x=1+math.floor((x-math.floor(x))*2147483646)
        end
        return nativeSeed(x)
    end
end
`;
 // The verified profile also has rejection samplers. Even a valid seed can
 // repeat forever with a fixed-seed add-on. Bound only the retry paths.
 const poolGuard=`
function __pocketEligible(pool, excluded, weighted)
    local sum,prev,items=0,0,{}
    for _,entry in ipairs(pool) do
        local key,weight=entry,1
        if weighted then
            key=entry.key
            weight=entry.mod_weight-prev
            prev=entry.mod_weight
        end
        if key and key~="UNAVAILABLE" and weight>0 and not (excluded and excluded[key]) then
            sum=sum+weight
            items[#items+1]={key,sum}
        end
    end
    if #items==0 then return nil end
    local target=math.random()*sum
    for _,item in ipairs(items) do
        if target<item[2] then return item[1] end
    end
    return items[#items][1]
end
`;
 const retries=new Map([
    ['functions/common_events.lua',3],
    ['Mods/smods-26.1223.0/src/utils.lua',1],
    ['Mods/smods-26.1223.0/src/game_object.lua',1],
    ['Mods/smods-26.1223.0/src/utils/weights.lua',1]
 ]);
 function boundRetries(name,bytes){
    if(!retries.has(name))return bytes;
    let count=0;
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    let next=text.replace(/^([ \t]*)while +(center|_tag|args\.key|output_key) *== *'UNAVAILABLE'( or vouchers\.spawn\[center\])? +do[ \t]*\r?$/gm,
      (line,indent,key,skip)=>{
        count++;
        const weighted=key==='output_key';
        const pool=weighted?'final_pool, nil, true':key==='args.key'?'tag_pool':skip?'_pool, vouchers.spawn':'_pool';
        const counter=weighted?'__pocketRolls':'it';
        const before=weighted?indent+'local __pocketRolls=0\n':'';
        const tick=weighted?'\n'+indent+'    __pocketRolls=__pocketRolls+1':'';
        const empty=skip?'return vouchers':weighted?'return nil':'error("No eligible entries in local pool")';
        return before+line+'\n'+[
          '    if '+counter+'>=16 then',
          '        '+key+'=__pocketEligible('+pool+')',
          '        if not '+key+' then '+empty+' end',
          '        break',
          '    end'
        ].map(s=>indent+s).join('\n')+tick;
      });
    if(count!==retries.get(name))throw Error('本地模块与抽取规则不匹配 '+name);
    if(name.endsWith('/src/utils.lua')){
       // A weighted add-on can remove the last remaining voucher.
       const save=/^([ \t]*)vouchers\[#vouchers\+1\] = center\b/m;
       if(!save.test(next))throw Error('本地优惠券模块不匹配');
       next=next.replace(save,'$1if not center then return vouchers end\n$&');
    }
    return fflate.strToU8(next);
 }
 // IDB sync can only see checkpoints that have reached the virtual disk.
 // Dispatch an existing, completed shop checkpoint on the next update,
 // without taking snapshots during transitions or inventing save data.
 const shopCheckpoint=`
do
    local previousUpdate=love.update
    love.update=function(...)
        if G and G.STATES and G.STATE==G.STATES.SHOP and G.STATE_COMPLETE
            and G.FILE_HANDLER and G.FILE_HANDLER.run and G.FILE_HANDLER.update_queued
            and G.ARGS and G.ARGS.save_run and G.ARGS.save_run.STATE==G.STATES.SHOP then
            G.FILE_HANDLER.force=true
        end
        return previousUpdate(...)
    end
end
`;
 // Skip only the final CRT pass for this session. Keep the user's settings,
 // other shaders and the original local profile intact.
 const clearScreen=`
do
    local graphics = love.graphics
    local original = graphics.setShader
    graphics.setShader = function(...)
        local shader = ...
        if shader and G and G.SHADERS and shader == G.SHADERS.CRT then
            return original()
        end
        return original(...)
    end
end`;
 function patcher(profile,{keepCRT=true}={}){
    if(!profile)return {include:name=>name.startsWith('Mods/'),apply:(name,bytes)=>bytes,check(){}};
    const seen=new Set(), allowed=new Set(profile.include);
    const include=name=>name.startsWith('Mods/')&&allowed.has(name.split('/')[1]);
    function apply(name,bytes){return boundRetries(name,overlay(name,bytes))}
    function overlay(name,bytes){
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
       if(name==='main.lua'){
         output.unshift(webSeeds,poolGuard,profile.boot);
         output.push(profile.after,shopCheckpoint);
         if(!keepCRT)output.push(clearScreen);
       }
       return fflate.strToU8(output.join('\n'));
    }
    function check(){if(seen.size!==Object.keys(profile.patches).length)throw Error('适配文件与本地模块不完整')}
    return {include,apply,check}
 }
 window.ModProfile={parse,patcher,sha}
})();
