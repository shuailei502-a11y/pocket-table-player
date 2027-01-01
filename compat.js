const luaBits=`local b={}
local M=4294967296
local function sign(n) n=n%M;if n>=2147483648 then return n-M end;return n end
b.tobit=sign
local function make(mode)
 return function(a,...)
  a=a%M
  for i=1,select('#',...) do
   local c=select(i,...)%M;local t=1;local z=0
   for j=1,32 do
    local x,y=a%2,c%2
    if mode==1 and x+y==2 or mode==2 and x+y>0 or mode==3 and x~=y then z=z+t end
    a=(a-x)/2;c=(c-y)/2;t=t*2
   end
   a=z
  end
  return sign(a)
 end
end
b.band=make(1);b.bor=make(2);b.bxor=make(3)
function b.bnot(a)return sign(-1-a)end
function b.lshift(a,n)return sign((a%M)*2^(n%32))end
function b.rshift(a,n)return sign(math.floor((a%M)/2^(n%32)))end
function b.arshift(a,n)return sign(math.floor(sign(a)/2^(n%32)))end
function b.rol(a,n)n=n%32;if n==0 then return sign(a)end;return b.bor(b.lshift(a,n),b.rshift(a,32-n))end
function b.ror(a,n)return b.rol(a,-n)end
function b.tohex(a,n)n=n or 8;return string.format(n<0 and '%08X' or '%08x',a%M):sub(9-math.abs(n))end
return b`;
for(const api of [window.WebGLRenderingContext,window.WebGL2RenderingContext]){
 if(!api)continue;
 const original=api.prototype.shaderSource;
 api.prototype.shaderSource=function(shader,code){
   code=code.replace(/^(\s*)int\s+(\w+)\s*=\s*(\d+)\s*;/gm,(line,prefix,name,n)=>{
    const usage=new RegExp('\\b'+name+'\\b\\s*(?:[+*/-]?=|\\+\\+|--)','g');
    if((code.match(usage)||[]).length===1 && code.includes('-'+name))return prefix+'const int '+name+' = '+n+';';
    return line;
   });
   return original.call(this,shader,code+'\n')
 }
}
if(window.WebGLRenderingContext){
 const proto=WebGLRenderingContext.prototype;
 const oldTex=proto.texImage2D,oldMips=proto.generateMipmap,oldParam=proto.texParameteri;
 const npot=new WeakSet();
 function irregular(gl){return npot.has(gl.getParameter(gl.TEXTURE_BINDING_2D))}
 proto.texImage2D=function(target,l,fmt,w,h,...a){
   if(target===this.TEXTURE_2D&&typeof w==='number'&&a.length===4){
     let t=this.getParameter(this.TEXTURE_BINDING_2D);
     if(l===0&&t){
       if((w&(w-1))||(h&(h-1))){
         npot.add(t);oldParam.call(this,target,this.TEXTURE_MIN_FILTER,this.LINEAR);
         oldParam.call(this,target,this.TEXTURE_WRAP_S,this.CLAMP_TO_EDGE);
         oldParam.call(this,target,this.TEXTURE_WRAP_T,this.CLAMP_TO_EDGE)
       }else npot.delete(t)
     }
     if(l>0&&irregular(this))return;
   }
   return oldTex.apply(this,arguments);
 };
 proto.generateMipmap=function(target){if(target===this.TEXTURE_2D&&irregular(this))return;return oldMips.call(this,target)};
 proto.texParameteri=function(target,key,value){
   if(target===this.TEXTURE_2D&&irregular(this)){
     if(key===this.TEXTURE_MIN_FILTER&&value>this.LINEAR)value=this.LINEAR;
     if(key===this.TEXTURE_WRAP_S||key===this.TEXTURE_WRAP_T)value=this.CLAMP_TO_EDGE;
   }
   return oldParam.call(this,target,key,value)
 }
}
if(!navigator.getGamepads&&!navigator.webkitGetGamepads)Object.defineProperty(navigator,'getGamepads',{value:()=>[]});
// On WebKit builds with no Web Audio, keep the clock moving without sound.
if(!window.AudioContext&&window.webkitAudioContext)window.AudioContext=window.webkitAudioContext;
if(!window.AudioContext){
 const param=n=>({value:n,setValueAtTime(x){this.value=x},linearRampToValueAtTime(){},cancelScheduledValues(){}});
 function output(){return {gain:param(1),playbackRate:param(1),pan:param(0),frequency:param(0),connect(){},disconnect(){},start(){},stop(){},setPosition(){},setOrientation(){},setVelocity(){}}}
 window.AudioContext=class SilentContext{
  constructor(){this.sampleRate=44100;this.state='running';this.destination=output();this.listener=output();this.startTime=performance.now()}
  get currentTime(){return (performance.now()-this.startTime)/1000}
  createGain(){return output()}createBufferSource(){return output()}createPanner(){return output()}createStereoPanner(){return output()}createScriptProcessor(){return output()}
  createBuffer(n,len,rate){let channels=[];return {duration:len/rate,sampleRate:rate,numberOfChannels:n,length:len,getChannelData(i){return channels[i]||(channels[i]=new Float32Array(len))}}}
  resume(){return Promise.resolve()}suspend(){return Promise.resolve()}close(){return Promise.resolve()}
 };
}
