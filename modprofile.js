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
 // The single-threaded WebAssembly build cannot run the audio worker.
 // Forward the user's local playback requests, never file contents.
 const mixer=`
function __pocketMixer()
    local channel={}
    local last,level,pitch,fx
    local function send(kind,key,vol,rate)
        if type(key)=="string" and #key<96 and key:match("^[%w_%-]*$") then
            print("@ptable|"..kind.."|"..key.."|"..(vol or 0).."|"..(rate or 1))
        end
    end
    function channel:push(a)
        local cfg=a.sound_settings or G.SETTINGS.SOUND or {}
        local master=G.F_MUTE and 0 or (cfg.volume or 0)*0.0001
        local effects=master*(cfg.game_sounds_volume or 0)
        if fx~=effects then fx=effects;send("fx","",fx) end
        if a.type=="sound" then
            if effects>0 then send("play",a.sound_code,(a.vol or 1)*(a.state==13 and (a.splash_vol or 1) or 1),a.per) end
        elseif a.type=="modulate" then
            local gain=master*(cfg.music_volume or 0)*0.6
            local rate=math.floor((a.pitch_mod or 1)*70+0.5)*0.01
            if last~=a.desired_track or level~=gain or pitch~=rate then
                last,level,pitch=a.desired_track,gain,rate
                send("track",last or "",gain,rate)
            end
        elseif a.type=="stop" or a.type=="kill" then
            last=nil
            send("stop","")
        end
        return true
    end
    function channel:getCount() return 0 end
    return {channel=channel}
end
`;
 // A small render target for the moving backdrop only. The card, text,
 // interaction and edition layers always use the selected resolution.
 const mobileDraw=`
do
    local bg,owner,last
    function __pocketFastFrame()
        if G.AA_CANVAS or G.CANV_SCALE~=1 or G.recording_mode then return false end
        local keys=SMODS.ScreenShader.obj_buffer
        if #keys==0 then return true end
        return #keys==1 and SMODS.ScreenShaders[keys[1]].shader=='CRT'
    end
    function __pocketBackdrop()
        local lg=love.graphics
        local w,h=lg.getDimensions()
        local ratio=math.min(1,720/w,360/h)
        local bw,bh=math.floor(w*ratio+0.5),math.floor(h*ratio+0.5)
        if not bg or bg:getWidth()~=bw or bg:getHeight()~=bh then
            bg=lg.newCanvas(bw,bh)
            bg:setFilter("linear","linear")
            last=nil
        end
        local now=love.timer.getTime()
        if not last or now-last>=1/30 or owner~=G.SPLASH_BACK then
            last=now
            owner=G.SPLASH_BACK
            lg.push("all")
            lg.setCanvas(bg)
            lg.clear(0,0,0,1)
            lg.scale(bw/w,bh/h)
            owner:translate_container()
            owner:draw()
            lg.pop()
        end
        lg.push("all")
        lg.setShader()
        lg.setColor(1,1,1,1)
        lg.draw(bg,0,0,0,w/bw,h/bh)
        lg.pop()
    end
end
`;
 // Cache ONLY the settled HUD between input events. The moving backdrop,
 // cards, editions, particles and controller are live on every frame.
 // A touch, gameplay or overlay transition invalidates before the draw.
 const steadyHUD=`
do
    local untilTime,lastTime,previous,entries,items=0,0,nil,{},0
    local window,stage,draws,count,cards,hovered,dollars,chips,selected
    function __pocketWake()
        untilTime=love.timer.getTime()+0.19
        previous,hovered=nil,nil
        if items>0 then entries,items={},0 end
    end
    local function paste()
        local lg=love.graphics
        lg.push("all")
        lg.setShader()
        lg.setBlendMode("alpha","premultiplied")
        lg.setColor(1,1,1,1)
        lg.draw(window)
        lg.pop()
    end
    function __pocketHUD()
        local ctl=G.CONTROLLER
        local now=love.timer.getTime()
        if G.STATE~=G.STATES.SELECTING_HAND or not G.STATE_COMPLETE or G.OVERLAY_MENU or G.OVERLAY_TUTORIAL
            or not G.hand or G.screenwipe or G.SETTINGS.paused or not G.HUD or G.achievement_notification
            or ctl.locked or ctl.is_cursor_down or ctl.L_cursor_queue or ctl.dragging.target or ctl.focused.target
            or G.deck_preview or G.ROOM.T.r~=0
            or G.ROOM.T.x~=G.ROOM_ORIG.x or G.ROOM.T.y~=G.ROOM_ORIG.y then
            if previous then __pocketWake() end
            return 0
        end
        local boxes=G.I.UIBOX
        if hovered~=ctl.hovering.target or previous~=G.HUD or stage~=G.STATE or window~=G.CANVAS or count~=#boxes
            or selected~=#G.hand.highlighted or cards~=#G.hand.cards or dollars~=G.GAME.dollars or chips~=G.GAME.chips then
            window,stage,previous,count,hovered=G.CANVAS,G.STATE,G.HUD,#boxes,ctl.hovering.target
            selected=#G.hand.highlighted
            cards,dollars,chips=#G.hand.cards,G.GAME.dollars,G.GAME.chips
            untilTime=now+0.19
            lastTime=0
        end
        if now<untilTime then return 0 end
        local hash=G.DRAW_HASH
        if now-lastTime<0.05 then
            for i=1,items do
                if entries[i].REMOVED then __pocketWake();return 0 end
            end
            local start=#hash
            for i=1,items do hash[start+i]=entries[i] end
            paste()
            return 2
        end
        local lg=love.graphics
        draws=#hash
        lg.push("all")
        lg.setCanvas{window,depthstencil=SMODS.stencil_canvas}
        lg.clear(0,0,0,0)
        lastTime=now
        return 1
    end
    function __pocketFinishHUD()
        love.graphics.pop()
        local hash=G.DRAW_HASH
        local n=#hash-draws
        for i=1,n do entries[i]=hash[draws+i] end
        for i=n+1,items do entries[i]=nil end
        items=n
        paste()
    end
end
`;
 // A pulse belongs to one card and never enters its save or hit box.
 // Use the same clock and pivot for the face, back, shadow and editions.
 const cardPulse=`
local pocketKicks=setmetatable({}, {__mode='k'})
function __pocketKick(card, strength)
    local area=card.area
    if not area or G.SETTINGS.reduced_motion or G.SETTINGS.paused or not G.TIMERS then return end
    if area~=G.hand and area~=G.play and area~=G.jokers and area~=G.consumeables
       and area~=G.pack_cards and area~=G.shop_jokers and area~=G.shop_booster and area~=G.shop_vouchers then return end
    local t=G.TIMERS.REAL
    local k=pocketKicks[card]
    if k and k.area==area and t>=k.start and t-k.start<0.07 then
        k.strength=math.max(k.strength,strength)
        return
    end
    pocketKicks[card]={start=t, strength=strength, area=area}
end
local function pocketDrawKick(card,k)
    local t=G.TIMERS.REAL-k.start
    if t<0 or t>=0.36 or card.area~=k.area or G.SETTINGS.reduced_motion then
        pocketKicks[card]=nil
        return
    end
    if G.SETTINGS.paused or card.states.drag.is then return end
    local v,lg=card.VT,love.graphics
    local x,y=v.x+v.w/2,v.y+v.h/2
    local amount=(1-t/0.36)*k.strength
    local turn=math.cos(t*36)*amount*(card.ID%2==0 and 1 or -1)
    -- Show the jump immediately, including a score lasting only one frame.
    local lift=math.abs(math.sin(0.62+20*t))*amount*amount
    lg.translate(x+v.w*0.037*turn,y-v.h*0.145*lift)
    lg.rotate(0.103*turn)
    lg.scale(1+0.06*lift)
    lg.translate(-x,-y)
end
`;
 // Apply these narrowly scoped adjustments only to the authenticated
 // local profile. Never change the user's imported files or custom mods.
// Profile-only overlay. The game's own pool conditions and rarity roll run
// first. Forced keys, including the trainer's add button, bypass these edits.
function pocketOddsPatch(name, s) {
    const once = (pattern, replacement) => {
        if ((s.match(pattern) || []).length !== 1) throw Error('小丑牌权重接口不匹配 ' + name);
        s = s.replace(pattern, replacement);
    };
    if (name === 'functions/common_events.lua') {
        once(/function get_current_pool\(_type, _rarity, _legendary, _append\)/g,
             'function get_current_pool(_type, _rarity, _legendary, _append, pocketManual)');
        once(/if add and not G\.GAME\.banned_keys\[v\.key\] then/g,
             "if add and (pocketManual or _type~='Joker' or G.SPAWNER.odds_allows(v.key)) and not G.GAME.banned_keys[v.key] then");
        once(/^([ \t]*)center = pseudorandom_element\(_pool, pseudoseed\(_pool_key\)\)/gm,
             "$1local pocketRoll = _type=='Joker' and not forced_key and G.SPAWNER.odds_pick(_pool,_pool_key,legendary)\n$1center = pocketRoll or pseudorandom_element(_pool, pseudoseed(_pool_key))");
        once(/if _type == 'Joker' and not forced_key and not legendary and SMODS and SMODS\.ncirc_pick then/g,
             "if not pocketRoll and _type == 'Joker' and not forced_key and not legendary and SMODS and SMODS.ncirc_pick then");
    } else if (name === 'Mods/smods-26.1223.0/src/utils/weights.lua') {
        once(/^[ \t]*local modded_weight = 0/gm,
             "    if not G.SPAWNER.odds_weighted(weight_pool,args) then return nil end\n$&");
    } else if (name === 'Mods/StrongJokers/power.lua') {
        // Preserve the manual picker's original pool. The separate legendary
        // reward uses a random key, so it gets the relative weights.
        once(/(get_current_pool\('Joker',r==1 and 'Common' or 'Uncommon',nil,'sho')\)/g,
             '$1,true)');
        once(/pseudorandom_element\(keys,pseudoseed\('mjpk_legend'\)\)/g,
             "G.SPAWNER.odds_pick(keys,'mjpk_legend',true) or $&");
    } else if (name === 'Mods/StrongJokers/sets_shop.lua') {
        once(/pseudorandom_element\(pools\[v\],pseudoseed\('mjpk_fishing'\)\)/g,
             "G.SPAWNER.odds_pick(pools[v],'mjpk_fishing',true) or $&");
    }
    return s;
}

// High-frame profile only. Keep all simulation, input, collision bookkeeping,
// UI callbacks and active movement at their original cadence.
function pocketPerfPatch(name, s, highFrame, keepCRT) {
    if (!highFrame || keepCRT) return s;
    const once = (pattern, replacement) => {
        if ((s.match(pattern) || []).length !== 1) throw Error('高帧适配版本不匹配 '+name);
        s = s.replace(pattern, replacement);
    };
    if (name === 'main.lua') {
        // Reuse the game's existing colour buffer, one layer at a time.
        // The next input must always rebuild the interactive draw list.
        once(/^    function __pocketHUD\(\)/gm,`    function __pocketPanel()
        local ctl,box=G.CONTROLLER,G.OVERLAY_MENU
        if not box or not box.spawner or G.screenwipe or G.OVERLAY_TUTORIAL or
            ctl.is_cursor_down or ctl.L_cursor_queue or ctl.dragging.target or ctl.text_input_hook then
            if previous then __pocketWake() end
            return 0
        end
        local now=love.timer.getTime()
        if previous~=box or window~=G.CANVAS or hovered~=ctl.hovering.target or count~=#G.I.UIBOX then
            window,previous,count,hovered=G.CANVAS,box,#G.I.UIBOX,ctl.hovering.target
            untilTime,lastTime=now+0.18,0
        end
        return __pocketLayer(now)
    end
$&`);
        once(/^        if now<untilTime then return 0 end/gm,`        return __pocketLayer(now)
    end
    function __pocketLayer(now)
$&`);
        // A settled layer has a fresh display list. Never sleep across a
        // redraw, touch, transition, input lock, overlay or paused frame.
        once(/^    function __pocketHUD\(\)/gm, `    function __pocketRestingFrame()
        if not previous or previous~=G.HUD or G.STATE~=G.STATES.SELECTING_HAND
            or not G.STATE_COMPLETE or G.SETTINGS.paused or G.OVERLAY_MENU
            or G.screenwipe or G.deck_preview or G.OVERLAY_TUTORIAL or G.achievement_notification
            or G.CANVAS~=window or G.ROOM.T.r~=0 or G.ROOM.T.x~=G.ROOM_ORIG.x
            or G.ROOM.T.y~=G.ROOM_ORIG.y or not G.hand or #G.hand.highlighted~=selected
            or #G.hand.cards~=cards or count~=#G.I.UIBOX then return false end
        local now=love.timer.getTime()
        local ctl=G.CONTROLLER
        return now>=untilTime and now-lastTime<0.04 and not ctl.locked
            and not ctl.is_cursor_down and not ctl.L_cursor_queue and not ctl.focused.target
            and not ctl.dragging.target and ctl.hovering.target==hovered
    end
$&`);
    } else if (name === 'engine/node.lua') {
        once(/^function Node:update\(dt\) end/gm, '$&\n__pocketEmptyUpdate = Node.update');
    } else if (name === 'game.lua') {
        once(/local hudMode=pocketDirect and __pocketHUD/g, 'local hudMode=pocketDirect and not G.OVERLAY_MENU and __pocketHUD');
        once(/love\.graphics\.push\(\)\s*self\.OVERLAY_MENU:translate_container\(\)\s*self\.OVERLAY_MENU:draw\(\)\s*love\.graphics\.pop\(\)/g,
             `local layer=pocketDirect and __pocketPanel() or 0
            if layer~=2 then
                $&
                if layer==1 then __pocketFinishHUD() end
            end`);
        once(/for k, v in pairs\(self.MOVEABLES\) do\s*if v.FRAME.MOVE < G.FRAMES.MOVE then v:move\(move_dt\) end\s*end/g,`local frame,rest=G.FRAMES.MOVE,__pocketRestingFrame()
        local baseMove=Moveable.move
        for k,v in pairs(self.MOVEABLES) do
            local f=v.FRAME
            if f.MOVE<frame then
                local p=rest and v._ptRest
                if p and p==v.role.major and p.STATIONARY and not v.juice and not p.juice
                    and not v.config.refresh_movement and v.move==baseMove
                    and ((v.UIT and v.STATIONARY and p==v.UIBox)
                         or (p.area and p.area==G.deck and v.role.role_type=='Glued')) then
                    f.OLD_MAJOR,f.MAJOR,f.MOVE=f.MAJOR,nil,frame
                else
                    v:move(move_dt)
                end
            end
        end`);
        // Only bypass the original, empty Node.update. Resolve each method
        // anew so a mod replacing one during this frame is effective at once.
        once(/^([ \t]*)v:update\((math\.min\(dt\*self\.SPEEDFACTOR,0\.25\), self\.real_dt)\)/gm,
            '$1local tick=v.update\n$1if tick~=__pocketEmptyUpdate then tick(v,$2) end');
    } else if (name === 'engine/ui.lua') {
        // Static text needs no rerasterization. Bound values and custom
        // update handlers always go through the normal update sequence.
        once(/^function UIElement:update\(dt\)/gm,`local pocketText=UIElement.update_text
$&
    local cfg=self.config
    if not G.DISABLED_BUTTONS and not self.tutorial_disabled and not self.button_clicked
       and not cfg.button_delay and not cfg.button_temp and not cfg.func
       and G.ARGS.FUNC_TRACKER and Node.update==__pocketEmptyUpdate
       and self.UIT~=G.UIT.O and (self.UIT~=G.UIT.T or (not cfg.ref_table
         and cfg.text_drawable and self.update_text==pocketText)) then return end`);
    } else if (name === 'engine/moveable.lua') {
        // UI elements can be nested two or more levels below a stable
        // parent. Cache only the stock rigid, unrotated follow path.
        once(/local x,y=r\.offset\.x\+major_tab\.offset\.x,r\.offset\.y\+major_tab\.offset\.y/g,
             `if self.STATIONARY and a.STATIONARY and r.major==self.UIBox then self._ptRest=r.major end
        $&`);
        // The parent is current before the UI path runs. With fixed bonds,
        // no offset calculation or spring integration is needed. Both the
        // logical and the visible position still follow a moving parent.
        once(/^function Moveable:move\(dt\)/gm,`local pocketAlign=Moveable.align_to_major
local pocketGlue,pocketFollow,pocketMajor,pocketXY,pocketR,pocketWH,pocketScale,pocketJuice
$&`);
        once(/(function Moveable:move\(dt\)[\s\S]*?if not self\.created_on_pause and G\.SETTINGS\.paused then return end)/g,
            `$1
    self._ptRest=nil
    local role,align=self.role,self.alignment
    if align.type=='a' and align.prev_type=='a' and not align.lr_clamp and self.align_to_major==pocketAlign then
        local parent=role.major
        if role.role_type=='Glued' and parent and self.glue_to_major==pocketGlue then
            local p,v,t=parent.VT,self.VT,parent.T
            self.T=t
            v.x,v.y=p.x+0.5*(1-p.w/t.w)*t.w,p.y
            v.w,v.h,v.r,v.scale=p.w,p.h,p.r,p.scale
            self.pinch,self.shadow_parrallax=parent.pinch,parent.shadow_parrallax
            if parent.area and parent.area==G.deck then self._ptRest=parent end
            self.CALCING,self.NEW_ALIGNMENT=nil,false
            return
        elseif self.UIT and parent and parent==self.UIBox and parent.FRAME.MOVE==G.FRAMES.MOVE
            and role.role_type=='Minor' and role.xy_bond=='Strong' and role.r_bond=='Strong'
            and role.wh_bond=='Weak' and role.scale_bond=='Weak'
            and (parent.role.role_type=='Major' or parent.role.xy_bond=='Weak' or parent.role.r_bond=='Weak')
            and not self.juice and not self.zoom and not self.pinch.x and not self.pinch.y
            and parent.VT.r==0 and parent.get_major==pocketMajor and self.move_with_major==pocketFollow then
            local t,v=self.T,self.VT
            if t.w==v.w and t.h==v.h and t.scale==v.scale and self.velocity.scale==0 then
                local offset,p,q=role.offset,parent.T,parent.VT
                t.x,t.y=p.x+offset.x,p.y+offset.y
                v.x,v.y,v.r=q.x+offset.x,q.y+offset.y,t.r
                self.STATIONARY,self.CALCING,self.NEW_ALIGNMENT=parent.STATIONARY,true,false
                if parent.STATIONARY then self._ptRest=parent end
                self:calculate_parrallax()
                return
            end
        elseif role.role_type=='Major' and self.area and self.area==G.deck and not self.juice then
            local t,v,z=self.T,self.VT,self.velocity
            if t.x==v.x and t.y==v.y and t.r==v.r and t.w==v.w and t.h==v.h and t.scale==v.scale
               and z.x==0 and z.y==0 and z.r==0 and z.scale==0 and not self.pinch.x and not self.pinch.y
               and not self.states.hover.is and not self.states.drag.is
               and self.move_xy==pocketXY and self.move_r==pocketR and self.move_scale==pocketScale
               and self.move_wh==pocketWH and self.move_juice==pocketJuice then
                self.STATIONARY,self.CALCING,self.NEW_ALIGNMENT=true,nil,false
                self:calculate_parrallax()
                return
            end
        end
    end`);
        s += `
pocketGlue,pocketFollow,pocketMajor=Moveable.glue_to_major,Moveable.move_with_major,Moveable.get_major
pocketXY,pocketR,pocketWH,pocketScale,pocketJuice=Moveable.move_xy,Moveable.move_r,Moveable.move_wh,Moveable.move_scale,Moveable.move_juice
`;
    }
    return s;
}

 function mobileOverlay(name,data,keepCRT,highFrame,trainer){
    if(!['Mods/smods-26.1223.0/src/ui.lua','Mods/StrongJokers/catalog.lua','Mods/StrongJokers/ui.lua','engine/node.lua','Mods/smods-26.1223.0/src/utils/weights.lua','Mods/StrongJokers/power.lua','Mods/StrongJokers/sets_shop.lua','Mods/smods-26.1223.0/src/card_draw.lua','engine/ui.lua','game.lua','main.lua','engine/event.lua','engine/controller.lua','engine/moveable.lua','engine/sprite.lua','cardarea.lua','card.lua',
      'functions/UI_definitions.lua','functions/button_callbacks.lua','functions/common_events.lua','functions/misc_functions.lua'].includes(name))return data;
    let s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
    const edit=(find,repl,n=1)=>{
       if((s.match(find)||[]).length!==n)throw Error('手机适配版本不匹配 '+name);
       s=s.replace(find,repl);
    };
    if(name==='Mods/smods-26.1223.0/src/ui.lua')
       s=s.replace("text = 'Applied stakes'", "text = (G.SETTINGS.language=='zh_CN' and '已生效的赌注' or 'Applied stakes')");
    if(/^Mods\/StrongJokers\/(catalog|power|ui)\.lua$/.test(name))
       s=s.replace(/([\u3400-\u9fff]) Boss *(?=[\u3400-\u9fff，"'])/g,'$1首领').replace('" 中挑一个打。"', '"中挑一个打。"');
    if(trainer)s=pocketOddsPatch(name,s);
    switch(name){
    case 'main.lua':
       if(highFrame&&!keepCRT)edit(/for name, a,b,c,d,e,f in love\.event\.poll\(\) do/g,`$&
                if name~="mousemoved" or c~=0 or d~=0 then __pocketWake() end`);
       // Browser vsync already paces this loop. usleep spins on the WASM thread.
       if(highFrame)edit(/if run_time < 1\.\/G\.FPS_CAP then love\.timer\.sleep\(1\.\/G\.FPS_CAP - run_time\) end/g,'');

       // SDL can deliver a complete tap between two frames. The game
       // defers pointer-down until after polling. Defer its matching up
       // as well, without reordering releases belonging to older drags.
       edit(/local _n,_a,_b,_c,_d,_e,_f,touched\b/g,'$&,pocketRelease');
       edit(/elseif name == 'mousepressed' then/g,`elseif name=='mousereleased' and _n and c==1 and _c==1 then
                    pocketRelease={x=a,y=b}
                $&
                    pocketRelease=nil`);
       edit(/love\.handlers\['mousepressed'\]\(_a,_b,_c,touched\)/g,`$&
                if pocketRelease and G.CONTROLLER.L_cursor_queue then
                    G.CONTROLLER.L_cursor_queue.pocketRelease=pocketRelease
                end`);
       break;
    case 'engine/event.lua':
       // Extra passes are for gameplay time only. No rerun of real-time,
       // unlock or tutorial queues, and no changes to the real 60 Hz gate.
       edit(/function EventManager:update\(dt, forced\)/g,'function EventManager:update(dt, forced, pocketStep)');
       edit(/(for k, v in pairs\(self\.queues\) do\s+local blocked = false\s+local i\s*=\s*)1/g,
         '$1(pocketStep and k~="base") and (#v+1) or 1');
       edit(/v\[i\]:handle\(results\)/g,`
                local item=v[i]
                if pocketStep and (item.timer~='TOTAL' or item.trigger=='condition' or
                     item.__pocketWaitFrame==G.FRAMES.MOVE) then
                    results.blocking=item.blocking
                else
                    item:handle(results)
                    if results.time_done and not results.completed and item.timer=='TOTAL' then
                        -- A polling callback waiting on an external change is not a timer.
                        item.__pocketWaitFrame=G.FRAMES.MOVE
                    end
                end
             `);
       break;
    case 'engine/controller.lua':
       edit(/self:L_cursor_press\(self\.L_cursor_queue\.x, self\.L_cursor_queue\.y\)/g,`$&
        local up=self.L_cursor_queue.pocketRelease
        if up and self.is_cursor_down then self:L_cursor_release(up.x,up.y) end`);
       break;
    case 'functions/UI_definitions.lua':
       // Keep the existing input, registry, native sprites and game callbacks.
       if(s.includes('local function fit_cell(v)')){
          edit(/state\.cards=cards/g,'SP.sort_jokers(cards.Joker);$&');
          edit(/local function browse\(\)\s*local tab=SP\.tab[\s\S]*$/g,
             ()=>"do\n-- Trainer deck tools. The UI owns selection and checkpointing.\ndo\n    local T=G.SPAWNER\n    local suits={Spades=1,Hearts=2,Clubs=3,Diamonds=4}\n    local function live(c)\n        return c and c.base and c.ability and c.config and c.config.center and\n            not (c.removed or c.REMOVED or c.destroyed or c.getting_sliced or c.shattered)\n    end\n\n    function T.deck_cards()\n        local list,pos={},{}\n        if not (G.STAGE==G.STAGES.RUN and G.playing_cards) then return list end\n        for i,c in ipairs(G.playing_cards) do\n            if live(c) and not pos[c] then\n                pos[c]=i\n                list[#list+1]=c\n            end\n        end\n        table.sort(list,function(a,b)\n            local x,y=a.base,b.base\n            local p,q=tonumber(x.id) or 0,tonumber(y.id) or 0\n            if p~=q then return p>q end\n            p,q=suits[x.suit] or 5,suits[y.suit] or 5\n            if p~=q then return p<q end\n            return pos[a]<pos[b]\n        end)\n        return list\n    end\n\n    local function editable()\n        local s=G.STATES\n        return G.STAGE==G.STAGES.RUN and G.GAME and G.deck and G.playing_cards\n            and (G.STATE==s.SELECTING_HAND or G.STATE==s.BLIND_SELECT or G.STATE==s.SHOP)\n            and G.STATE_COMPLETE and not G.screenwipe and not G.TAROT_INTERRUPT\n            and not (G.play and G.play.cards[1])\n    end\n\n    local function refresh_deck()\n        local n=#G.playing_cards\n        local cfg=G.deck.config\n        cfg.card_limit=n\n        if cfg.card_limits then\n            cfg.card_limits.total_slots=n\n            cfg.card_limits.display_slots=n\n        end\n        cfg.temp_limit=n\n        cfg.card_count=#G.deck.cards\n    end\n\n    -- The installed copier may share the params table with its source.\n    -- Isolate it even if a mod refuses the copy.\n    local function clone(c,id)\n        local params=c.params\n        c.params=copy_table(params or {})\n        local ok,child=pcall(SMODS.copy_card,c,{playing_card=id,no_add=true})\n        c.params=params\n        if not ok or not child then return nil end\n        local p,a=child.params,child.ability\n        p.playing_card=id\n        p.mj_store,p.mj_discard,p.mj_bottom,p.mj_eat=nil,nil,nil,nil\n        p.mj_original,p.mj_photo=nil,nil\n        a.SMODS_scoring_hand,a.SMODS_full_hand=nil,nil\n        a.forced_selection,a.return_to_hand,a.discarded,a.wheel_flipped=nil,nil,nil,nil\n        a.played_this_ante=nil\n        child.playing_card=id\n        -- During a settings overlay the source still belongs to the live\n        -- table. The controller excludes paused UI nodes on return.\n        child.created_on_pause=false\n        for _,sprite in pairs(child.children) do sprite.created_on_pause=false end\n        return child\n    end\n\n    local function clear_history(removed)\n        if not SMODS.last_hand then return end\n        for _,key in ipairs({'scoring_hand','full_hand'}) do\n            local last=SMODS.last_hand[key] or {}\n            for i=#last,1,-1 do\n                if removed[last[i]] then table.remove(last,i) end\n            end\n            for i,c in ipairs(last) do c.ability['SMODS_'..key]=i end\n        end\n    end\n\n    function T.deck_change(cards,action)\n        if not editable() then return false,'选盲、选牌或商店时再试' end\n        if not (cards and cards[1]) then return false,'请先选牌' end\n        local suit=suits[action] and SMODS.Suits[action]\n        if not suit and action~='add' and action~='remove' then return false,'无效操作' end\n\n        -- Validate the whole batch against the current run before changing it.\n        local owned,where,chosen={},{},{}\n        local last=tonumber(G.playing_card) or 0\n        for _,c in ipairs(G.playing_cards) do\n            owned[c]=true\n            last=math.max(last,tonumber(c.playing_card) or 0)\n        end\n        for _,area in pairs({G.deck,G.hand,G.discard}) do\n            for _,c in ipairs(area.cards) do where[c]=area end\n        end\n        local fromHand=0\n        for _,c in ipairs(cards) do\n            if not owned[c] or not live(c) or not where[c] or where[c]~=c.area or chosen[c] then\n                return false,'所选牌已变化，请重新选择'\n            end\n            if c.params and c.params.mj_photo then return false,'临时照片不能编辑' end\n            chosen[c]=true\n            if c.area==G.hand then fromHand=fromHand+1 end\n            if suit then\n                local rank=SMODS.Ranks[c.base.value]\n                if not rank or not G.P_CARDS[suit.card_key..'_'..rank.card_key] or SMODS.has_no_suit(c) then\n                    return false,'所选牌中有无法改花色的牌'\n                end\n            elseif action=='remove' then\n                if c.ability.forced_selection then return false,'不能移除强制选中的牌' end\n                if c.ability.eternal or SMODS.is_eternal(c,{destroy_cards=true}) then return false,'不能移除受保护的牌' end\n            end\n        end\n        local n=#cards\n        if action=='add' then\n            local batch={}\n            for i,c in ipairs(cards) do\n                local child=clone(c,last+i)\n                if not child then\n                    for _,v in ipairs(batch) do v:remove() end\n                    return false,'这张牌无法复制'\n                end\n                batch[i]=child\n            end\n            G.playing_card=last+n\n            for _,c in ipairs(batch) do\n                SMODS.add_to_deck(c,{area=G.deck,playing_card=c.playing_card})\n                G.GAME.blind:debuff_card(c)\n            end\n            refresh_deck()\n            playing_card_joker_effects(batch)\n            return true,'已复制 '..n..' 张到牌库底'\n        end\n        if action=='remove' then\n            if n>=#G.playing_cards then return false,'牌组至少保留一张' end\n            if fromHand>0 and fromHand>=#G.hand.cards and G.STATE==G.STATES.SELECTING_HAND then\n                return false,'手牌至少保留一张'\n            end\n            clear_history(chosen)\n            for _,c in ipairs(cards) do c:remove() end\n            refresh_deck()\n            return true,'已移除 '..n..' 张'\n        end\n        local changed=0\n        for _,c in ipairs(cards) do\n            if c.base.suit~=action then\n                local old=c.base\n                -- The installed set_base already updates blind debuffs.\n                SMODS.change_base(c,action)\n                c.base.times_played=old.times_played\n                c.base.original_value=old.original_value\n                changed=changed+1\n            end\n        end\n        if fromHand>0 and G.hand.highlighted[1] then G.hand:parse_highlighted() end\n        return true,'已换花色 '..changed..' 张'\n    end\nend\n\n-- Per-run quantities for the local mobile trainer. Only native capacities and\n-- round fields are modified. No global defaults, card pools or pack contents.\ndo\n    local T=G.SPAWNER\n    local caps={hand=20,hands=99,discards=99,joker=20,shop=6,packs=4}\n    local function in_round()\n        return G.STATE==G.STATES.SELECTING_HAND\n    end\n    local function read_area(id)\n        return id=='hand' and G.hand or id=='joker' and G.jokers or nil\n    end\n    local function budget(id)\n        local game=G.GAME\n        if in_round() then\n            return game.current_round,id=='hands' and 'hands_left' or 'discards_left',0\n        end\n        return game.round_bonus,id=='hands' and 'next_hands' or 'discards',\n            game.round_resets and game.round_resets[id] or 0\n    end\n    function T.limit_get(id)\n        local game=G.GAME\n        if not caps[id] or not game or not game.current_round then return 0,0,0 end\n        local value,lo=nil,id=='discards' and 0 or 1\n        if id=='hands' or id=='discards' then\n            local source,key,base=budget(id)\n            if source then value=math.max(lo,base+(source[key] or 0)) end\n        elseif id=='shop' then\n            value=game.shop and game.shop.joker_max\n        elseif id=='packs' then\n            local base=game.starting_params and game.starting_params.boosters_in_shop\n            if base and game.modifiers then value=base+(game.modifiers.extra_boosters or 0) end\n        else\n            local area=read_area(id)\n            if area and area.cards and area.config then\n                local c=area.config\n                local l=c.card_limits\n                if l and l.base then\n                    value=l.base+(l.mod or 0)+(l.extra_slots or 0)\n                    -- Do not let a temporary bonus become the last base hand slot.\n                    if id=='hand' then lo=math.max(1,1+(l.extra_slots or 0)) end\n                else value=c.card_limit end\n                if id=='joker' then lo=math.max(1,#area.cards+(l and l.extra_slots_used or 0)) end\n            end\n        end\n        if type(value)~='number' then return 0,0,0 end\n        -- A deck or another mod can already exceed the mobile control range.\n        return value,math.min(value,lo),math.max(value,caps[id])\n    end\n    local function capacity(area,n)\n        local c=area.config\n        local l=c.card_limits\n        if l and l.base then\n            -- Keep SMODS' temporary bonuses (e.g. Negative) distinct from the\n            -- persistent modifier and update its displayed total before save.\n            l.mod=n-l.base-(l.extra_slots or 0)\n            l.total_slots=n\n            l.display_slots=math.max(n,0)\n            if area==G.hand then\n                l.old_slots=math.min(l.old_slots or n,n)\n            end\n        else c.card_limit=n end\n        c.temp_limit=math.max(#area.cards,c.card_limit or n)\n    end\n    -- When the trainer adds packs, use part of the single voucher's spare\n    -- padding. Preserve total shop width and leave multi-voucher layouts alone.\n    local function spread_packs()\n        local v,b=G.shop_vouchers,G.shop_booster\n        if not (G.GAME.p77_wide_packs and v and b and not b.p77_wide) then return end\n        local vouchers=(G.GAME.starting_params.vouchers_in_shop or 1)+(G.GAME.modifiers.extra_vouchers or 0)\n        if vouchers>1 or #v.cards>1 then return end\n        local space=math.min(0.7*G.CARD_W,v.T.w-1.4*G.CARD_W)\n        if space>0 then\n            v.T.w=v.T.w-space\n            b.T.w=b.T.w+space\n            b.p77_wide=true\n            return true\n        end\n    end\n    local original_shop=G.UIDEF and G.UIDEF.shop\n    if original_shop then\n        G.UIDEF.shop=function(...)\n            local ui=original_shop(...)\n            spread_packs()\n            return ui\n        end\n    end\n    local function shopping(id,old,n)\n        local g=G.GAME\n        local round=g.current_round\n        local is_pack=id=='packs'\n        local area\n        if G.STATE==G.STATES.SHOP and G.shop then\n            if is_pack then area=G.shop_booster else area=G.shop_jokers end\n            local locked=G.CONTROLLER and G.CONTROLLER.locks or {}\n            if not area or not area.cards or not G.STATE_COMPLETE or G.load_shop_booster\n                or G.load_shop_jokers or locked.shop_reroll or locked.toggle_shop then\n                return false,'请等商店加载完成'\n            end\n        end\n        if not area then\n            if is_pack then\n                g.modifiers.extra_boosters=n-g.starting_params.boosters_in_shop\n                g.p77_wide_packs=n>2 or nil\n            else g.shop.joker_max=n end\n            return true,'下次进店生效'\n        end\n\n        -- Don't refill purchased slots on +/- cycles. Remember the largest\n        -- number already offered in this shop (or this reroll for cards).\n        local reroll=g.round_scores and g.round_scores.times_rerolled\n        local tick=reroll and reroll.amt or 0\n        -- The game reuses current_round across blinds. The actual shop area\n        -- is recreated on a fresh visit and its config is saved on resume.\n        local inventory=area.config\n        local peak=inventory.p77_peak or old\n        if not is_pack and inventory.p77_roll~=tick then peak=old end\n        peak=math.max(old,peak,#area.cards)\n        if n>peak and is_pack and not (SMODS and SMODS.add_booster_to_shop) then\n            return false,'当前版本不支持增加卡包'\n        end\n        if is_pack then\n            g.modifiers.extra_boosters=n-g.starting_params.boosters_in_shop\n            g.p77_wide_packs=n>2 or nil\n            if spread_packs() then G.shop:recalculate() end\n            round.used_packs=round.used_packs or {}\n            local occupied={}\n            for _,card in ipairs(area.cards) do\n                local slot=card.ability and card.ability.booster_pos\n                if slot then occupied[slot]=true end\n            end\n            for i=peak+1,n do\n                local entry=round.used_packs[i]\n                if not occupied[i] and entry~='USED' then\n                    local card=SMODS.add_booster_to_shop(entry and G.P_CENTERS[entry] and entry or nil)\n                    -- The library uses #cards + 1. An earlier purchase can\n                    -- leave holes; preserve the real slot id for buy & reload.\n                    card.ability.booster_pos=i\n                    round.used_packs[i]=card.config.center.key\n                end\n            end\n        else\n            g.shop.joker_max=n\n            inventory.p77_roll=tick\n            for i=peak+1,n do\n                local card=create_card_for_shop(area)\n                if card then area:emplace(card) end\n            end\n            -- A one-slot CardArea adds a centering offset to *every* card.\n            -- Keep a two-slot layout while the current shelf still has more\n            -- than one item. A single item is also centered in that layout.\n            capacity(area,n==1 and #area.cards>1 and 2 or n)\n            area.T.w=math.min(4,math.max(n,#area.cards))*1.02*G.CARD_W\n            G.shop:recalculate()\n        end\n        inventory.p77_peak=math.max(peak,n)\n        if n<peak then\n            return true,is_pack and '保留现货，下次进店减量' or '保留现货，下次刷新减量'\n        end\n        return true,n>peak and '已增加新货位' or '已保留本店商品'\n    end\n    function T.limit_change(id,delta)\n        if not caps[id] or not (G.GAME and G.STAGE==G.STAGES.RUN) then return false,'请先开局' end\n        if type(delta)~='number' or delta==0 or delta~=math.floor(delta) then return false,'请输入整数' end\n        if not (in_round() or G.STATE==G.STATES.BLIND_SELECT or G.STATE==G.STATES.SHOP) then\n            return false,'请在选盲、出牌或商店时调整'\n        end\n        local old,lo,hi=T.limit_get(id)\n        local n=old+delta\n        if n<lo or n>hi then\n            if id=='joker' and n<lo and lo>1 then return false,'已占用的牌槽不能减少' end\n            return false,'可调范围 '..lo..' 至 '..hi\n        end\n        if id=='shop' or id=='packs' then\n            -- Card nodes and their delayed price/button events inherit the\n            -- pause flag when constructed. Give them the shop's ownership,\n            -- restoring the modal state before any other frame can execute.\n            local paused=G.SETTINGS.paused\n            G.SETTINGS.paused=false\n            local ok,changed,why=pcall(shopping,id,old,n)\n            G.SETTINGS.paused=paused\n            if not ok then\n                print('[trainer] shop update failed: '..tostring(changed))\n                return false,'商品生成失败，请查看商店'\n            end\n            return changed,why\n        end\n        if id=='hands' or id=='discards' then\n            local source,key,base=budget(id)\n            source[key]=n-base\n            if in_round() and G.HUD then\n                local counter=G.HUD:get_UIE_by_ID(id=='hands' and 'hand_UI_count' or 'discard_UI_count')\n                if counter and counter.config.object then counter.config.object:update() end\n                G.HUD:recalculate()\n            end\n            return true,in_round() and '本轮剩余次数已更新' or '下一盲注生效'\n        end\n        local area=read_area(id)\n        capacity(area,n)\n        -- Hand filling is handled by SMODS on its next area update.\n        return true,id=='hand' and #area.cards>n and '保留手牌，后续按新上限补牌' or '牌槽已更新'\n    end\nend\n\n-- Per-run settings only. A reset or a new game starts with no override.\ndo\n    local T = G.SPAWNER\n    local function settings()\n        return G.GAME and G.GAME.pocket_joker_odds\n    end\n    local function factor(step)\n        return step < 0 and 1/(1-step) or 1+step\n    end\n    function T.odds_get(key)\n        local rules = settings()\n        local rule = rules and rules[key]\n        if not rule then return true, 0 end\n        return rule.off ~= true, rule.step or 0\n    end\n    function T.odds_set(key, enabled, step)\n        if not G.GAME or (G.STAGES and G.STAGE ~= G.STAGES.RUN) then\n            return false, '请先开始一局'\n        end\n        local center = G.P_CENTERS and G.P_CENTERS[key]\n        if not center or center.set ~= 'Joker' then return false, '请选择小丑牌' end\n        if type(enabled) ~= 'boolean' or type(step) ~= 'number' or step%1 ~= 0\n            or step < -3 or step > 3 then return false, '无效的权重' end\n        local rules = settings() or {}\n        if enabled and step == 0 then\n            rules[key] = nil\n        else\n            rules[key] = {off = not enabled, step = step}\n        end\n        G.GAME.pocket_joker_odds = next(rules) and rules or nil\n        return true\n    end\n    -- Called only on otherwise eligible random candidates, before native\n    -- empty-pool handling. Never change the global center or banned_keys.\n    function T.odds_allows(key)\n        local rules = settings()\n        return not (rules and rules[key] and rules[key].off)\n    end\n    -- The unweighted path normally uses a uniform pick and then a possible\n    -- same-rarity Circus second chance. Combine those probabilities before\n    -- applying the individual sliders, without expanding the source pool.\n    function T.odds_pick(pool, seed, skipCircus)\n        local rules = settings()\n        if not rules then return end\n        local changed = false\n        for _,key in ipairs(pool) do\n            if rules[key] and not rules[key].off and rules[key].step ~= 0 then\n                changed = true\n                break\n            end\n        end\n        if not changed then return end\n        local mod = SMODS.Mods and SMODS.Mods.NeonCircus\n        local nc = mod and mod.api\n        local boost = not skipCircus and nc and nc.keys and nc.boost and nc.boost()\n            and SMODS.ncirc_pick and not (SMODS.optional_features and SMODS.optional_features.object_weights)\n        local rarity, circus, other = nil, 0, 0\n        local total, list = 0, {}\n        for _,key in ipairs(pool) do\n            local center = G.P_CENTERS[key]\n            if key ~= 'UNAVAILABLE' and center and center.set == 'Joker' and T.odds_allows(key) then\n                local r = center.rarity\n                if (rarity and r ~= rarity) or (r~=1 and r~=2 and r~=3) then boost = false end\n                rarity = r\n                local isCircus = boost and nc.keys[key]\n                if isCircus then circus = circus + 1 else other = other + 1 end\n                local weight = rules[key] and factor(rules[key].step) or 1\n                list[#list+1] = {key,weight,isCircus}\n            end\n        end\n        local bonus = boost and math.min(circus,other) or 0\n        for _,item in ipairs(list) do\n            local original = 1\n            if bonus > 0 then\n                original = item[3] and (1 + bonus/circus) or (1 - bonus/other)\n            end\n            total = total + item[2]*original\n            item[2] = total\n        end\n        if total <= 0 then return end\n        local roll = pseudorandom(pseudoseed(seed))*total\n        for _,item in ipairs(list) do\n            if roll < item[2] then return item[1] end\n        end\n        -- Support hosts returning 1.0 at the upper boundary without\n        -- reviving a zero-weight entry.\n        for _,item in ipairs(list) do\n            if item[2] == total then return item[1] end\n        end\n    end\n    -- Steamodded path. It resolves weights by key, once per occurrence.\n    -- Preserve the total weight of the Joker subset, hence the other sets'\n    -- relative mass, the rejection slots, and the native chance check.\n    function T.odds_weighted(pool, args)\n        local rules = settings()\n        if not rules then return true end\n        local before, after, changed = 0, 0, false\n        local nextWeight = {}\n        for _,slot in ipairs(pool) do\n            local key = slot.key\n            local center = G.P_CENTERS[key]\n            if center and center.set == 'Joker' then\n                local row = pool[key]\n                local w = row and row.weight\n                if type(w) ~= 'number' or not (w >= 0 and w < math.huge) then return true end\n                local rule = rules[key]\n                local v = not rule and w or rule.off and 0 or w*factor(rule.step)\n                if v ~= w then changed = true end\n                nextWeight[key] = v\n                before, after = before+w, after+v\n            end\n        end\n        if not changed then return true end\n        if after <= 0 then\n            -- A shop must yield an object. Keep the native empty-pool\n            -- default only when it is the sole generated fallback.\n            if args and not args.pool and not args.filter and args.type == 'Joker'\n                and #pool == 1 and pool[1].key == 'j_joker' then return true end\n            -- A caller-provided mixed pool can still choose a non-Joker.\n            for _,slot in ipairs(pool) do\n                local k = slot.key\n                if k ~= 'UNAVAILABLE' and not nextWeight[k] and pool[k] and (pool[k].weight or 0)>0 then\n                    for id in pairs(nextWeight) do pool[id].weight = 0 end\n                    return true\n                end\n            end\n            return false\n        end\n        local scale = before/after\n        for key,v in pairs(nextWeight) do pool[key].weight = v*scale end\n        return true\n    end\nend\n\nend\n-- Scope: the verified local spawner's UI chunk. All preview sprites are\n-- independent of the live CardAreas. Selection never calls the add handler.\nlocal function installTableTools()\n    local T=G.SPAWNER\n    local P={deck={},odds={},changed=false}\n    T.pocket=P\n    local levels={'普通','罕见','稀有','传奇'}\n    local tabs={{'Joker','小丑牌',2.28},{'Consumable','消耗牌',2.28},{'Playing','扑克牌',2.28},\n        {'Deck','卡组管理',2.94},{'Odds','小丑牌管理',3.38},{'Manage','贴纸',1.85},{'Voucher','优惠券',2.27},{'Limits','局内设置',2.87}}\n    local function rarity(v)\n        local n=v.center.rarity\n        return tonumber(n) or ({Common=1,Uncommon=2,Rare=3,Legendary=4})[n] or 5\n    end\n    local chars={}\n    local function az(s)\n        if not next(chars) then\n            for initial,bucket in pairs({a='吖阿锕啊哎哀唉埃挨锿捱皑癌嗳矮蔼霭艾爱砹隘嗌嫒碍暧瑷安桉氨庵谙鹌鞍俺埯铵揞犴岸按案胺暗黯肮昂盎凹敖嗷廒遨熬獒翱聱螯鳌鏖袄媪岙坳拗傲奥骜懊澳鏊',b='八巴叭扒岜芭疤捌笆粑拔茇菝跋魃把钯靶坝爸罢耙鲅霸灞吧掰白百佰柏捭摆败拜稗扳班般颁斑搬瘢癍阪坂板版钣舨办半伴扮拌绊瓣邦帮梆浜绑榜膀蚌傍棒谤蒡磅镑勹包孢苞胞煲龅褒雹薄宝饱保鸨堡葆褓报抱豹趵鲍暴爆卑杯悲碑鹎北贝孛狈邶备背钡倍悖被惫焙辈碚蓓褙鞴鐾呗奔贲锛本苯畚坌笨崩绷嘣甭泵迸甏蹦逼荸鼻匕比吡妣芘彼秕俾笔舭鄙币必毕闭庇畀哔毖荜陛毙狴铋婢庳敝萆弼愎筚滗痹蓖裨跸弊碧箅蔽壁嬖篦薜避濞臂髀璧襞边砭笾编煸蝙鳊鞭贬扁窆匾碥褊卞弁忭汴苄变便缏遍辨辩辫灬杓标飑髟彪骠膘瘭镖飙飚镳表婊裱鳔憋鳖别蹩瘪玢宾彬傧斌滨缤槟镔濒豳摈殡膑髌鬓冫冰兵丙邴秉柄炳饼禀并病摒拨波玻剥钵饽菠播蕃伯驳帛勃亳钹铂脖舶博渤鹁搏箔膊踣礴跛簸擘檗卜啵逋钸晡醭卟补哺捕不布步怖钚埔部埠瓿簿嚓',c='擦礤猜才材财裁采彩睬踩菜蔡参骖餐残蚕惭惨黪灿粲璨仓伧沧苍舱藏操糙曹嘈漕槽艚螬草艹册侧厕恻测策岑涔噌层曾蹭叉杈插馇锸查茬茶搽猹槎察碴檫衩镲汊岔诧姹差拆钗侪柴豺虿瘥觇掺搀婵谗孱禅馋缠蝉廛潺澶镡蟾躔产谄铲阐蒇骣冁忏颤羼伥昌娼猖菖阊鲳肠苌尝偿常徜嫦厂场昶惝敞氅怅畅倡鬯唱抄怊钞焯超晁巢朝嘲潮吵炒耖车砗扯屮彻坼掣撤澈抻郴琛嗔尘臣忱沉辰陈宸晨谌碜衬龀趁榇谶柽称蛏撑瞠丞成呈承枨诚城乘埕晟铖惩程裎塍酲澄橙逞骋秤吃哧蚩鸱眵笞嗤媸痴螭魑弛池驰迟茌持墀踟篪尺侈齿耻豉褫彳叱斥赤饬炽翅敕啻傺瘛充冲忡茺舂憧艟虫崇宠铳抽瘳仇俦帱惆绸畴愁稠筹酬踌雠丑瞅臭出初樗刍除厨滁锄蜍雏橱躇蹰杵础储楮楚褚亍处怵绌畜搐触憷黜矗揣搋啜膪踹巛川氚穿传舡船遄椽舛喘串钏疮窗床幢闯创怆吹炊垂陲捶棰槌锤春椿蝽纯唇莼淳鹑醇蠢踔戳辶绰辍龊呲疵词祠茈茨瓷慈辞磁雌鹚糍此次伺刺赐匆囱苁枞葱骢璁聪从丛淙琮凑腠辏粗徂殂促猝蔟醋簇蹙蹴汆撺镩蹿窜篡爨崔催摧榱璀脆啐悴淬萃毳瘁粹翠村皴存忖寸搓磋撮蹉嵯痤矬鹾脞厝挫措锉错哒耷嗒',d='搭褡达妲怛沓笪答靼鞑打大瘩呆呔歹逮傣代岱甙绐迨骀带待怠殆玳贷埭袋戴黛丹单担眈耽郸聃殚瘅箪儋胆疸掸赕旦但诞啖弹惮淡萏蛋氮澹当裆铛挡党谠凼宕砀荡档菪刀刂叨忉氘导岛捣祷蹈到倒悼盗道稻纛得锝德地的灯登噔簦蹬等戥邓凳嶝瞪磴镫氐低羝堤滴镝狄籴迪敌涤荻笛觌嘀嫡翟诋邸坻底抵柢砥骶弟帝娣递第谛棣睇缔蒂碲嗲掂滇颠巅癫典点碘踮电佃甸阽坫店垫玷钿惦淀奠殿靛癜簟刁叼凋貂碉雕鲷吊钓调掉铞铫爹跌迭垤瓞谍喋堞揲耋叠牒碟蝶蹀鲽丁仃叮玎疔盯钉耵酊顶鼎订定啶腚碇锭丢铥东冬咚岽氡鸫董懂动冻侗垌峒恫栋洞胨胴硐都兜蔸篼抖钭陡蚪斗豆逗痘窦嘟督毒独读渎椟牍犊黩髑笃堵赌睹芏妒杜肚度渡镀蠹端短段断缎椴煅锻簖堆队对兑怼碓憝吨敦墩礅镦蹲盹趸囤沌炖盾砘钝顿遁多咄哆掇裰夺铎踱朵哚垛缍躲剁堕舵惰跺婀屙讹俄娥峨莪锇鹅',e='蛾额厄呃扼苊轭垩恶饿谔鄂愕萼遏腭锷鹗颚噩鳄诶恩蒽摁儿而鸸鲕尔耳迩洱饵珥铒二贰',f='发乏伐垡罚阀筏法砝珐帆番幡翻藩凡矾钒烦樊燔繁蹯蘩反返犯泛饭范贩畈梵匚方邡坊芳枋钫防妨房肪鲂仿访纺舫放飞妃非啡绯菲扉蜚霏鲱肥淝腓匪诽悱斐榧翡篚吠芾废沸狒肺费痱镄分吩纷芬氛酚坟汾棼焚鼢粉份奋忿偾愤粪鲼瀵丰风沣枫封疯砜峰烽葑锋蜂酆冯逢讽唪凤奉俸缝缶否夫呋肤趺麸稃跗孵敷弗伏凫佛孚扶芙怫拂服绂绋苻俘氟祓罘茯郛浮砩莩蚨匐桴涪符艴菔袱幅福蜉辐幞蝠黻呒抚甫府拊斧俯釜辅腑滏腐黼阝父讣付妇负附咐阜驸复赴副傅富赋缚腹鲋赙蝮鳆覆馥旮',g='嘎钆尜噶尕尬该陔垓赅改丐钙盖溉戤概甘杆肝坩泔矸苷柑竿疳酐尴秆赶敢感澉橄擀干旰绀淦赣冈刚纲肛缸钢罡岗港杠筻戆皋羔高槔睾膏篙糕杲搞缟槁稿镐藁告诰郜锆戈仡圪疙咯哥胳袼鸽割搁歌阁革格鬲葛隔嗝塥搿膈镉骼哿舸个各虼硌铬给根跟哏艮亘茛庚耕赓羹哽埂绠耿梗鲠更工弓公功攻供肱宫恭蚣躬龚觥廾巩汞拱珙共贡勾佝沟钩缑篝鞲岣狗苟枸笱构诟购垢够媾彀遘觏估呱咕姑孤沽轱鸪菇菰蛄觚辜酤箍古汩诂谷股牯骨罟钴蛊鹄毂鼓嘏鹘臌瞽固故顾崮梏牿雇痼锢鲴瓜刮胍栝鸹剐寡卦诖挂褂乖掴拐怪关观官冠倌棺鳏莞馆管贯惯掼涫盥灌鹳罐光咣桄胱广犷逛归圭妫龟规皈闺硅瑰鲑宄轨庋匦诡癸鬼晷簋刽刿柜贵桂桧跪鳜丨衮绲辊滚磙鲧棍呙埚郭崞聒锅蝈国帼虢馘果猓椁蜾裹过',h='哈铪蛤咳嗨还孩骸海胲醢亥骇害氦顸蚶酣憨鼾邗含邯函晗涵焓寒韩罕喊汉汗旱悍捍焊菡颔撖憾撼翰瀚夯杭绗航颃沆蒿嚆薅蚝毫嗥貉豪嚎壕濠好郝号昊浩耗皓颢灏诃呵喝嗬禾合纥何劾和河曷阂核盍荷涸盒菏蚵颌阖翮贺褐赫鹤壑黑嘿痕很狠恨亨哼恒桁珩横衡蘅轰哄訇烘薨弘红宏闳泓洪荭虹鸿蕻黉讧侯喉猴瘊篌糇骺吼后厚後逅候堠鲎乎虍呼忽烀轷唿惚滹囫弧狐胡壶斛湖猢葫煳瑚鹕槲糊蝴醐觳虎浒唬琥互户冱护沪岵怙戽祜笏扈瓠鹱花哗砉华骅铧滑猾化划画话桦怀徊淮槐踝坏欢獾环郇洹桓萑锾圜寰缳鬟缓幻奂宦唤换浣涣患焕逭痪豢漶鲩擐肓荒慌皇凰隍黄徨惶湟遑煌潢璜篁蝗癀磺簧蟥鳇恍晃谎幌灰诙咴恢挥晖辉麾徽隳回洄茴蛔虺悔毁卉汇会讳哕浍绘荟诲恚烩贿彗晦秽喙惠缋慧蕙蟪昏荤婚阍浑珲馄魂诨混溷耠锪劐豁攉活火伙钬夥或货获祸惑霍镬嚯藿蠖丌讥',j='击叽饥乩圾机玑肌芨矶鸡咭剞唧姬屐积笄基嵇犄缉赍畸跻箕畿稽齑墼激羁及吉岌汲级即极亟佶急笈疾戢棘殛集嫉楫蒺辑瘠蕺藉籍几己虮挤脊掎戟嵴麂彐计记伎纪妓忌技芰际剂季哜既洎济荠迹继觊偈寂寄悸祭绩蓟暨跽霁鲚稷鲫冀髻骥加夹伽佳茄迦枷浃珈家痂笳袈葭跏嘉镓郏荚恝戛铗蛱颊甲岬胛贾钾假瘕价驾架嫁稼戋奸尖坚歼间肩艰兼监笺菅湔犍缄搛煎缣蒹鲣鹣鞯囝拣枧俭柬茧捡笕减剪检趼睑硷裥锏简谫戬碱翦謇蹇见件建饯剑牮荐贱健涧舰渐谏楗毽溅腱践鉴键僭箭踺江姜将茳浆豇僵缰礓疆讲奖桨蒋耩匠降洚绛酱犟糨艽交郊姣娇浇茭骄胶椒焦蛟跤僬鲛蕉礁鹪角佼侥挢狡绞饺皎矫脚铰搅湫剿敫缴叫峤轿较教窖酵噍徼醮阶疖皆接秸喈嗟揭街卩孑节讦劫杰诘拮洁结桀桔婕捷颉睫截碣竭鲒羯姐解介戒芥届界疥诫借蚧骱巾今斤钅金津矜衿筋襟仅尽卺紧堇谨锦廑馑槿瑾劲妗近进荩晋浸烬赆禁缙靳觐噤京泾经茎荆惊旌菁晶腈睛粳兢精鲸井阱刭肼颈景儆憬警净弪径迳胫痉竞婧竟敬靓靖境獍静镜冂扃炅迥炯窘纠究鸠赳阄啾揪鬏九久灸玖韭酒旧臼咎疚柩桕厩救就舅僦鹫居拘狙苴驹疽掬椐琚趄锔裾雎鞠鞫局菊橘咀沮举矩莒榉榘龃踽巨句讵拒苣具炬钜俱倨剧惧据距犋飓锯窭聚屦踞遽醵娟捐涓鹃镌蠲卷锩倦桊狷绢隽眷鄄噘撅孓决诀抉珏绝觉倔崛掘桷觖厥劂谲獗蕨橛爵镢蹶嚼矍爝攫军君均钧皲菌麇俊郡峻捃浚骏竣咔咖',k='喀卡佧胩开揩锎凯剀垲恺铠慨蒈楷锴忾刊勘龛堪戡坎侃砍莰槛看阚瞰康慷糠扛亢伉抗闶炕钪尻考拷栲烤铐犒靠苛柯珂科轲疴钶棵颏嗑稞窠颗瞌磕蝌髁壳可坷岢渴克刻客恪课氪骒缂溘锞肯垦恳啃裉吭坑铿空崆箜孔倥恐控抠芤眍口叩扣寇筘蔻刳枯哭堀窟骷苦库绔喾裤酷夸侉垮挎胯跨蒯块快侩郐哙狯脍筷宽髋款匡诓哐筐狂诳夼邝圹纩况旷矿贶框眶亏岿悝盔窥奎逵馗喹揆葵暌魁睽蝰夔傀跬匮喟愦愧溃蒉馈篑聩坤昆琨锟髡醌鲲悃捆阃困扩括蛞阔廓',l='垃拉邋旯砬喇剌腊瘌蜡辣啦来崃徕涞莱铼赉睐赖濑癞籁兰岚拦栏婪阑蓝谰澜褴斓篮镧览揽缆榄漤罱懒烂滥啷郎狼廊琅榔稂锒螂朗浪莨阆蒗捞劳牢唠崂痨铹醪老佬姥栳铑涝烙耢酪仂乐叻泐鳓了勒雷嫘缧擂檑镭羸耒诔垒磊蕾儡肋泪类累酹嘞塄棱楞冷愣哩厘狸离骊梨犁喱鹂漓缡蓠蜊嫠璃鲡黎篱罹藜黧蠡礼李里俚娌逦理锂鲤澧醴鳢力历厉立吏丽利励呖坜沥苈例戾枥疠隶俐俪栎疬荔轹郦栗猁砺砾莅莉唳笠粒粝蛎傈痢詈跞雳溧篥俩奁连帘怜涟莲联裢廉鲢濂臁镰蠊敛琏脸裣蔹练炼恋殓链楝潋良凉梁椋粮粱墚两魉亮谅辆晾量踉撩辽疗聊僚寥嘹寮潦獠缭燎鹩钌蓼尥料廖撂镣咧列劣冽洌埒烈捩猎裂趔躐鬣拎邻林临啉淋琳粼嶙遴辚霖瞵磷鳞麟凛廪懔檩吝赁蔺膦躏伶灵囹泠苓柃玲瓴凌铃陵棂绫羚翎聆菱蛉零龄鲮酃岭领令另呤溜熘刘浏流留琉硫旒馏骝榴瘤镏鎏柳绺锍六遛鹨龙咙泷茏栊珑胧砻笼聋隆癃窿陇垄垅拢娄偻喽蒌楼耧蝼髅嵝搂篓陋漏瘘镂噜撸卢庐芦垆泸炉栌胪轳鸬舻颅鲈卤虏掳鲁橹镥陆录赂辂渌逯鹿禄碌路漉戮辘潞璐簏鹭麓露氇驴闾榈吕侣捋旅稆铝屡缕膂褛履律虑率绿氯滤娈孪峦挛栾鸾脔滦銮卵乱掠略锊抡仑伦囵沦纶轮论罗猡脶萝逻椤锣箩骡镙螺倮裸瘰蠃泺洛络荦骆珞落摞漯雒',m='妈麻蟆马犸玛码蚂杩骂吗嘛埋霾买荬劢迈麦卖脉唛颟蛮馒瞒鞔鳗满螨曼谩墁幔慢漫缦蔓熳镘邙忙芒氓盲茫硭莽漭蟒猫毛矛牦茅茆旄锚髦蝥蟊卯峁泖昴铆茂冒贸耄袤帽瑁瞀貌懋么没枚玫眉莓梅媒嵋湄猸楣煤酶镅鹛霉每美浼镁妹昧袂媚寐魅门扪钔闷焖懑们虻萌盟蒙甍瞢朦檬礞艨勐猛锰艋蜢懵蠓孟梦咪眯弥祢迷猕谜醚糜縻麋靡蘼米芈弭敉脒冖糸汨宓泌觅秘密幂谧嘧蜜宀眠绵棉免沔勉娩冕渑湎缅腼眄面喵苗描瞄鹋杪眇秒淼渺缈藐邈妙庙乜咩灭蔑篾蠛民岷苠珉缗皿闵抿泯黾闽悯敏愍鳘名明鸣茗冥铭溟暝瞑螟酩命谬摸谟嫫馍摹模膜麽摩磨嬷蘑魔抹末殁沫茉陌秣莫寞漠蓦貊瘼镆墨默貘耱哞牟侔眸谋蛑缪鍪某毪母亩牡坶姆拇木仫目沐牧苜钼募墓幕睦慕暮穆',n='拿镎哪那呐纳肭娜衲钠捺乃奶艿氖佴奈柰耐萘鼐囡男南难喃楠赧腩蝻囔囊馕曩攮孬呶挠硇铙猱蛲垴恼脑瑙闹淖疒讷呢馁内恁嫩能嗯妮尼伲坭怩泥倪铌猊霓鲵你拟旎昵逆匿溺睨腻拈蔫年鲇鲶黏捻辇撵碾廿念埝娘酿鸟茑袅嬲尿脲捏陧涅聂臬啮嗫镊镍颞蹑孽蘖您宁咛拧狞柠聍甯凝佞泞妞牛忸扭狃纽钮农侬哝浓脓弄耨奴孥驽努弩胬怒女钕恧衄暖疟虐挪傩诺喏搦锘懦糯喔',o='噢哦讴欧殴瓯鸥呕偶耦藕怄沤',p='趴啪葩杷爬琶筢帕怕拍俳徘排牌哌派湃蒎潘攀爿盘磐蹒蟠判拚泮叛盼畔袢襻乓滂彷庞逄旁螃耪胖抛脬刨咆庖狍袍匏跑泡炮疱呸胚醅陪培赔锫裴沛佩帔旆配辔霈喷盆湓怦抨砰烹嘭朋堋彭棚硼蓬鹏澎篷膨蟛捧碰丕批纰邳坯披砒劈噼霹皮陂枇毗疲蚍郫铍陴啤埤琵脾罴蜱貔鼙匹庀疋仳圮痞擗癖屁淠媲睥辟僻甓譬偏犏篇翩骈胼蹁谝片骗剽缥飘螵嫖瓢殍瞟票嘌漂氕撇瞥丿苤姘拼贫嫔频颦品榀牝聘乒俜娉平评凭坪苹屏枰瓶萍鲆钋坡泊泼颇婆鄱皤叵钷笸迫珀破粕魄剖掊裒仆攴攵扑噗匍莆脯菩葡蒲璞濮镤朴圃浦普溥谱氆镨蹼铺瀑曝',q='七沏妻柒凄栖桤戚萋期欹欺嘁漆蹊亓祁齐圻岐芪其奇歧祈俟耆脐颀崎淇畦萁骐骑棋琦琪祺蛴旗綦蜞蕲鳍麒乞企屺岂芑启杞起绮气讫汔迄弃汽泣契砌葺碛槭器憩掐袷葜恰洽髂千仟阡扦芊迁佥岍钎牵悭铅谦愆签骞搴褰前钤虔钱钳乾掮箝潜黔凵浅肷遣谴缱欠芡茜倩堑嵌椠慊歉呛羌戕戗枪腔蜣锖锵镪丬强墙嫱蔷樯抢羟襁炝跄悄硗跷劁敲锹橇缲乔侨荞桥谯憔鞒樵瞧巧愀俏诮峭窍翘撬鞘且切妾怯郄窃挈惬箧锲亲侵钦衾芩芹秦琴禽勤嗪溱噙擒檎螓锓寝吣沁揿青氢轻倾卿圊清蜻鲭情晴氰擎檠黥苘顷请庆箐綮磬罄謦邛穷穹茕筇琼蛩跫銎丘邱秋蚯楸鳅囚犰求虬泅俅酋逑球赇巯遒裘蝤鼽糗区曲岖诎驱屈祛蛆躯蛐趋麴黢劬朐鸲渠蕖磲璩瞿蘧氍癯衢蠼取娶龋去阒觑趣悛圈全权诠泉荃拳辁痊铨筌蜷醛鬈颧犭犬畎绻劝券炔缺阙瘸却悫雀确阕鹊榷逡裙群蚺',r='然髯燃冉苒染禳瓤穰嚷壤攘让娆荛饶桡扰绕惹热人亻仁壬忍荏稔刃认仞任纫妊轫韧饪衽葚扔仍日戎肜狨绒茸荣容嵘溶蓉榕熔蝾融冗柔揉糅蹂鞣肉如茹铷儒嚅孺濡薷襦蠕颥汝乳辱入洳溽缛蓐褥阮朊软蕤蕊芮枘蚋锐瑞睿闰润若偌弱箬仨挲',s='撒洒卅飒脎萨塞腮噻鳃赛三叁毵伞糁馓散桑嗓搡磉颡丧搔骚缫臊鳋扫嫂埽瘙色涩啬铯瑟穑森僧杀沙纱刹砂莎铩痧煞裟鲨啥傻唼厦嗄歃霎筛晒山彡删杉芟姗苫衫钐埏珊舢跚煽潸膻闪陕讪汕疝剡扇善骟鄯缮嬗擅膳赡蟮鳝伤殇商觞墒熵垧晌赏上尚绱裳捎烧梢稍筲艄蛸勺芍苕韶少劭邵绍哨潲奢猞赊畲舌佘蛇舍厍设社射涉赦慑摄滠歙麝谁申伸身呻绅诜娠砷莘深什神沈审哂矧谂婶渖肾甚胂渗慎椹蜃升生声牲笙甥绳省眚圣胜盛剩嵊尸失师虱诗施狮湿蓍酾鲺十饣石时识实拾炻蚀食埘莳鲥史矢豕使始驶屎士氏礻世仕市示式事侍势视试饰室恃拭是柿贳适舐轼逝铈弑谥释嗜筮誓噬螫匙收手守首艏寿受狩兽售授绶瘦扌书殳抒纾叔枢姝倏殊梳淑菽疏舒摅毹输蔬秫孰赎塾熟属暑黍署蜀鼠薯曙术戍束沭述树竖恕庶数腧墅漱澍刷唰耍衰摔甩帅蟀闩拴栓涮双霜孀爽水税睡氵吮顺舜瞬说妁烁朔铄硕搠蒴槊厶纟丝司私咝思鸶斯缌蛳厮锶嘶撕澌死巳四似寺汜兕姒祀泗饲驷笥耜嗣肆忪松凇崧淞菘嵩怂悚耸竦讼宋诵送颂嗖搜溲馊飕锼艘螋叟嗾瞍擞薮嗽苏酥稣俗夙诉肃涑素速宿粟谡嗉塑愫溯僳蔌觫簌狻酸蒜算虽荽眭睢濉绥隋随髓岁祟谇遂碎隧燧穗邃孙狲荪飧损笋隼榫唆娑桫梭睃嗍嗦羧蓑缩所唢索琐锁他它她趿铊',t='塌溻塔獭鳎拓挞闼榻踏蹋遢胎台邰抬苔炱跆鲐薹太汰态肽钛泰酞坍贪摊滩瘫坛昙谈郯覃痰锬谭潭檀忐坦袒钽毯叹炭探碳汤铴耥羰镗唐堂棠塘搪溏瑭樘膛糖螗螳醣帑倘淌傥躺烫趟涛绦掏焘滔韬饕洮逃桃陶啕淘萄鼗讨套忑忒特铽慝疼腾誊滕藤剔梯锑踢荑绨啼提缇鹈题蹄醍体屉剃倜悌涕逖惕替裼嚏天添田恬畋甜填阗忝殄腆舔掭佻挑祧条迢笤龆蜩髫鲦窕眺粜跳帖贴萜铁餮厅汀听烃廷亭庭莛停婷葶蜓霆町挺梃铤艇通嗵仝同佟彤茼桐砼铜童酮僮潼瞳统捅桶筒恸痛偷亠头投骰透凸秃突图徒涂荼途屠酴土吐钍兔堍菟湍团抟疃彖推颓腿退煺蜕褪吞暾屯饨豚臀氽乇托拖脱驮佗陀坨沱沲驼柁砣鸵跎酡橐鼍妥庹椭柝唾箨',w='挖洼娲蛙娃瓦佤袜腽哇歪崴外弯剜湾蜿豌丸纨芄完玩顽烷宛挽婉惋晚绾脘菀琬皖畹碗万腕尢汪亡王网往枉罔惘辋魍妄忘旺望危威偎逶隈葳微煨薇巍囗韦圩围帏沩违闱桅涠唯帷惟维嵬潍伟伪尾纬苇委炜玮洧娓诿萎隗猥痿艉韪鲔卫为未位味畏胃軎尉谓喂渭猬蔚慰魏温瘟文纹玟闻蚊阌雯刎吻紊稳问汶璺翁嗡蓊瓮蕹挝倭涡莴窝蜗我沃肟卧幄握渥硪斡龌乌圬污邬呜巫屋诬钨无毋吴吾芜唔浯梧蜈鼯五午仵伍妩庑忤怃迕武侮捂牾鹉舞兀勿务戊阢坞杌芴物误悟晤焐婺痦骛雾寤鹜鋈夕兮吸汐',x='西希昔析穸郗唏奚息浠牺悉惜欷淅烯硒菥晰犀稀粞翕舾溪皙锡僖熄熙蜥嘻嬉膝樨熹羲螅蟋醯曦鼷习席袭觋媳隰檄洗玺徙铣喜葸屣蓰禧戏系饩矽细阋舄隙禊呷虾瞎匣侠狎峡柙狭硖遐暇瑕辖霞黠下吓夏罅仙先纤氙祆籼莶掀跹酰锨鲜暹闲弦贤咸涎娴舷衔痫鹇嫌冼显险猃蚬筅跣藓燹县岘苋现线限宪陷馅羡献腺霰乡芗相香厢湘缃葙箱襄骧镶详庠祥翔享响饷飨想鲞向巷项象像橡蟓枭哓枵骁宵消绡逍萧硝销潇箫霄魈嚣崤淆小晓筱孝肖哮效校笑啸些楔歇蝎协邪胁挟偕斜谐携勰撷缬鞋写泄泻绁卸屑械亵渫谢榍榭廨懈獬薤邂燮瀣蟹躞心忻芯辛昕欣锌新歆薪馨鑫囟信衅忄星惺猩腥刑行邢饧形陉型荥硎醒擤兴杏姓幸性荇悻凶兄匈芎汹胸雄熊休修咻庥羞鸺貅馐髹朽秀岫绣袖锈嗅溴吁戌盱胥须顼虚嘘墟需徐许诩栩糈醑旭序叙恤洫勖绪续酗婿溆絮煦蓄蓿轩宣谖喧揎萱暄煊儇玄痃悬旋漩璇选癣泫炫绚眩铉渲楦碹镟削靴薛穴学泶踅噱雪鳕血谑勋埙熏獯薰曛醺寻旬巡询峋恂洵浔荀荨循鲟训讯汛迅驯徇逊殉巽蕈丫',y='压押垭鸦桠鸭牙伢岈芽琊蚜崖涯睚衙哑痖雅轧亚讶迓娅砑氩揠呀恹烟胭崦淹焉菸阉阏湮腌鄢嫣讠延闫严妍芫言岩沿炎研盐阎筵蜒颜檐兖奄俨衍偃厣掩眼郾琰罨演魇鼹厌咽彦砚唁宴晏艳验谚堰焰焱雁滟酽谳餍燕赝央泱殃秧鸯鞅扬羊阳杨炀佯疡徉洋烊蛘仰养氧痒怏恙样漾幺夭吆妖腰邀爻尧肴姚轺珧窑谣徭摇遥瑶繇鳐杳咬窈舀药要钥崾鹞曜耀掖椰噎爷耶揶铘也冶野业叶曳页邺夜晔烨液谒腋靥一衤伊衣医依咿猗铱壹揖漪噫黟仪圯夷沂诒宜怡迤饴咦姨贻眙胰痍移遗颐疑嶷彝乙已以钇矣苡舣蚁倚酏椅旖义亿弋刈忆艺议亦屹异佚呓役抑译邑佾峄怿易绎诣驿奕弈疫羿轶悒挹益谊埸翊翌逸意溢缢肄裔瘗蜴毅熠镒劓殪薏翳翼臆癔镱懿因阴姻洇茵荫音殷氤铟喑堙吟垠狺寅淫银鄞夤龈霪廴尹引吲饮蚓隐瘾印茚胤窨应英莺婴瑛嘤撄缨罂樱璎鹦膺鹰迎茔盈荧莹萤营萦楹滢蓥潆蝇嬴赢瀛郢颍颖影瘿映硬媵哟唷佣拥痈邕庸雍墉慵壅镛臃鳙饔喁永甬咏泳俑勇涌恿蛹踊用优忧攸呦幽悠尤由犹邮油疣莜莸铀蚰游鱿猷蝣友有卣酉莠铕牖黝又右幼佑侑囿宥柚诱蚴釉鼬纡迂淤瘀于余妤欤於盂臾鱼俞禺竽舁娱狳谀馀渔萸隅雩嵛愉揄渝腴逾愚榆瑜虞觎窬舆蝓与予伛宇屿羽雨俣禹语圄圉庾瘐窳龉肀玉驭聿芋妪饫育郁昱狱峪浴钰预域欲谕阈喻寓御裕遇鹆愈煜蓣誉毓蜮豫燠鹬鬻鸢冤眢鸳渊箢元员园沅垣爰原圆袁援缘鼋塬源猿辕橼螈远苑怨院垸媛掾瑗愿曰约月刖岳悦钺阅跃粤越樾龠瀹晕氲云匀纭芸昀郧耘筠允狁陨殒孕运郓恽酝愠韫韵熨蕴',z='匝咂拶杂砸咋灾甾哉栽宰崽再在载糌簪咱昝攒趱暂赞錾瓒赃臧驵奘脏葬遭糟凿早枣蚤澡藻灶皂唣造噪燥躁则择泽责迮啧帻笮舴箦赜仄昃贼怎谮增憎缯罾锃甑赠扎吒哳喳揸渣楂齄札闸铡眨砟乍诈咤柞栅炸痄蚱榨斋摘宅窄债砦寨瘵沾毡旃粘詹谵瞻斩展盏崭搌辗占战栈站绽湛蘸张章鄣嫜彰漳獐樟璋蟑仉长涨掌丈仗帐杖胀账障嶂幛瘴钊招昭啁爪找沼召兆诏赵笊棹照罩肇蜇遮折哲辄蛰谪摺磔辙者锗赭褶这柘浙蔗鹧着贞针侦帧浈珍胗桢真砧祯斟甄蓁榛箴臻诊枕轸畛疹缜稹圳阵鸩振朕赈镇震争征怔峥挣狰钲睁铮筝蒸拯整正证诤郑政症之支卮汁芝吱枝知织肢栀祗胝脂蜘执侄直值埴职植殖絷跖摭踯夂止只旨址纸芷祉咫指枳轵趾黹酯徵至志忮豸制帙帜治炙质郅峙栉陟挚桎秩致贽轾掷痔窒鸷彘智滞痣蛭骘稚置雉膣觯踬中忠终盅钟舯衷锺螽肿种冢踵仲众重州舟诌周洲粥妯轴碡肘帚纣咒宙绉昼胄荮皱酎骤籀朱侏诛邾洙茱株珠诸猪铢蛛槠潴橥竹竺烛逐舳瘃躅丶主拄渚煮嘱麈瞩伫住助苎杼注贮驻柱炷祝疰著蛀筑铸箸翥抓拽专砖颛转啭赚撰篆馔妆庄桩装壮状撞隹追骓椎锥坠缀惴缒赘肫窀谆准拙倬捉桌涿灼卓茁斫浊浞诼酌啄禚擢濯镯孜兹咨姿赀资淄缁谘孳嵫滋粢辎觜趑锱龇髭鲻子仔姊秭籽耔笫梓紫滓訾字自恣渍眦宗综棕腙踪鬃总偬纵粽邹驺诹陬鄹鲰走奏揍楱租菹足卒族镞诅阻组俎祖钻躜缵纂攥嘴最罪蕞醉尊遵樽鳟撙嘬昨琢左佐作坐阼怍祚胙唑座做酢'}) do\n                local i=0\n                for _,cp in utf8.codes(bucket) do\n                    i=i+1\n                    chars[cp]=initial..string.format('%04d',i)\n                end\n            end\n        end\n        local parts={}\n        for _,v in utf8.codes(s:lower()) do\n            if chars[v] then parts[#parts+1]=chars[v]\n            elseif v>127 or (v>=48 and v<=57) or (v>=97 and v<=122) then parts[#parts+1]=utf8.char(v) end\n        end\n        return table.concat(parts)\n    end\n    function T.sort_jokers(records)\n        for _,v in ipairs(records) do v.az=az(v.name);v.level=rarity(v) end\n        table.sort(records,function(a,b)\n            if a.level~=b.level then return a.level<b.level end\n            if a.az~=b.az then return a.az<b.az end\n            return a.key<b.key\n        end)\n    end\n    local function txt(s,sz,col) return text(s,sz or .31,col or G.C.WHITE) end\n    local function btn(id,label,v,w,col,h,sc,fn)\n        return button(id,label,fn or 'pt_command',v,w,true,col or G.C.L_BLACK,sc or .32,h or .65)\n    end\n    local function page(nodes,w,h)\n        local v=panel(nodes,w)\n        v.config.minh=h or 9.37\n        return v\n    end\n    local function line(s,h,sz,col)\n        local r=row({txt(s,sz,col)},h or .56,.02); r.config.maxw=6.08;return r\n    end\n    local function count(set)\n        local i=0;for _ in pairs(set) do i=i+1 end;return i\n    end\n    local function selected(set)\n        local a={}\n        for k in pairs(set) do a[#a+1]=k end\n        return a\n    end\n    local function reset()\n        P.key=nil;P.item=nil;P.deck={};P.odds={};P.del=nil;P.held=nil;P.rank=nil\n    end\n    local function changeTab(tab)\n        reset();reset_filter();SP.tab=tab;SP.voucher_msg='';update()\n    end\n    local open,exit=F.open_spawner,nil\n    local function onClose(...)\n        local was=active()\n        local result=exit(...)\n        if was then\n            reset()\n            if P.changed and G.STAGE==G.STAGES.RUN and not G.OVERLAY_MENU then\n                P.changed=false\n                if G.STATE==G.STATES.SELECTING_HAND or G.STATE==G.STATES.SHOP or G.STATE==G.STATES.BLIND_SELECT then\n                    save_run()\n                    if G.FILE_HANDLER then G.FILE_HANDLER.force=true end\n                end\n            end\n        end\n        return result\n    end\n    F.open_spawner=function(...)\n        if not G.OVERLAY_MENU then\n            -- The original callbacks are registered after UI_definitions.\n            if not exit then exit=F.exit_overlay_menu;F.exit_overlay_menu=onClose end\n            reset()\n            if P.run~=G.GAME then\n                P.run=G.GAME;P.changed=false;SP.tab='Joker';reset_filter()\n            end\n        end\n        return open(...)\n    end\n    local function changed(note)\n        P.changed=true\n        update(note or '已更新')\n    end\n    local function toggle(set,k) set[k]=not set[k] or nil end\n    local function symbol(n) return n==0 and '×1' or n>0 and '×'..(n+1) or '÷'..(1-n) end\n    local function suit(k)\n        for _,s in ipairs(SP.suits) do if s.key==k then return s end end\n        return SP.suits[1]\n    end\n    local function opt(list,k)\n        for _,v in ipairs(list) do if v.key==k then return v.label end end\n        return ''\n    end\n    local function centered_sprite(atlas,pos,height,paper)\n        if not atlas or not pos then return txt('?',.55) end\n        local ratio=atlas.px/atlas.py\n        local sp=Sprite(0,0,height*ratio,height,atlas,pos)\n        if paper then\n            local spriteDraw=sp.draw\n            sp.draw=function(self,...)\n                local lg=love.graphics\n                prep_draw(self,1)\n                lg.setColor(1,0.99,0.96,1)\n                lg.rectangle('fill',0,0,self.VT.w,self.VT.h,.1,.1)\n                lg.pop()\n                return spriteDraw(self,...)\n            end\n        end\n        for _,kind in ipairs({'click','drag','hover','collide'}) do sp.states[kind].can=false end\n        return {n=G.UIT.O,config={object=sp}}\n    end\n    local function cell(i,v)\n        local deck=SP.tab=='Deck'\n        local poker=SP.tab=='Playing'\n        local odds=SP.tab=='Odds'\n        local held=SP.tab=='Manage'\n        local item=held and v.item or v\n        local obj=deck and v or held and v.card\n        local on=deck and P.deck[v] or odds and P.odds[v.key] or held and P.held==v.card or poker and P.rank==v.rank\n            or (not deck and not odds and not held and not poker and P.key==v.key)\n        local label,col,atlas,pos\n        if deck or poker then\n            local base=deck and v.base or G.P_CARDS[suit(SP.suit).prefix..'_'..v.rank]\n            local f=deck and v.children and v.children.front\n            atlas=f and f.atlas or G.ASSET_ATLAS[G.SETTINGS.colourblind_option and 'cards_2' or 'cards_1']\n            pos=f and f.sprite_pos or base.pos\n            local special=deck and v.config.center\n            if special and special.key=='m_stone' then\n                atlas=v.children.center.atlas;pos=v.children.center.sprite_pos\n            end\n            local mark=special and special.key~='c_base' and title(special,special.key) or ''\n            if deck and v.seal then mark=mark..'封' end\n            if deck and v.edition then mark=mark..'版' end\n            label=deck and (mark~='' and mark or (v.area==G.hand and '手牌' or v.area==G.discard and '弃牌' or '牌库')) or v.name\n            col=deck and v.area==G.hand and G.C.MONEY or G.C.WHITE\n        else\n            local c=item.center\n            atlas=G.ASSET_ATLAS[c.atlas or item.set] or G.ASSET_ATLAS.Joker\n            pos=c.pos;label=item.name\n            col=item.level and G.C.RARITY[item.level] or G.C.WHITE\n            if held then label=item.name end\n        end\n        local colour=on and G.C.BLUE or G.C.L_BLACK\n        if odds then\n            local en,w=T.odds_get(v.key)\n            if not en then colour=on and G.C.BLUE or G.C.BLACK; label='关 '..label;col=G.C.RED\n            elseif w~=0 then label=symbol(w)..' '..label;col=G.C.MONEY end\n        elseif SP.tab=='Voucher' and G.GAME.used_vouchers[v.key] then colour=on and G.C.BLUE or G.C.GREEN end\n        local h=math.min(2.08,1.81*(atlas and atlas.py/atlas.px or 1))\n        local name=crop(label or '?',7)\n        local caption=row({txt(name,utf8.len(name)>6 and .207 or utf8.len(name)>4 and .245 or .285,\n            on and G.C.WHITE or col and mix_colours(col,G.C.WHITE,.48) or G.C.WHITE)},.36,.002)\n        caption.config.maxw=1.88\n        return {n=G.UIT.C,config={id='pt_card_'..i,button='pt_select',choice_id=i,align='cm',minw=1.94,minh=2.54,\n           padding=.022,r=.095,colour=colour,hover=true,outline=on and .055 or nil,outline_colour=G.C.MONEY},nodes={\n            row({centered_sprite(atlas,pos,h,deck or poker)},2.08,.002),caption}}\n    end\n    local function list()\n        if SP.tab=='Deck' then return T.deck_cards() end\n        if SP.tab=='Playing' then\n            local a={}\n            for _,v in ipairs(SP.ranks) do a[#a+1]={rank=v.key,name=suit(SP.suit).label..v.label} end\n            return a\n        end\n        if SP.tab=='Manage' then\n            local a={}\n            for i,c in ipairs(G.jokers.cards) do\n                local center=c.config.center\n                a[i]={item={name=title(center,center.key),key=center.key,center=center,set='Joker',level=tonumber(center.rarity)},card=c}\n            end\n            table.sort(a,function(x,y)\n                if rarity(x.item)~=rarity(y.item) then return rarity(x.item)<rarity(y.item) end\n                return az(x.item.name)<az(y.item.name)\n            end)\n            return a\n        end\n        return spawner_card_list(SP.tab=='Odds' and 'Joker' or SP.tab)\n    end\n    local function gallery()\n        local cards=list()\n        local groups=state.browse_groups\n        local source=groups and state.groups or cards\n        local cols,rows=groups and 4 or 7,groups and 6 or 3\n        local total=#source\n        SP.pages=math.max(1,math.ceil(total/(cols*rows)))\n        SP.page=math.max(1,math.min(SP.page,SP.pages))\n        local ll={}\n        local library=SP.tab=='Joker' or SP.tab=='Odds' or SP.tab=='Consumable'\n        if library then\n            local q=field('spb_query','search_label',4.42)\n            q.config.minh=.64\n            ll[1]=row({q,btn('spb_find','搜索',nil,1.45,G.C.BLUE,nil,nil,'spb_find'),\n                btn('spb_clear','重置',nil,1.35,nil,nil,nil,'spb_clear'),\n                btn('spb_all','全部','all',1.24,state.source=='all' and G.C.BLUE,nil,nil,'spb_source'),\n                btn('spb_base','原版','base',1.24,state.source=='base' and G.C.BLUE,nil,nil,'spb_source'),\n                btn('spb_mod','模组','mod',1.24,state.source=='mod' and G.C.BLUE,nil,nil,'spb_source'),\n                btn('spb_groups',groups and '返回' or state.group~='' and crop(state.group,7) or '分类',nil,2.6,G.C.PURPLE,nil,.284,'spb_groups')},.72,.027)\n        elseif SP.tab=='Playing' then\n            local bar={}\n            for _,s in ipairs(SP.suits) do bar[#bar+1]=btn('pt_suit_'..s.key,s.label,'suit:'..s.key,3.32,SP.suit==s.key and G.C.BLUE) end\n            ll[1]=row(bar,.72)\n        else\n            local label=SP.tab=='Deck' and '整副牌组' or SP.tab=='Manage' and '已持有的小丑牌' or '优惠券'\n            ll[1]=row({txt(label..'   '..#cards..' 张',.37)},.72)\n        end\n        P.visible={}\n        for rr=1,rows do\n            local grid={}\n            for cc=1,cols do\n                local i=(rr-1)*cols+cc\n                local val=source[(SP.page-1)*cols*rows+i]\n                if val and groups then\n                    grid[cc]=btn('pt_group_'..i,val=='' and '全部分类' or crop(val,10),val,3.4,state.group==val and G.C.BLUE,1.21,.27,'spb_group')\n                elseif val then\n                    P.visible[i]=val;grid[cc]=cell(i,val)\n                else\n                    grid[cc]={n=G.UIT.C,config={align='cm',minw=groups and 3.46 or 1.984,minh=groups and 1.27 or 2.584},nodes={}}\n                end\n            end\n            if total==0 and rr==2 then ll[#ll+1]=row({txt(library and '没有匹配的牌，请重置筛选' or '暂无卡牌',.38)},2.584)\n            else ll[#ll+1]=row(grid,nil,.013) end\n        end\n        local center='第 '..SP.page..' / '..SP.pages..' 页   ·   '..total..(groups and ' 组' or ' 张')\n        ll[#ll+1]=row({btn('pt_prev','上一页','prev',2.35,SP.page>1 and G.C.BLUE),\n            {n=G.UIT.C,config={minw=6.5,align='cm'},nodes={txt(center,.305)}},\n            btn('pt_next','下一页','next',2.35,SP.page<SP.pages and G.C.BLUE),\n            btn('pt_close','关闭','close',2.05,G.C.RED)},.73)\n        return page(ll,14.55)\n    end\n\n    local function desc(v)\n        local ok,desc=pcall(function()\n            local probe=spawner_probe()\n            probe:set_ability(v.center,nil,nil)\n            local aut=probe:generate_UIBox_ability_table()\n            if not aut or not aut.main or not aut.main[1] then return end\n            local block=desc_from_rows(aut.main,false,5.8)\n            block.config.maxh=2.64\n            block.config.maxw=6.02\n            return block\n        end)\n        if ok and desc then return desc end\n        return line(v.group or v.set,.75,.31,G.C.UI.TEXT_LIGHT)\n    end\n    local function optionRow(nodes,list,prefix,current,cols,handler)\n        local items={}\n        for i,v in ipairs(list) do\n            local k=v.key or 'plain'\n            items[#items+1]=btn('pt_'..prefix..k,v.label,prefix..':'..k,5.92/cols-.105,\n               (handler and handler(v) or not handler and v.key==current) and G.C.BLUE,.6,cols>4 and .267 or .31)\n            if i%cols==0 or i==#list then nodes[#nodes+1]=row(items,nil,.022);items={} end\n        end\n    end\n    local function hint(rows,tip)\n        rows[#rows+1]=line(state.notice~='' and crop(state.notice,19) or tip,.59,.29,\n            state.notice~='' and G.C.MONEY or G.C.UI.TEXT_LIGHT)\n    end\n    local function money(rows)\n        rows[#rows+1]=line('金币    $'..number_format(G.GAME.dollars),.78,.4,G.C.MONEY)\n        local q=field('spb_amount','money_label',3.67);q.config.minh=.73\n        rows[#rows+1]=row({q,btn('spb_add_money','增加',nil,2.03,G.C.GREEN,.73,.36,'spb_add_money')})\n        local opts={}\n        for _,n in ipairs({100,500,1000}) do\n            opts[#opts+1]=btn('spb_sum_'..n,'$'..n,n,1.85,state.amount==tostring(n) and G.C.BLUE,.62,.3,'spb_preset')\n        end\n        rows[#rows+1]=row(opts)\n    end\n    local function header(rows,v)\n        local label=v.name\n        rows[#rows+1]=line(crop(label,18),.69,.4,G.C.WHITE)\n        local r=v.level or tonumber(v.center.rarity)\n        rows[#rows+1]=line((r and ((levels[r] or '特殊')..'  ·  ') or '')..(v.group or v.set),.5,.29,G.C.MONEY)\n        rows[#rows+1]=row({{n=G.UIT.C,config={align='cm',minh=2.62,minw=6.04,maxw=6.04,maxh=2.66},nodes={desc(v)}}},nil,.01)\n    end\n    local function confirm(rows,caption)\n        if P.item or P.rank then\n            if SP.tab=='Consumable' or SP.tab=='Voucher' then\n                rows[#rows+1]=row({},2.88,.005)\n            elseif SP.tab=='Playing' then rows[#rows+1]=row({},.65,.005) end\n            rows[#rows+1]=row({btn('pt_add',caption or '添加','add',5.87,G.C.GREEN,.91,.43)})\n        end\n    end\n    local function editOdds(rows)\n        local n=count(P.odds)\n        local en,w=true,0\n        local v=P.item\n        if v and n==1 then\n            header(rows,v)\n        else\n            rows[#rows+1]=line('小丑牌管理',.9,.44)\n            rows[#rows+1]=line('已选择  '..n..'  张',.76,.39,G.C.MONEY)\n            rows[#rows+1]=line('同稀有度内按原权重调整',.72,.295)\n            rows[#rows+1]=line('影响本局后续随机抽取',.66,.30)\n            rows[#rows+1]=line('不移除持有的牌',.67,.30)\n        end\n        local first,me,mw=true,false,false\n        for k in pairs(P.odds) do\n            local a,b=T.odds_get(k)\n            if first then en,w,first=a,b,false else me=me or a~=en;mw=mw or b~=w end\n        end\n        rows[#rows+1]=row({btn('pt_on','开启','on',2.86,n>0 and not me and en and G.C.GREEN,.76,.35),\n            btn('pt_off','关闭','off',2.86,n>0 and not me and not en and G.C.RED,.76,.35)})\n        rows[#rows+1]=line('出现权重   '..(n==0 and '未选择' or mw and '多种' or symbol(w)),.58,.32,G.C.MONEY)\n        local function choices(from,to)\n            local b={}\n            for k=from,to do\n                b[#b+1]=btn('pt_weight_'..k,k==0 and '原值' or symbol(k),'weight:'..k,\n                    from<0 and 1.39 or 1.86,n>0 and not mw and w==k and G.C.BLUE,.67,.325)\n            end\n            rows[#rows+1]=row(b,nil,.026)\n        end\n        choices(-3,0);choices(1,3)\n        rows[#rows+1]=row({btn('pt_clear','取消选择','clear',2.85),btn('pt_reset','恢复默认','default',2.85,G.C.PURPLE)})\n        hint(rows,'同档归一 · 仅影响新抽取')\n    end\n    local function editDeck(rows)\n        rows[#rows+1]=line('卡组管理',.85,.44)\n        rows[#rows+1]=line('已选 '..count(P.deck)..' 张  /  共 '..#G.playing_cards..' 张',.76,.36,G.C.MONEY)\n        rows[#rows+1]=row({btn('pt_all','选择本页','all',2.84,G.C.BLUE,.71),btn('pt_clear','取消选择','clear',2.84,nil,.71)})\n        rows[#rows+1]=line('每张选中的牌',.67,.32)\n        rows[#rows+1]=row({btn('pt_copy','增加一张','copy',2.84,G.C.GREEN,.84,.35),\n            btn('pt_remove',P.del and '确认移除' or '减少一张','remove',2.84,G.C.RED,.84,.35)})\n        rows[#rows+1]=line('改为指定花色',.72,.33)\n        for i=1,4,2 do\n            local b={}\n            for j=i,i+1 do\n                local k=SP.suits[j]\n                b[#b+1]=btn('pt_to_'..k.key,k.label,'to:'..k.key,2.84,G.C.SUITS[k.key],.88,.365)\n            end\n            rows[#rows+1]=row(b)\n        end\n        rows[#rows+1]=line('新增的牌放到牌库底部',.74,.29)\n        hint(rows,'点牌选择，再点取消')\n    end\n    local function rightSide()\n        local rows={}\n        local v=P.item\n        if SP.tab=='Odds' then editOdds(rows)\n        elseif SP.tab=='Deck' then editDeck(rows)\n        elseif SP.tab=='Playing' then\n            rows[1]=line(P.rank and (suit(SP.suit).label..opt(SP.ranks,P.rank)) or '添加扑克牌',.72,.44)\n            rows[2]=line('强化',.51,.32,G.C.MONEY)\n            optionRow(rows,SP.enhancements,'enh',SP.enh,3)\n            rows[#rows+1]=line('蜡封',.55,.32,G.C.MONEY)\n            optionRow(rows,SP.seals,'seal',SP.seal,5)\n            rows[#rows+1]=line('版本',.55,.32,G.C.MONEY)\n            optionRow(rows,SP.editions,'ed',SP.edition,5)\n            hint(rows,P.rank and ('强化 '..opt(SP.enhancements,SP.enh)..'  ·  蜡封 '..opt(SP.seals,SP.seal)) or '先选择左侧的牌')\n            confirm(rows)\n        elseif SP.tab=='Manage' then\n            if v and P.held then\n                header(rows,v)\n                for _,st in ipairs(SP.sticker_defs) do\n                    local on=spawner_has_sticker(P.held,st.key)\n                    rows[#rows+1]=row({btn('pt_toggle_'..st.key,st.label..(on and '   开' or '   关'),'sticker:'..st.key,5.78,on and G.C.RED,.87,.36)})\n                end\n                hint(rows,'直接修改持有的牌')\n            else rows[1]=line('选择要调整贴纸的小丑牌',1.5,.32);money(rows) end\n        elseif SP.tab=='Voucher' then\n            if v then\n                header(rows,v)\n                hint(rows,'优惠券按原有前置要求开启')\n                confirm(rows,G.GAME.used_vouchers[P.key] and '停用优惠券' or '添加优惠券')\n            else rows[1]=line('点选查看优惠券',.94,.38);money(rows) end\n        else\n            if v then header(rows,v)\n            else\n                rows[1]=line(SP.tab=='Joker' and '小丑牌' or '消耗牌',.95,.46)\n                rows[2]=line('点牌看介绍，确认后添加',.7,.31)\n                rows[3]=line(SP.tab=='Joker' and '稀有度升序  ·  名称 A–Z' or '可搜索名称或模组',.56,.30,G.C.MONEY)\n                money(rows)\n            end\n            if SP.tab=='Joker' then\n                local ed={}\n                local start=(state.page-1)*10+1\n                for i=start,math.min(start+9,#SP.editions) do ed[#ed+1]=SP.editions[i] end\n                local top={txt('版本与贴纸',.315)}\n                if state.ed_pages>1 then top[2]=btn('spb_editions','更多',nil,1.55,G.C.PURPLE,.5,.27,'spb_editions') end\n                rows[#rows+1]=row(top,.55)\n                optionRow(rows,ed,'ed',SP.edition,5)\n                optionRow(rows,SP.sticker_defs,'mark',nil,3,function(a) return SP.stickers[a.key] end)\n            end\n            hint(rows,'本局生效')\n            confirm(rows)\n        end\n        return page(rows,6.34)\n    end\n    local limits={{'hand','手牌上限'},{'hands','出牌次数'},{'discards','弃牌次数'},{'joker','小丑牌槽位'},{'shop','商店牌位'},{'packs','商店卡包数'}}\n    local function settings()\n        local ll={row({txt('数量调整',.43),txt('   /   本局',.335,G.C.MONEY)},.84)}\n        for _,entry in ipairs(limits) do\n            local id,label=entry[1],entry[2]\n            local n,lo,hi=T.limit_get(id)\n            local function block(w,s,col,sz)\n                return {n=G.UIT.C,config={align='cm',minw=w},nodes={txt(s,sz or .36,col)}}\n            end\n            ll[#ll+1]=row({block(4.3,label),btn('pt_minus_'..id,'–','minus:'..id,1.85,n>lo and G.C.RED,.84,.48),\n                block(2.1,tostring(n),G.C.MONEY,.48),btn('pt_plus_'..id,'+','plus:'..id,1.85,n<hi and G.C.BLUE,.84,.46),\n                block(2.6,lo..' – '..hi,G.C.UI.TEXT_LIGHT,.28)},1.15)\n        end\n        ll[#ll+1]=row({btn('pt_close','关闭','close',4.33,G.C.RED,.76,.36)})\n        local opts={}\n        money(opts)\n        opts[#opts+1]=line('出牌与弃牌次数',.82,.36,G.C.MONEY)\n        opts[#opts+1]=line(G.STATE==G.STATES.SELECTING_HAND and '调整本轮剩余次数' or '调整下一个盲注',.63,.31)\n        opts[#opts+1]=line('商店卡包数',.78,.36,G.C.MONEY)\n        opts[#opts+1]=line('每次进店摆出的卡包数量',.6,.29)\n        opts[#opts+1]=line('包内牌数不变',.58,.3)\n        hint(opts,'点加减调整')\n        return page(ll,14.55),page(opts,6.34)\n    end\n\n    local function syncOdds()\n        P.item=nil\n        if count(P.odds)==1 then\n            local k=next(P.odds)\n            for _,v in ipairs(state.cards.Joker) do if v.key==k then P.item=v;break end end\n        end\n    end\n    F.pt_select=function(e)\n        if not active() then return end\n        local v=P.visible[e.config.choice_id]\n        if not v then return end\n        P.del=nil\n        if SP.tab=='Deck' then toggle(P.deck,v)\n        elseif SP.tab=='Odds' then toggle(P.odds,v.key);syncOdds()\n        elseif SP.tab=='Playing' then\n            if P.rank==v.rank then P.rank=nil else P.rank=v.rank end\n        elseif SP.tab=='Manage' then\n            if P.held==v.card then P.held=nil;P.item=nil else P.held=v.card;P.item=v.item end\n        elseif P.key==v.key then P.key=nil;P.item=nil\n        else P.key=v.key;P.item=v end\n        update()\n    end\n    local function applyOdds(cmd,arg)\n        if not next(P.odds) then return update('先选择要调整的小丑牌') end\n        for k in pairs(P.odds) do\n            local on,w=T.odds_get(k)\n            if cmd=='weight' then w=tonumber(arg)\n            elseif cmd=='default' then on,w=true,0\n            else on=cmd=='on' end\n            local ok,msg=T.odds_set(k,on,w)\n            if not ok then return update(msg) end\n        end\n        changed('已更新 '..count(P.odds)..' 张')\n    end\n    local function insert()\n        if SP.tab=='Playing' and P.rank then\n            local n=#G.playing_cards\n            -- A cold Continue may restore the cards without restoring the counter.\n            local high=math.max(n,tonumber(G.playing_card) or 0)\n            for _,owned in ipairs(G.playing_cards) do\n                high=math.max(high,tonumber(owned.playing_card) or 0)\n            end\n            G.playing_card=high\n            spawner_add_playing(suit(SP.suit).prefix,P.rank)\n            local c=G.playing_cards[n+1]\n            if not c then return update('未能加入牌库') end\n            if c.params then c.params.playing_card=c.playing_card end\n            c.created_on_pause=nil\n            if SP.edition then c:set_edition({[SP.edition]=true},true,true) end\n            return changed('已添加 '..suit(SP.suit).label..opt(SP.ranks,P.rank))\n        end\n        if not (P.key and P.item and P.key==P.item.key and G.P_CENTERS[P.key]) then return end\n        if SP.tab=='Voucher' then\n            local ok,msg=voucher_toggle(P.key,not G.GAME.used_vouchers[P.key])\n            if not ok then return update(msg or '请先满足开启条件') end\n            return changed(msg or '已更新优惠券')\n        end\n        if SP.tab~='Joker' and SP.tab~='Consumable' then return end\n        local area=SP.tab=='Joker' and G.jokers or G.consumeables\n        local n=#area.cards\n        -- A newly added card belongs to the run. Its controls and effects\n        -- must not inherit the modal pause flag or lock the trainer.\n        local paused,edition=G.SETTINGS.paused,SP.edition\n        G.SETTINGS.paused=false\n        SP.edition=false\n        local ok,err=pcall(function()\n            F.spawner_pick({config={card_key=P.key}})\n            local c=area.cards[n+1]\n            if c and SP.tab=='Joker' and edition then c:set_edition({[edition]=true},true,true) end\n        end)\n        SP.edition=edition\n        G.SETTINGS.paused=paused\n        if not ok then return update('添加未完成，请检查所选版本') end\n        if #area.cards<=n then return update('没有添加，请检查牌库') end\n        return changed('已添加 '..crop(P.item.name,10))\n    end\n    F.pt_command=function(e)\n        if not active() or G.STAGE~=G.STAGES.RUN then return end\n        local v=e.config.choice_id\n        local k,arg=v:match('^([^:]+):(.+)$')\n        if v~='remove' then P.del=nil end\n        if k=='tab' then return changeTab(arg)\n        elseif v=='close' then return F.spawner_close()\n        elseif v=='prev' or v=='next' then\n            SP.page=math.max(1,math.min(SP.pages,SP.page+(v=='next' and 1 or -1)))\n            if SP.tab~='Deck' and SP.tab~='Odds' then reset() end\n        elseif v=='add' then return insert()\n        elseif k=='minus' or k=='plus' then\n            local ok,msg=T.limit_change(arg,k=='minus' and -1 or 1)\n            if ok then return changed(msg) else return update(msg) end\n        elseif k=='weight' or v=='on' or v=='off' or v=='default' then return applyOdds(k or v,arg)\n        elseif v=='clear' then reset()\n        elseif v=='all' then for _,c in pairs(P.visible) do P.deck[c]=true end\n        elseif k=='sticker' and P.held then\n            local ok=spawner_set_sticker(P.held,arg,not spawner_has_sticker(P.held,arg))\n            if ok then return changed('已更新贴纸') end\n            return update('无法应用这张贴纸')\n        elseif v=='copy' or v=='remove' or k=='to' then\n            if not next(P.deck) then return update('请先选牌') end\n            if v=='remove' and not P.del then P.del=true;return update('再点确认，移除所选牌') end\n            P.del=nil\n            local cards={}\n            for _,c in ipairs(T.deck_cards()) do if P.deck[c] then cards[#cards+1]=c end end\n            if #cards~=count(P.deck) then reset();return update('牌组已变化，请重新选牌') end\n            local ok,msg=T.deck_change(cards,k=='to' and arg or v=='copy' and 'add' or 'remove')\n            if ok then reset();return changed(msg) end\n            return update(msg)\n        elseif k=='ed' then SP.edition=arg~='plain' and arg or false\n        elseif k=='mark' then return F['spawner_stick_'..arg]()\n        elseif k=='suit' then SP.suit=arg\n        elseif k=='enh' then SP.enh=arg\n        elseif k=='seal' then SP.seal=arg end\n        update()\n    end\n    local cash=F.spb_add_money\n    F.spb_add_money=function(...)\n        local before=G.GAME.dollars\n        cash(...)\n        if before~=G.GAME.dollars then P.changed=true end\n    end\n    local filterCallbacks={'spb_find','spb_clear','spb_source','spb_groups','spb_group'}\n    for _,f in ipairs(filterCallbacks) do\n        local cb=F[f]\n        F[f]=function(...) if SP.tab~='Odds' then reset() end;return cb(...) end\n    end\n    spawner_body_def=function()\n        release();display_input()\n        state.status=state.notice\n        if SP.tab~='Odds' and P.item and P.filter~=state.filter then reset() end\n        P.filter=state.filter\n        local top={}\n        for i,v in ipairs(tabs) do\n            top[i]=btn('spawner_tab_'..v[1],v[2],'tab:'..v[1],v[3],SP.tab==v[1] and G.C.BLUE,.77,.355)\n        end\n        local a,b\n        if SP.tab=='Limits' then a,b=settings() else a=gallery();b=rightSide() end\n        return {n=G.UIT.C,config={align='cm',padding=.032,colour=G.C.L_BLACK,r=.13},nodes={\n            row(top,.84,.038),row({a,b},nil,.058)}}\n    end\n    SP.run_speed=nil\n    F.spb_speed=nil\nend\ninstallTableTools()\n\nend\n");
       }
       edit(/function create_option_cycle\(args\)/g,`$&
  if args and args.opt_callback=='change_gamespeed' then
    args.options={0.5,1,2,4,8,16,32,64,128}
    args.current_option=2
    for i,value in ipairs(args.options) do
      if value==G.SETTINGS.GAMESPEED then args.current_option=i;break end
    end
  end`);
       break;
    case 'functions/button_callbacks.lua':
       edit(/G\.SETTINGS\.GAMESPEED = args\.to_val/g,`$&
  if G.SPAWNER then G.SPAWNER.run_speed=nil end
  G:save_settings()
  if G.FILE_HANDLER then G.FILE_HANDLER.force=true end`);
       break;
    case 'functions/common_events.lua':
       // Restore impacts once for profiles silenced by the old mobile build.
       // A later choice of zero, or the accessibility option, stays in force.
       edit(/function update_canvas_juice\(dt\)/g,`$&
    local options=G.SETTINGS
    if not options.pocket_motion_v2 then
        if not options.reduced_motion and (type(options.screenshake)~="number"
           or (options.pocket_quiet_v1 and options.screenshake==0)) then
            options.screenshake=30
        end
        options.pocket_motion_v2=true
    end
    G.ROOM.jiggle=math.max(0,math.min(2.5,G.ROOM.jiggle or 0))`);
       // In the low range, ease all the way back to a stationary table
       // between impacts. Higher settings retain the native continuous sway.
       edit(/if shake_amt < 0\.05 then shake_amt = 0 end/g,`if options.screenshake<=30 then
        shake_amt=shake_amt*math.min(1,G.ROOM.jiggle*4)
    end
    $&`);
       break;
    case 'functions/misc_functions.lua':
       // prep_draw has its own transform stack. Limit the extra motion to
       // the card sprites, leaving labels, controls and the table stationary.
       edit(/function prep_draw\(moveable, scale, rotate, offset\)/g,cardPulse+'$&');
       edit(/love\.graphics\.scale\(G\.TILESCALE\*G\.TILESIZE\)/g,`$&
    local owner=moveable.role and moveable.role.draw_major
    local kick=owner and pocketKicks[owner]
    if kick then pocketDrawKick(owner,kick) end`);
       break;
    case 'cardarea.lua':
       // Native per-card motion uses real time, independently of game speed.
       // About a pixel of travel on a phone. Keep the fan and drag logic.
       edit(/0\.02\*math\.sin\(2\*G\.TIMERS\.REAL\+card\.T\.x/g,
         '0.029*math.sin(2.7*G.TIMERS.REAL+card.T.x',5);
       edit(/0\.03\*math\.sin\(0\.666\*G\.TIMERS\.REAL\+card\.T\.x/g,
         '0.047*math.sin(2.05*G.TIMERS.REAL+card.T.x',4);
       edit(/15\*G\.real_dt/g,'math.min(1,15*G.real_dt)',2);
       break;
    case 'card.lua':
    case 'Mods/smods-26.1223.0/src/card_draw.lua':
       // Apply the same gentle tilt with and without Steamodded.
       edit(/local tilt_factor = 0\.3\b/g,'local tilt_factor = G.SETTINGS.reduced_motion and 0 or 0.16');
       if(name==='card.lua'){
          edit(/function Card:highlight\(is_higlighted\)/g,`$&
    if is_higlighted and not self.highlighted then __pocketKick(self,0.82) end`);
          edit(/function Card:set_card_area\(area\)\s+self\.area = area/g,`$&
    if area and area==G.play then __pocketKick(self,0.88) end`);
          edit(/function Card:juice_up\(scale, rot_amount\)/g,`$&
    if not scale or scale>=0.1 then __pocketKick(self,1) end`);
          break;
       }
       if(highFrame){
          edit(/^function Card:draw\(layer\)/gm,`local pocketCheck = SMODS.DrawStep.check_conditions
local pocketDrawFrame, pocketSteps, pocketKeys, pocketCount, pocketOnlyShadow
local function pocketShadowOnly()
    local frame = G.FRAMES and G.FRAMES.DRAW
    if not frame then return nil end
    local keys, steps = SMODS.DrawStep.obj_buffer, SMODS.DrawSteps
    if frame ~= pocketDrawFrame or keys ~= pocketKeys or steps ~= pocketSteps or #keys ~= pocketCount then
        pocketDrawFrame, pocketKeys, pocketSteps, pocketCount = frame, keys, steps, #keys
        pocketOnlyShadow = nil
        -- Inspect the live registry once each draw. Any additional shadow
        -- pass or custom condition checker keeps the original ordered loop.
        for _, key in ipairs(keys) do
            local step = steps[key]
            if step.check_conditions ~= pocketCheck then
                pocketOnlyShadow = nil
                break
            end
            if step.layers.shadow then
                if pocketOnlyShadow then
                    pocketOnlyShadow = nil
                    break
                end
                pocketOnlyShadow = step
            end
        end
    end
    return pocketOnlyShadow
end
$&`);
          edit(/^    for _, k in ipairs\(SMODS\.DrawStep\.obj_buffer\) do/gm,`    if layer == "shadow" then
        local step = pocketShadowOnly()
        if step then
            if step:check_conditions(self, layer) then step.func(self, layer) end
            return
        end
    end
$&`);
       }
       break;
    case 'engine/ui.lua':
       if(highFrame){
          edit(/^function UIElement:draw_self\(\)/gm,`local pocketLastResolver, pocketNativeResolver
$&`);
          edit(/^    local element_shaders = SMODS\.resolve_ui_shaders\(self, self\.states\.visible and self\.UIT ~= G\.UIT\.T and self\.config\.shader, nil\)\r?\n    for _, v in ipairs\(element_shaders\) do[\s\S]*?^    end(?=\r?\n    if old_colour_opacity then)/gm,`    local resolve = SMODS.resolve_ui_shaders
    if resolve ~= pocketLastResolver then
        pocketLastResolver = resolve
        local info = type(resolve) == "function" and debug and debug.getinfo and debug.getinfo(resolve,"S")
        pocketNativeResolver = info and info.source == '=[SMODS _ "src/utils.lua"]'
    end
    local passes = self.resolved_ui_shaders
    if pocketNativeResolver and passes and passes[1] == false and #passes == 1
       and (self.UIT == G.UIT.T or not self.config.shader) then
        -- Reuse the resolver's unchanged single plain pass. Keep the entire
        -- native draw path, including collision tracking and shader cleanup.
        self.ARGS.cached_draw(self, nil, nil, button_active, parallax_dist, button_being_pressed)
    else
$&
    end`);
       }
       break;

    case 'engine/moveable.lua':
       if(highFrame){
          // Settled UI children with rigid position and zero rotation can
          // follow the parent directly. Dynamic transforms keep all springs.
          edit(/local major_tab = self\.role\.major:get_major\(\)/g,`$&
    local r,v,t=self.role,self.VT,self.T
    local a=major_tab.major
    if self.UIT and not self.juice and not self.zoom and not self.pinch.x and not self.pinch.y
       and r.xy_bond=="Strong" and r.r_bond=="Strong" and r.wh_bond=="Weak" and r.scale_bond=="Weak"
       and a.VT.r==0 and t.w==v.w and t.h==v.h and v.scale==t.scale and self.velocity.scale==0 then
        local x,y=r.offset.x+major_tab.offset.x,r.offset.y+major_tab.offset.y
        t.x,t.y=a.T.x+x,a.T.y+y
        v.x,v.y,v.r=a.VT.x+x,a.VT.y+y,t.r
        self:calculate_parrallax()
        return
    end`);
       }
       // A long frame must not flip a spring from one side of the target
       // to the other. Only bound the visual integrator, never gameplay dt.
       edit(/\*35\*dt\b/g,'*math.min(0.90,35*dt)',2);
       edit(/0\.015\*vel\.x\/dt\b/g,'math.max(-0.14,math.min(0.14,0.006*vel.x/math.max(dt,0.001)))');
       break;
    case 'engine/sprite.lua':
       // An inactive stock dissolve pass reduces to a plain sprite. Leave
       // custom shaders, live dissolves, hover, and relative draws alone.
       edit(/if custom_shader then/g,`local plain = (_shader==nil or _shader=='dissolve')
          and not (custom_shader or other_obj or _send or self.shader_tab or self.video)
          and not (SMODS.Shader.obj_table.dissolve or G.BRUTE_OVERLAY)
          and math.abs(_draw_major.dissolve or 0)<0.001
          and (_no_tilt or (_shadow_height and not tilt_shadow)
             or not (_draw_major.touch_collide_tilt and _draw_major.states.collide.is))
    if plain then
        self:draw_self(_shadow_height and __pocketShadow or G.C.WHITE)
    else
    $&`);
       edit(/(love\.graphics\.setShader\(\)\s*)(if _shadow_height then)/g,'$1end\n    $2');
       break;
    case 'game.lua':
       // Preserve the scaled clock exactly. Feed serial delays in simulation
       // steps, without replaying input, game:update, physics, saves or draws.
       edit(/self\.TIMERS\.TOTAL = self\.TIMERS\.TOTAL \+ dt\*\(self\.SPEEDFACTOR\)/g,`
    local pocketStart=self.TIMERS.TOTAL
    local pocketAdvance=dt*self.SPEEDFACTOR
    local pocketSteps=1
    local pocketState=self.STATE
    if self.SPEEDFACTOR>1 and self.STAGE==self.STAGES.RUN and not self.SETTINGS.paused
        and not self.screenwipe and not self.OVERLAY_MENU and self.E_MANAGER.queues.base[1] then
        local states=self.STATES
        if pocketState==states.HAND_PLAYED or pocketState==states.NEW_ROUND or pocketState==states.DRAW_TO_HAND
          or pocketState==states.ROUND_EVAL or pocketState==states.PLAY_TAROT
          or pocketState==states.DISCARD or pocketState==states.SHOP
          or (pocketState==states.SELECTING_HAND and (self.GAME.STOP_USE or 0)>0) then
            pocketSteps=math.max(1,math.min(128,math.ceil(pocketAdvance*60)))
        end
    end
    self.TIMERS.TOTAL=pocketStart+pocketAdvance/pocketSteps`);
       edit(/self\.E_MANAGER:update\(self\.real_dt\)/g,`$&
    if pocketSteps>1 then
        local deadline=love.timer.getTime()+0.004
        for tick=2,pocketSteps do
            if self.STATE~=pocketState or self.SETTINGS.paused or self.screenwipe or self.OVERLAY_MENU
              or not self.E_MANAGER.queues.base[1] or (tick%4==0 and love.timer.getTime()>=deadline) then break end
            self.TIMERS.TOTAL=pocketStart+pocketAdvance*tick/pocketSteps
            self.E_MANAGER:update(0,true,true)
        end
        self.TIMERS.TOTAL=pocketStart+pocketAdvance
    end`);
       // Keep large simulation deltas away from the visual interpolators.
       edit(/v:animate\(self\.real_dt\*self\.SPEEDFACTOR\)/g,'v:animate(math.min(self.real_dt*self.SPEEDFACTOR,0.25))');
       edit(/v:update\(dt\*self\.SPEEDFACTOR, self\.real_dt\)/g,'v:update(math.min(dt*self.SPEEDFACTOR,0.25), self.real_dt)');

       if(highFrame&&!keepCRT){
          edit(/timer_checkpoint\('primatives', 'draw'\)/g,`$&
        local hudMode=pocketDirect and __pocketHUD() or 0
        if hudMode~=2 then`);
          edit(/timer_checkpoint\('uiboxes', 'draw'\)/g,`if hudMode==1 then __pocketFinishHUD() end
        end
        $&`);
       }
       edit(/self\.SOUND_MANAGER = \{[\s\S]*?self\.SOUND_MANAGER\.thread:start\(1\)/g,'self.SOUND_MANAGER=__pocketMixer()');
       if(!keepCRT){
          // Bypass redundant full-size copies only with no custom screen
          // pass. Per-card shaders still run at native pixel density.
          edit(/love\.graphics\.setCanvas\{self\.CANVAS, depthstencil = SMODS\.stencil_canvas\}/g,
            'local pocketDirect=__pocketFastFrame()\n    if pocketDirect then love.graphics.setCanvas() else $& end');
          edit(/G\.SPLASH_BACK:translate_container\(\)\s*G\.SPLASH_BACK:draw\(\)/g,
            'if pocketDirect then __pocketBackdrop() else $& end');
          edit(/love\.graphics\.setCanvas\(G\.AA_CANVAS\)/g,'if not pocketDirect then\n    $&');
          edit(/timer_checkpoint\('canvas', 'draw'\)/g,'end\n    $&');
       }
       break;
    }
    return fflate.strToU8(pocketPerfPatch(name,s,highFrame,keepCRT));
 }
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
// Local library controls. Only directories actually present in this import
 // are offered. A desktop activation flag never authorizes mobile execution.
 const PocketMods=(()=>{
   const names={"AIJTeam-All_in_Jest":["皆为玩笑",["allinjest"],"待适配 · 桌面补丁"],"ArtBox-ArtBox":["艺术百宝箱",["artbox"],"待适配 · 桌面补丁"],"BeanBalatro-Minigames":["小游戏",["BeanMinigames"],"暂未通过手机验证"],"Breezebuilder-SystemClock":["系统时钟",["SystemClock"],"待适配 · 桌面补丁"],"ClonedPuffin-StakeMix":["赌注混搭",["stakemix"],"缺少前置 Galdur"],"Dee9c-FoolsDisplay":["愚者提示",["FoolsDisplay"],"暂未通过手机验证"],"hongjr03-HandBoxSelect":["手牌框选",["HandBoxSelect"],"待适配 · 桌面补丁"],"JCMexplains-BestHandAdvisor":["最佳出牌助手",["BestHand"],"暂未通过手机验证"],"jfmmm-MobileLikeDragging":["触控拖牌",["lovely-compat-jfmmm-MobileLikeDragging"],"待适配 · 桌面补丁"],"kians322315-SpeedTweaks":["计分提速",["SpeedTweaks"],"暂未通过手机验证"],"KityZone-FusionJokers":["融合小丑",["FusionJokers"],"暂未通过手机验证"],"Liafonx-SaveRewinder":["存档回溯",["save_rewinder"],"待适配 · 桌面补丁"],"MathIsFun0-Ankh":["安卡计时",["Ankh"],"待适配 · 桌面补丁"],"MegaDev-JevilsCard":["杰维尔",["JEVILJOKER"],"暂未通过手机验证"],"MidwayPerf":["流畅模式",["MidwayPerf"],"暂未通过手机验证"],"MidwayTouch":["横屏触控",["MidwayTouch"],"电脑串流专用"],"Mistyk1-Showdown":["决胜时刻",["showdown"],"待适配 · 桌面补丁"],"NeonCircus":["霓虹马戏团",["NeonCircus"],"待适配 · 桌面补丁"],"nh6574-JokerDisplay":["小丑牌信息栏",["JokerDisplay"],"待适配 · 桌面补丁"],"nh6574-PlayLog":["牌局日志",["PlayLog"],"待适配 · 桌面补丁"],"Nice_Cream-Skipper_Penguin":["企鹅队长",["SkipperPenguin"],"暂未通过手机验证"],"NickTG-BlessedDeck":["祝福牌组",["BlessedDeck"],"暂未通过手机验证"],"NickTG-BossBounties":["头目悬赏",["BossBounties"],"暂未通过手机验证"],"NickTG-BossRush":["头目连战",["BossRush"],"待适配 · 桌面补丁"],"NickTG-ChristmasDeck":["圣诞牌组",["ChristmasDeck"],"暂未通过手机验证"],"NickTG-CursedDeck":["诅咒牌组",["CursedDeck"],"暂未通过手机验证"],"NickTG-JokerCrafting":["小丑合成",["JokerCrafting"],"暂未通过手机验证"],"NickTG-JokerFusion":["小丑融合",["JokerFusion"],"暂未通过手机验证"],"NickTG-ShopFilter":["商店筛选",["ShopFilter"],"暂未通过手机验证"],"nosidda_mods-HandScorePreview":["手牌得分预览",["HandScorePreview"],"暂未通过手机验证"],"nostalgia_garden-CapybaraJokers":["水豚小丑",["capybarajokers"],"需要桌面文件接口"],"RADUOLOGY-Lord_Minimus":["迷你领主",["lord_minimus"],"暂未通过手机验证"],"ScrimpScrampi-Restart_Run_Button":["自动重开联动 / 重新开局",["BrainstormRerollButton","RestartRunButton"],"暂未通过手机验证"],"SirMaiquis-StickersAlwaysShown":["常显贴纸",["StickersAlwaysShown"],"待适配 · 桌面补丁"],"SirMaiquis-TagManager":["标签管理",["TagManager"],"暂未通过手机验证"],"SleepyG11-Handy":["快捷操作助手",["Handy"],"待适配 · 桌面补丁"],"smods-26.1223.0":["Steamodded 框架",["Steamodded"],"待适配 · 桌面补丁"],"SpawnerButton":["修改器",["lovely-compat-SpawnerButton"],"待适配 · 桌面补丁"],"StartKit":["开局自定义",["StartKit"],"暂未通过手机验证"],"StrongJokers":["午夜游园会",["StrongJokers"],"待适配 · 桌面补丁"],"stupxd-Cartomancer":["牌组管理与优化",["cartomancer"],"待适配 · 桌面补丁"],"theAstra-Maximus":["极盛",["Maximus"],"待适配 · 桌面补丁"],"TwistedDreamsxxx-JokersDrawer":["小丑牌抽屉",["JokersDrawer"],"暂未通过手机验证"],"vlrm_team-MuteOnFocusLoss":["失去焦点时静音",["mute_on_focus_loss"],"暂未通过手机验证"],"YourAverageMiata-MinosPrime":["米诺斯",["MINOSPRIME"],"暂未通过手机验证"]}, extras=["StartKit","Nice_Cream-Skipper_Penguin","RADUOLOGY-Lord_Minimus","KityZone-FusionJokers","NickTG-BlessedDeck","NickTG-ChristmasDeck","NickTG-CursedDeck","NickTG-BossBounties","NickTG-JokerFusion","MegaDev-JevilsCard","YourAverageMiata-MinosPrime","SirMaiquis-TagManager","Dee9c-FoolsDisplay"];
   const core=['NeonCircus','StrongJokers','SpawnerButton','jfmmm-MobileLikeDragging','MidwayPerf'];
   const supports=new Set(core.concat(extras));
   const engine='smods-26.1223.0', drag=core[3];
   const key='LocalArcade.mobileMods.v1', defaults=k=>core.includes(k)||k===engine;
   let choices={}, library=[], taken=new Set(), customIds=new Set(), writes=Promise.resolve(), failure;
   try {const o=JSON.parse(localStorage.getItem(key)||'{}');for(const id of supports)if(typeof o[id]==='boolean')choices[id]=o[id]} catch{}
   const on=k=>choices[k]??defaults(k);
   function ready(x){
     library=x?.profile&&Array.isArray(x.mods)?[...new Set(x.mods.map(m=>m.name).filter(n=>typeof n==='string'))]:[];
   }
   function seen(list){
     customIds=new Set(list.map(x=>x.id));
     const ids=new Set(list.map(x=>x.id.toLowerCase()));
     taken=new Set(extras.filter(k=>names[k]?.[1].some(id=>ids.has(id.toLowerCase()))));
   }
   function rows(){
     const list=library.map(id=>{
       const [name,,reason]=names[id]||[id,[],'未适配此版本'];
       const supported=supports.has(id)&&!taken.has(id);
       return {id,name,enabled:supported?on(id):id===engine,lock:supported?'':taken.has(id)?'已在自定义列表':id===engine?'运行框架':reason};
     });
     const group=a=>a.enabled?0:a.lock?2:1;
     return list.sort((a,b)=>group(a)-group(b));
   }
   function storeChoice(id,value){
     if(!supports.has(id)||!library.includes(id)||taken.has(id))throw Error('此项目暂不支持切换');
     const next={...choices,[id]:!!value};
     if(value===defaults(id))delete next[id];
     try{localStorage.setItem(key,JSON.stringify(next))}catch{throw Error('未保存，请检查 Safari 的网站储存权限')}
     choices=next;
   }
   function reset(){
     try{localStorage.removeItem(key)}catch{throw Error('未能恢复开关')}
     choices={};
   }
   function signal(s){
     if(typeof s!=='string'||!s.startsWith('@pm771|'))return false;
     const [,raw,bit]=s.trim().split('|');
     if(!raw||!['0','1'].includes(bit))return true;
     const id=raw.replace(/^lovely-compat-/,'');
     if(id.startsWith('custom_')&&customIds.has(id.slice(7))){
        writes=writes.then(()=>Addons.toggle(id.slice(7),bit==='1')).catch(()=>{failure='自定义模组开关未保存，请在游戏库重试。'});
     }else try{storeChoice(id,bit==='1')}catch(e){failure=e.message}
     if(failure)printError(failure);
     return true;
   }
   function printError(text){
     if(typeof document==='undefined')return;
     const warn=document.getElementById('mod-warning');
     if(warn){warn.hidden=false;warn.textContent=text}
   }
   function plan(profile){
     const options=extras.filter(k=>library.includes(k)&&!taken.has(k));
     const dirs=[...profile.include,...options], disabled=dirs.filter(k=>supports.has(k)&&!on(k));
     const off=new Set(disabled);
     // Stable bit assignments. Never redirect a default run, or one where
     // only input, the trainer, or performance preferences have changed.
     const bits=['NeonCircus','StrongJokers',...["StartKit","Nice_Cream-Skipper_Penguin","RADUOLOGY-Lord_Minimus","KityZone-FusionJokers","NickTG-BlessedDeck","NickTG-ChristmasDeck","NickTG-CursedDeck","NickTG-BossBounties","NickTG-JokerFusion","MegaDev-JevilsCard","YourAverageMiata-MinosPrime","SirMaiquis-TagManager","Dee9c-FoolsDisplay"]];
     const mask=bits.reduce((m,k,i)=>m+((i<2?off.has(k):options.includes(k)&&on(k))?2**i:0),0);
     const run=mask?'save_pocket_'+mask.toString(16)+'.jkr':'save.jkr';
     const deny='{'+disabled.map(k=>'['+JSON.stringify(k)+']=true').join(',')+'}';
     const labels='{'+dirs.filter(k=>!!names[k]).map(k=>'['+JSON.stringify(k)+']='+JSON.stringify(names[k][0])).join(',')+'}';
     function after(name,buf){
        if(name==='Mods/Dee9c-FoolsDisplay/assets/shaders/fools.fs')
           return fflate.strToU8(fflate.strFromU8(buf).replace('tex.a > 0)','tex.a > 0.0)'));
        if(!profile.patches[name]&&!name.startsWith('Mods/'+engine+'/src/'))return buf;
        if(!['main.lua','game.lua','cardarea.lua','functions/UI_definitions.lua','engine/controller.lua','functions/button_callbacks.lua','engine/save_manager.lua','functions/misc_functions.lua','Mods/'+engine+'/src/preflight/loader.lua','Mods/'+engine+'/src/ui.lua','Mods/'+engine+'/src/utils.lua','Mods/'+engine+'/src/utils/run_select.lua'].includes(name))return buf;
        let s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buf);
        const once=(re,cb)=>{
          let n=0;
          s=s.replace(re,(...args)=>{n++;return cb(...args)});
          if(n!==1)throw Error('模组开关与本地版本不匹配 '+name+' '+n);
        };
        if(run!=='save.jkr')s=s.replace(/(['"])(\/?)save\.jkr\1/g,(_,q,slash)=>q+slash+run+q);
        if(off.has(drag)){
          if(name==='functions/UI_definitions.lua')once(/tabs\[#tabs\+1\] = \{\s*label = '拖动',[\s\S]*?tab_definition_function_args = 'Dragging'\s*\}/g,()=>'');
          if(name==='cardarea.lua')once(/if not G.SETTINGS.enable_action_buttons and self.config.type ~= 'hand' then return false end/g,()=>'');
          if(name==='engine/controller.lua'){
             s=s.replace('and G.SETTINGS.enable_drag_select then','and false then')
                .replace(/create_drag_target_from_card\(self\.dragging\.target\)/g,'');
          }
        }
        if(name.endsWith('/src/preflight/loader.lua')){
           // This launch has its own definitive list. Ignore both stale
           // mobile restart markers and the desktop-only blacklist file.
           once(/local function readBlacklist\(force\)/g,x=>x+'\n    do return '+deny+' end');
        }else if(name.endsWith('/src/ui.lua')){
           once(/if modInfo\.should_enable == nil then/g,x=>'local mobileLabels='+labels+'\n    '+x);
           once(/local mod_name = modInfo\.name/g,x=>x+'\n    if G.SETTINGS.language=="zh_CN" and mobileLabels[modInfo.blacklist_name] then mod_name=mobileLabels[modInfo.blacklist_name] end');
           once(/function\(_set_toggle\)\s*if not modInfo\.should_enable then[\s\S]*?SMODS\.full_restart = SMODS\.full_restart \+ toChange\s*end\)/g,
             ()=>"function(_set_toggle)\n   print('@pm771|'..(modInfo.blacklist_name or modInfo.id)..'|'..(modInfo.should_enable and '1' or '0'))\nend)");
           once(/if SMODS\.full_restart and SMODS\.full_restart ~= 0 then[\s\S]*?SMODS\.restart_game\(\)\s*end/g,()=>'SMODS.full_restart=0');
           once(/label = \{ localize\('b_mod_list'\) \}/g,()=>"label = {'手机模组 · 下次启动生效'}");
           s=s.replace('button = "openModsDirectory"','button = "pt_mobile_mod_info"');
           s+="\nG.FUNCS.pt_mobile_mod_info=function() end\n";
        }else if(name.endsWith('/src/utils.lua')){
           // Never kill web save and audio workers to invoke a desktop binary.
           once(/function SMODS\.restart_game\(\)/g,x=>x+"\n    do print('[Mobile] 请退出到游戏库后重新启动') return false end");
        }else if(name==='main.lua'){
           s=s.replace('if nc==9 and mj==102 and ed==5 and type(G.FUNCS.open_spawner)==\'function\' then',
              'if nc=='+(off.has('NeonCircus')?0:9)+' and mj=='+(off.has('StrongJokers')?0:102)+' and ed=='+(off.has('StrongJokers')?0:5)+' and type(G.FUNCS.open_spawner)=='+(off.has('SpawnerButton')?"'nil'":"'function'")+' then');
           if(off.has('SpawnerButton'))once(/if G\.SPAWNER and G\.SPAWNER\.input_key[\s\S]*?G\.FUNCS\.open_spawner\(\)\s*return\s*end/g,()=>'');
        }else if(name==='engine/controller.lua'){
           if(off.has(drag))once(/function Controller:set_HID_flags\(HID_type, button\)/g,x=>x+"\n    if HID_type=='touch' then HID_type='mouse' end");
           if(off.has('SpawnerButton'))once(/if key == 'f' then\s*G\.FUNCS\.open_spawner\(\)\s*end\s*if G\.OVERLAY_MENU and G\.OVERLAY_MENU\.spawner then[\s\S]*?G\.FUNCS\.spawner_page_next\(\) end\s*end/g,()=>'');
        }else if(name==='game.lua'&&off.has('SpawnerButton')){
           once(/self\.spawner_button = UIBox\{[\s\S]*?\n\s*\}\s*(?=self\.HUD_blind = UIBox)/g,()=>'self.spawner_button=nil\n    ');
        }else if(name==='functions/UI_definitions.lua'&&off.has('SpawnerButton')){
           once(/^G\.SPAWNER = G\.SPAWNER or \{\}[\s\S]*$/gm,()=>'');
        }
        return fflate.strToU8(s);
     }
     return {dirs,after,trainer:!off.has('SpawnerButton')};
   }
   return Object.freeze({ready,rows,seen,storeChoice,reset,signal,plan,flush:()=>writes});
 })();
 window.PocketMods=PocketMods;

 function patcher(profile,{keepCRT=true,highFrame=false}={}){
    if(!profile)return {include:name=>name.startsWith('Mods/'),apply:(name,bytes)=>bytes,check(){}};
    const mobile=PocketMods.plan(profile),seen=new Set(), allowed=new Set(mobile.dirs);
    const include=name=>name.startsWith('Mods/')&&!name.endsWith('/.lovelyignore')&&!(name.startsWith('Mods/NickTG-')&&name.endsWith('/manifest.json'))&&allowed.has(name.split('/')[1]);
    function apply(name,bytes){return mobile.after(name,mobileOverlay(name,boundRetries(name,overlay(name,bytes)),keepCRT,highFrame,mobile.trainer))}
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
         output.unshift(webSeeds,poolGuard,mixer,'__pocketShadow={0,0,0,0.3}',profile.boot);
         output.push(profile.after,shopCheckpoint);
         if(highFrame&&!keepCRT)output.push(steadyHUD);
         if(!keepCRT)output.push(highFrame?mobileDraw.replace('720/w,360/h','384/w,192/h').replace('now-last>=1/30','now-last>=1/40'):mobileDraw,clearScreen);
       }
       return fflate.strToU8(output.join('\n'));
    }
    function check(){if(seen.size!==Object.keys(profile.patches).length)throw Error('适配文件与本地模块不完整')}
    return {include,apply,check}
 }
 window.ModProfile={parse,patcher,sha}
})();
