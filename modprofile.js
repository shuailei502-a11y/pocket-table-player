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
    local window,stage,draws,count,cards,hovered,dollars,chips
    function __pocketWake()
        untilTime=love.timer.getTime()+0.42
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
            or G.deck_preview or #G.hand.highlighted>0 or G.ROOM.T.r~=0
            or G.ROOM.T.x~=G.ROOM_ORIG.x or G.ROOM.T.y~=G.ROOM_ORIG.y then
            if previous then __pocketWake() end
            return 0
        end
        local boxes=G.I.UIBOX
        if hovered~=ctl.hovering.target or previous~=G.HUD or stage~=G.STATE or window~=G.CANVAS or count~=#boxes
            or cards~=#G.hand.cards or dollars~=G.GAME.dollars or chips~=G.GAME.chips then
            window,stage,previous,count,hovered=G.CANVAS,G.STATE,G.HUD,#boxes,ctl.hovering.target
            cards,dollars,chips=#G.hand.cards,G.GAME.dollars,G.GAME.chips
            untilTime=now+0.42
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
 function mobileOverlay(name,data,keepCRT,highFrame){
    if(!['Mods/smods-26.1223.0/src/card_draw.lua','engine/ui.lua','game.lua','main.lua','engine/event.lua','engine/controller.lua','engine/moveable.lua','engine/sprite.lua','cardarea.lua','card.lua',
      'functions/UI_definitions.lua','functions/button_callbacks.lua','functions/common_events.lua','functions/misc_functions.lua'].includes(name))return data;
    let s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
    const edit=(find,repl,n=1)=>{
       if((s.match(find)||[]).length!==n)throw Error('手机适配版本不匹配 '+name);
       s=s.replace(find,repl);
    };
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
       // The local profile injects its trainer panel here. Profiles without it still work.
       s=s.replace(/\{\{\.5,1,2\},\{4,8,16\}\}/g,'{{.5,1,2},{4,8,16},{32,64,128}}')
          .replace(/('spb_speed',n,1\.3,n==speed,G\.C\.BLUE,\.25)\)/g,'$1,.37)')
          .replace(/(push\(\{text\('游戏速度 +'\.\.speed\.\.'x',\.265,G\.C\.WHITE\)\},)\.57\)/g,'$1.45)')
          .replace(/(push\(\{text\('重启自动恢复',\.2\)\},)\.4\)/g,'$1.28)');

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
    return fflate.strToU8(s);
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
 function patcher(profile,{keepCRT=true,highFrame=false}={}){
    if(!profile)return {include:name=>name.startsWith('Mods/'),apply:(name,bytes)=>bytes,check(){}};
    const seen=new Set(), allowed=new Set(profile.include);
    const include=name=>name.startsWith('Mods/')&&allowed.has(name.split('/')[1]);
    function apply(name,bytes){return mobileOverlay(name,boundRetries(name,overlay(name,bytes)),keepCRT,highFrame)}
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
         if(!keepCRT)output.push(highFrame?mobileDraw.replace('720/w,360/h','384/w,192/h').replace('now-last>=1/30','now-last>=1/120'):mobileDraw,clearScreen);
       }
       return fflate.strToU8(output.join('\n'));
    }
    function check(){if(seen.size!==Object.keys(profile.patches).length)throw Error('适配文件与本地模块不完整')}
    return {include,apply,check}
 }
 window.ModProfile={parse,patcher,sha}
})();
