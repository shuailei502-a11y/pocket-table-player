// The local Lua game requests an editor only for the lifetime of a focused field.
// One in-memory message per confirmation. No clipboard access, persistent text or network.
const PocketKeyboard=(()=>{
 const panel=document.getElementById('editor'),field=document.getElementById('edit-value'),
       title=document.getElementById('edit-title'),ok=document.getElementById('edit-ok'),
       cancel=document.getElementById('edit-cancel'),note=document.getElementById('edit-note');
 const titleText={seed:'开局种子',query:'搜索卡牌',amount:'增加金币',name:'档案名称',text:'输入文字'};
 const mail=new Uint8Array(2048);
 let current=null,composing=false,quietUntil=0,timeout;
 function reset(){
   clearTimeout(timeout);current=null;composing=false;quietUntil=0;
   field.blur();panel.hidden=true;note.hidden=true;note.textContent="";field.value='';mail.fill(0);
 }
 function showError(text){note.textContent=text;note.hidden=false}
 function focus(){try{field.focus({preventScroll:true})}catch{field.focus()}}
 function receive(s){
   const [,token,kind,limit,hex]=s.split('|');
   if(!/^\d+$/.test(token))return;
   if(kind==='close'){if(current?.token===token)reset();return}
   if(!Object.hasOwn(titleText,kind)||!/^(?:[A-Fa-f\d]{2}){0,1024}$/.test(hex))return;
   reset();
   current={token,kind,first:true,max:Math.max(1,Math.min(256,Number(limit)||64)),sent:false};
   field.inputMode=kind==='amount'?'numeric':'text';
   field.enterKeyHint=kind==='query'?'search':'done';
   field.setAttribute('autocapitalize',kind==='seed'?'characters':'off');
   title.textContent=titleText[kind];
   field.placeholder=kind==='seed'?'最多 8 位字母或数字':kind==='amount'?'输入正整数':kind==='query'?'牌名、编号或模组':'轻点这里输入';
   ok.textContent=kind==='amount'?'增加':kind==='query'?'搜索':'确定';
   field.value=new TextDecoder().decode(Uint8Array.from(hex.match(/../g)||[],x=>parseInt(x,16)));
   panel.hidden=false;ok.disabled=cancel.disabled=false;field.readOnly=false;
   focus();field.select();
 }
 function send(accept){
   if(!current||current.sent||(accept&&composing))return;
   let v=accept?field.value:'';
   if(accept){
     if(current.kind==='seed'||current.kind==='amount')v=v.normalize('NFKC').trim();
     if(current.kind==='seed'){
       if(!/^[A-Za-z0-9]*$/.test(v))return showError('种子仅支持字母和数字');
       v=v.toUpperCase().replace(/0/g,'O');
     }
     if(current.kind==='amount'&&(!/^\d+$/.test(v)||Number(v)<1||!Number.isSafeInteger(Number(v))))
       return showError('请填写有效的正整数');
     if(Array.from(v).length>current.max)return showError('最多可输入 '+current.max+' 个字符');
     if(/[\u0000-\u001f\u007f]/.test(v))return showError('请去掉控制字符');
   }
   const bytes=new TextEncoder().encode(current.token+'|'+(accept?'ok':'cancel')+'|'+v+'\n');
   if(bytes.length>=mail.length)return showError('输入内容过长');
   current.sent=true;field.readOnly=true;ok.disabled=cancel.disabled=true;
   mail.fill(0);mail.set(bytes);field.blur();
   timeout=setTimeout(()=>{if(current?.sent)showError('等待游戏响应…')},2300);
 }
 field.addEventListener('compositionstart',()=>{composing=true});
 field.addEventListener('compositionend',()=>{composing=false;quietUntil=performance.now()+60});
 field.addEventListener('input',()=>{note.hidden=true});
 for(const name of ['keydown','keyup','keypress']){
   window.addEventListener(name,e=>{
     if(panel.hidden||!current)return;
     e.stopImmediatePropagation();
     if(name!=='keydown'||e.isComposing||composing||e.keyCode===229)return;
     if(e.key==='Escape'){e.preventDefault();send(false)}
     if(e.key==='Enter'){e.preventDefault();if(!e.repeat&&performance.now()>quietUntil)send(true)}
   },true);
 }
 // SDL owns the canvas, not the editor. Leave native selection, paste and IME events alone.
 for(const name of ['touchstart','touchmove','touchend','touchcancel','mousedown','mouseup']){
   window.addEventListener(name,e=>{if(panel.contains(e.target))e.stopImmediatePropagation()},{capture:true,passive:true});
 }
 ok.onclick=()=>send(true);cancel.onclick=()=>send(false);
 panel.addEventListener('click',e=>{if(e.target===panel)focus()});
 const move=()=>{if(!panel.hidden)panel.style.setProperty('--top',Math.max(0,window.visualViewport?.offsetTop||0)+'px')};
 window.visualViewport?.addEventListener('scroll',move);
 window.visualViewport?.addEventListener('resize',move);
 // A real editable element stays visible if iOS requires a second direct tap to show its keyboard.
  function trustedFocus(){
   if(!current||current.sent||!current.first)return;
   current.first=false;
   // An earlier programmatic focus can leave the caret active without an iOS keyboard.
   // A focus inside a direct gesture is still necessary in that state.
   if(document.activeElement===field&&(!window.visualViewport||window.visualViewport.height>innerHeight*.87))field.blur();
   focus();field.select();
 }
 field.addEventListener('click',()=>{trustedFocus();focus()});
 field.addEventListener('input',()=>{if(current)current.first=false});
 window.addEventListener('touchend',e=>{
   if(e.target===document.getElementById('canvas')&&current&&!panel.hidden)trustedFocus()
 },{passive:true,capture:true});
 const bridge=String.raw`
do
 local unicode=require('utf8')
 function __pocketLetter(s,i)
    local first=unicode.offset(s,i)
    if not first then return '' end
    return s:sub(first,(unicode.offset(s,i+1) or #s+1)-1)
 end
 local old=love.update
 local active,lastKind,sequence,wait=nil,nil,0,0
 local function finish()
    if active then print('@pkey|'..sequence..'|close') end
    active,lastKind=nil,nil
 end
 local function edit()
    local control=G and G.CONTROLLER
    local hook=control and control.text_input_hook
    local sp=G and G.SPAWNER
    local browser=sp and sp.browser
    local kind,owner,text,limit,config,t
    if browser and (browser.focus=='amount' or browser.focus=='query') and G.OVERLAY_MENU and G.OVERLAY_MENU.spawner then
       owner,kind=browser,browser.focus
       text,limit=browser[kind],kind=='query' and 64 or 32
    elseif hook and hook.config and hook.config.ref_table and hook.config.ref_table.text then
       config=hook.config.ref_table
       t=config.text
       owner,limit=hook,config.max_length or 16
       kind=(t.ref_value=='seed' or t.ref_value=='setup_seed') and 'seed' or t.ref_value=='name' and 'name' or 'text'
       text=t.ref_table[t.ref_value]
    end
    if owner~=active or kind~=lastKind then
       finish()
       if not owner then return end
       sequence=sequence+1
       active,lastKind,wait=owner,kind,0
       local encoded=tostring(text or ''):sub(1,1024):gsub('.',function(c) return string.format('%02x',c:byte()) end)
       print('@pkey|'..sequence..'|'..kind..'|'..limit..'|'..encoded)
    end
    if not active or wait>0 then return end
    wait=0.04
    local file=io.open('/tmp/pocket-input','rb')
    if not file then return end
    local line=file:read('*l')
    file:close()
    local token,action,value=(line or ''):match('^(%d+)|(%a+)|(.*)$')
    if tonumber(token)~=sequence or (action~='ok' and action~='cancel') then return end
    local submit=action=='ok'
    if owner==browser then
       if submit then
          browser.compose=''
          browser.replace=true
          love.textinput(value)
       end
       sp.input_key(submit and 'return' or 'escape')
    elseif submit then
       local n=unicode.len(value)
       if not n or n>limit then return end
       for i=1,limit do t.letters[i]=__pocketLetter(value,i) end
       for _,child in ipairs(hook.children) do
          local c=child.config
          if c and c.ref_table==t.letters then c.text=t.letters[c.ref_value] or '' end
       end
       t.ref_table[t.ref_value]=value
       t.current_position=n
       G.FUNCS.text_input_key{key='return'}
    else
       control.text_input_hook=nil
       hook.parent.parent.config.colour=config.colour
    end
    finish()
 end
 love.update=function(dt,...)
    local v=old(dt,...)
    if active or (G and ((G.CONTROLLER and G.CONTROLLER.text_input_hook) or (G.SPAWNER and G.SPAWNER.browser and G.SPAWNER.browser.focus))) then
       wait=wait-dt
       edit()
    end
    return v
 end
end
`;
 function apply(name,bytes){
   if(!['main.lua','functions/UI_definitions.lua','functions/button_callbacks.lua'].includes(name))return bytes;
   let s=fflate.strFromU8(bytes);
   if(name==='main.lua')s+='\n'+bridge;
   if(name==='functions/UI_definitions.lua'){
     s=s.replace(/string\.sub\((args\.ref_table\[args\.ref_value\]),\s*i,\s*i\)/g,'__pocketLetter($1,i)')
       .replace(/string\.len\((args\.ref_table\[args\.ref_value\])\)/g,"(require('utf8').len($1) or 0)");
   }
   if(name==='functions/button_callbacks.lua'){
     s=s.replace(/(G\.CONTROLLER\.text_input_hook == e and )(?=\(?G\.CONTROLLER\.HID\.controller)/g,'$1not __pocketLetter and ');
   }
   return fflate.strToU8(s);
 }
 function mount(fs){fs.FS_createDataFile('/tmp','pocket-input',mail,true,false,true)}
 return {receive,apply,mount};
})();