import {ResourceProgress} from './loading-progress.js?v=25';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {MeshoptDecoder} from './vendor/meshopt_decoder.mjs';
import {ClarityVeil} from './clarity.js?v=28';
import {renderPixelRatio} from './panorama-quality.js?v=18';
import {PanoramaTiles} from './panorama-tiles.js?v=18';
import {isMobileDevice} from './mobile-ui.js?v=29';
import {MOTION} from './motion-config.js?v=25';
import {createPanoramaHotspot} from './panorama-hotspots.js?v=21';

const DEG=Math.PI/180;
// V15's exact panorama eye position, converted from Blender Z-up to glTF Y-up.
const eye=new THREE.Vector3(3.68828988,1.88,-7.0800004);
const pointAt=(yaw,pitch,r=8)=>new THREE.Vector3(-Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(r);
export async function createRoom({host,markers,quality,signal,onProgress,onSelect,onFailure,onClarityChange=()=>{},onStage=()=>{}}){
 function checkCancelled(){if(signal?.aborted)throw new DOMException('Loading cancelled','AbortError');}
 checkCancelled();
 onStage('graphics');
 const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'low-power'});
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(67,innerWidth/innerHeight,.02,200);
 let clarity,tiles,focusStart=0,focusDuration=0,loadedAsset=null,qualityRevision=0,committedQuality=quality,envTarget,disposed=false,frame,removeResize=()=>{};const ownedMarkers=[];
 function disposeTree(root){root.traverse(o=>{o.geometry?.dispose();if(o.material){for(const m of Array.isArray(o.material)?o.material:[o.material]){for(const value of Object.values(m))if(value?.isTexture)value.dispose();m.dispose();}}});}
 function cleanup(){if(disposed)return;disposed=true;cancelAnimationFrame(frame);removeResize();signal?.removeEventListener('abort',cleanup);tiles?.dispose();disposeTree(scene);clarity?.dispose();envTarget?.dispose();renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();for(const element of ownedMarkers)element.remove();}
 signal?.addEventListener('abort',cleanup,{once:true});
 function cancellable(work,releaseLate){return new Promise((resolve,reject)=>{let settled=false;const abort=()=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);reject(new DOMException('Loading cancelled','AbortError'));};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();Promise.resolve(work).then(value=>{if(settled){releaseLate?.(value);return;}settled=true;signal?.removeEventListener('abort',abort);resolve(value);},error=>{if(settled)return;settled=true;signal?.removeEventListener('abort',abort);reject(error);});});}
 try{
 renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.NoToneMapping;renderer.setClearColor(0x12231e);
 const memorySaving=()=>quality==='mobile'||navigator.connection?.saveData||navigator.deviceMemory&&navigator.deviceMemory<4;
 const pixelRatio=()=>renderPixelRatio({dpr:devicePixelRatio||1,width:innerWidth,height:innerHeight,mobile:isMobileDevice,light:memorySaving()});
 renderer.setPixelRatio(pixelRatio());renderer.setSize(innerWidth,innerHeight);host.replaceChildren(renderer.domElement);
 const canvas=renderer.domElement;canvas.tabIndex=-1;canvas.setAttribute('aria-label','View from the bed. Your view comes into focus automatically. Drag or scroll left and right to look around. You can also use the arrow keys or move the mouse toward either edge.');
 const DESKTOP_LIMIT=MOTION.desktopYawLimit*DEG,MOBILE_LIMIT=MOTION.yawLimit*DEG;
 const lookLimit=()=>isMobileDevice?MOBILE_LIMIT:DESKTOP_LIMIT;
 let edgeIntent=0;
 let neutralPitch=-6*DEG,controlRevision=0,targetPitch=-6*DEG,yaw=0,targetYaw=0,pitch=-6*DEG,interactive=false,dirty=true,transition,down,hoverID,reducedMotion=false,lastFrame=0;
 onStage('focus effect');clarity=new ClarityVeil(renderer);
 let pano,notebook,guitar,notebookShadow;const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
 const stats={renderedFrames:0,drawCalls:0,triangles:0,renderMs:[],textureCount:0,mode:'rendered',failures:[],started:performance.now()};
 const loader=new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
 const hemisphere=new THREE.HemisphereLight(0xf6f4e8,0x8e8c72,2.0);scene.add(hemisphere);
 const sun=new THREE.DirectionalLight(0xffebc9,2);sun.position.set(-2,5,-5);scene.add(sun);
 onStage('room lighting');const pmrem=new THREE.PMREMGenerator(renderer),roomEnv=new RoomEnvironment();envTarget=pmrem.fromScene(roomEnv,.04);scene.environment=envTarget.texture;roomEnv.dispose();pmrem.dispose();
 const targets=[];const defs=[{id:'notebook',label:'Read the chapter',anchor:new THREE.Vector3(-.193,-.524,-1.114)},{id:'guitar',label:'Accompanying music',anchor:pointAt(52.4*DEG,-10*DEG,6)}];
 markers.replaceChildren();for(const d of defs){const b=document.createElement('button');b.className='marker';b.setAttribute('aria-label',d.label);b.innerHTML='<span class="label"></span>';b.firstChild.textContent=d.label;b.hidden=true;b.onclick=()=>onSelect(d.id);b.addEventListener('pointerenter',()=>{hoverID=d.id;holdCamera();});b.addEventListener('pointerdown',holdCamera);b.addEventListener('focus',holdCamera);b.addEventListener('pointerleave',()=>{hoverID=null;});markers.append(b);ownedMarkers.push(b);d.element=b;}
 const resourceProgress=new ResourceProgress();
 async function bytes(url,progress=true){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000),cancel=()=>controller.abort();
  signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
  function report(loaded,done=false){if(!progress)return;const current=resourceProgress.update(url,loaded,done);onProgress(current.loaded,current.total);}
  try{
   const response=await fetch(url,{signal:controller.signal});if(!response.ok)throw new Error(`${url}: ${response.status}`);
   if(progress)resourceProgress.begin(url,Number(response.headers.get('Content-Length')),response.headers.get('Content-Encoding'));
   // Some embedded/mobile fetch implementations expose arrayBuffer without a
   // readable response body. The outer room deadline still covers this branch.
   if(!response.body?.getReader){const buffer=await response.arrayBuffer();report(buffer.byteLength,true);return buffer;}
   const reader=response.body.getReader(),chunks=[];let loaded=0;
   while(true){const {done,value}=await reader.read();if(done)break;chunks.push(value);loaded+=value.length;report(loaded);}
   const joined=new Uint8Array(loaded);let offset=0;for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.length;}report(loaded,true);return joined.buffer;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
 }
 async function textureFrom(buffer){const blob=new Blob([buffer],{type:'image/webp'}),url=URL.createObjectURL(blob);try{const texture=await cancellable(new THREE.TextureLoader().loadAsync(url),texture=>texture.dispose());checkCancelled();texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());return texture;}finally{URL.revokeObjectURL(url);}}
 // Restore the last approved native Blender panorama for every existing link.
 const metadataFile='room-info.json';
 onStage('room metadata');const panoramaInfo=JSON.parse(new TextDecoder().decode(await bytes(`./assets/${metadataFile}?v=21`,false)));
 checkCancelled();
 neutralPitch=pitch=targetPitch=(Number.isFinite(panoramaInfo.bedPitchDegrees)?panoramaInfo.bedPitchDegrees:-6)*DEG;
 const panoVariant=()=>{const desired=panoramaInfo.variants[quality==='desktop'?'desktop':memorySaving()&&panoramaInfo.variants.light?'light':isMobileDevice||memorySaving()?'mobile':'desktop'];return desired.width<=renderer.capabilities.maxTextureSize?desired:[...Object.values(panoramaInfo.variants)].filter(v=>v.width<=renderer.capabilities.maxTextureSize).sort((a,b)=>b.width-a.width)[0]||panoramaInfo.variants.mobile;};
 const panoURL=()=>`./assets/${panoVariant().file}?v=${panoramaInfo.version||4}`;
 const angularNotebook=panoramaInfo.hotspots?.notebook,angularGuitar=panoramaInfo.hotspots?.guitar;
 const bakedNotebook=Boolean(angularNotebook)||(panoramaInfo.bakedNotebook===true&&Array.isArray(panoramaInfo.notebookBoundsBlender));
 const expectedSizes=[[panoURL(),panoVariant().bytes],...(bakedNotebook?[]:[['./assets/notebook.glb',43768]]),...(angularGuitar?[]:[['./assets/guitar.glb',256488]])];
 for(const [url,total] of expectedSizes)resourceProgress.register(url,total);
 onStage('room assets');const [panoBytes,notebookBytes,guitarBytes]=await Promise.all([bytes(panoURL()),bakedNotebook?Promise.resolve(null):bytes('./assets/notebook.glb'),angularGuitar?Promise.resolve(null):bytes('./assets/guitar.glb')]);
 checkCancelled();
 onStage('room image');const texture=await textureFrom(panoBytes),geometry=new THREE.SphereGeometry(40,80,40);geometry.scale(-1,1,1);
 // The low-detail sphere must not occlude the more finely tessellated detail
 // patches at their edges. Foreground props still write their own depth.
 pano=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({map:texture,toneMapped:false,depthWrite:false}));pano.rotation.y=Math.PI*1.5;scene.add(pano);loadedAsset=panoURL();
 if(panoramaInfo.tiles)tiles=new PanoramaTiles({scene,camera,renderer,manifest:panoramaInfo.tiles,signal,invalidate,mobile:()=>isMobileDevice,light:memorySaving});
 function normalizeProp(gltf){const wrapper=new THREE.Group();wrapper.rotation.y=Math.PI;gltf.scene.position.sub(eye);wrapper.add(gltf.scene);scene.add(wrapper);return wrapper;}
 onStage('notebook');
 if(angularNotebook){
  notebook=createPanoramaHotspot(angularNotebook);scene.add(notebook);
  defs.find(d=>d.id==='notebook').anchor.copy(notebook.userData.panoramaAnchor);
 }else if(bakedNotebook){
  const bounds=panoramaInfo.notebookBoundsBlender,center=bounds.map(b=>(b[0]+b[1])/2),size=bounds.map(b=>b[1]-b[0]);
  notebook=new THREE.Mesh(new THREE.BoxGeometry(size[0]+.025,size[2]+.025,size[1]+.025),new THREE.MeshBasicMaterial({visible:false}));
  notebook.position.set(eye.x-center[0],center[2]-eye.y,center[1]+eye.z);scene.add(notebook);
  defs.find(d=>d.id==='notebook').anchor.copy(notebook.position).add(new THREE.Vector3(0,.065,0));
 }else{
 const ng=await cancellable(loader.parseAsync(notebookBytes,''),gltf=>disposeTree(gltf.scene));checkCancelled();
 // Attach each completed model before awaiting the next one so cancellation
 // also releases a prop that has already decoded.
 notebook=normalizeProp(ng);
 }
 onStage('guitar');
 notebook.userData.interaction='notebook';notebook.traverse(o=>{if(o.isMesh){o.userData.interaction='notebook';o.material.envMapIntensity=.65;}});targets.push(notebook);
 if(!bakedNotebook){
 const shadowCanvas=document.createElement('canvas');shadowCanvas.width=shadowCanvas.height=128;const ctx=shadowCanvas.getContext('2d'),gradient=ctx.createRadialGradient(64,64,5,64,64,62);gradient.addColorStop(0,'rgba(20,34,24,.25)');gradient.addColorStop(.55,'rgba(20,34,24,.12)');gradient.addColorStop(1,'rgba(20,34,24,0)');ctx.fillStyle=gradient;ctx.fillRect(0,0,128,128);
 notebookShadow=new THREE.Mesh(new THREE.PlaneGeometry(.43,.44),new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(shadowCanvas),transparent:true,depthWrite:false,toneMapped:false}));notebookShadow.rotation.x=-Math.PI/2;notebookShadow.position.set(-.193,-.63,-1.114);scene.add(notebookShadow);
 }
 if(angularGuitar){
  guitar=createPanoramaHotspot(angularGuitar);scene.add(guitar);
  defs.find(d=>d.id==='guitar').anchor.copy(guitar.userData.panoramaAnchor);
 }else{
  const gg=await cancellable(loader.parseAsync(guitarBytes,''),gltf=>disposeTree(gltf.scene));checkCancelled();guitar=normalizeProp(gg);
 }
 guitar.userData.interaction='guitar';guitar.traverse(o=>{if(o.isMesh){o.userData.interaction='guitar';const mats=Array.isArray(o.material)?o.material:[o.material];for(const m of mats)m.visible=false;}});targets.push(guitar);
 // Only the notebook and guitar navigate. The window is part of the view, with no zoom/focus target.
 function look(){camera.position.set(0,0,0);camera.rotation.set(pitch,yaw,0,'YXZ');camera.updateMatrixWorld();}
 function markerPositions(){camera.updateMatrixWorld();for(const d of defs){const p=d.anchor.clone().project(camera),x=(p.x+1)*innerWidth/2;const visible=interactive&&p.z>-1&&p.z<1&&Math.abs(p.x)<.96&&p.y>-.82&&p.y<.8&&clarity.progress>.65;d.element.hidden=!visible;d.element.classList.toggle('is-central',visible&&x+d.element.offsetWidth/2>=innerWidth*.25&&x-d.element.offsetWidth/2<=innerWidth*.75);if(visible){d.element.style.left=`${(p.x+1)*50}%`;d.element.style.top=`${(1-p.y)*50}%`;const label=d.element.querySelector('.label'),half=label.getBoundingClientRect().width/2,center=THREE.MathUtils.clamp(x,16+half,innerWidth-16-half);d.element.style.setProperty('--label-shift',`${center-x}px`);}}}
 function render(now){frame=null;if(disposed)return;const dt=lastFrame?Math.min(.05,(now-lastFrame)/1000):1/60;lastFrame=now;
  if(transition){const f=Math.min(1,(now-transition.start)/transition.duration),s=f*f*(3-2*f);yaw=THREE.MathUtils.lerp(transition.fromYaw,transition.toYaw,s);if(isMobileDevice)pitch=THREE.MathUtils.lerp(transition.fromPitch??pitch,neutralPitch,s);camera.fov=THREE.MathUtils.lerp(transition.fromFov,transition.toFov,s);camera.updateProjectionMatrix();look();if(f===1)transition=null;dirty=true;}
  let edgePanning=false;
  if(interactive&&!isMobileDevice&&!reducedMotion&&!down&&!transition&&edgeIntent){
   const next=THREE.MathUtils.clamp(targetYaw+edgeIntent*MOTION.desktopPanDegreesPerSecond*DEG*dt,-DESKTOP_LIMIT,DESKTOP_LIMIT);
   edgePanning=Math.abs(next-targetYaw)>.000001;targetYaw=next;
  }
  let easing=false;if(interactive&&!down&&!transition&&Math.abs(targetYaw-yaw)>.0001){yaw=THREE.MathUtils.lerp(yaw,targetYaw,1-Math.exp(-dt*6));if(Math.abs(targetYaw-yaw)<.0001)yaw=targetYaw;else easing=true;look();dirty=true;}
  if(interactive&&!down&&!transition&&Math.abs(targetPitch-pitch)>.0001){pitch=THREE.MathUtils.lerp(pitch,targetPitch,1-Math.exp(-dt*6));if(Math.abs(targetPitch-pitch)<.0001)pitch=targetPitch;else easing=true;look();dirty=true;}
  const tileAnimating=tiles?.update(now)===true;let focusing=false;if(focusStart&&clarity.active){const f=Math.min(1,(now-focusStart)/focusDuration);clarity.setFocus(1-f*f*(3-2*f));if(f>=1){focusStart=0;clarity.clear();onClarityChange(1);}else focusing=true;dirty=true;}if(tileAnimating)dirty=true;
  if(dirty){const t=performance.now();renderer.info.autoReset=false;renderer.info.reset();clarity.render(scene,camera);stats.renderMs.push(performance.now()-t);if(stats.renderMs.length>300)stats.renderMs.shift();stats.renderedFrames++;stats.drawCalls=renderer.info.render.calls;stats.triangles=renderer.info.render.triangles;stats.textureCount=renderer.info.memory.textures;markerPositions();dirty=false;}if(transition||easing||tileAnimating||focusing||edgePanning)invalidate();}
 function invalidate(){dirty=true;if(!frame&&!disposed)frame=requestAnimationFrame(render);}
 function setYaw(value){edgeIntent=0;yaw=targetYaw=THREE.MathUtils.clamp(value,-lookLimit(),lookLimit());transition=null;look();invalidate();}
 function setMobileLook(y,p,{immediate=false,automatic=false}={}){if(!(isMobileDevice||reducedMotion)||![y,p].every(Number.isFinite)||automatic&&(!interactive||reducedMotion||down))return false;transition=null;targetYaw=THREE.MathUtils.clamp(y*DEG,-MOBILE_LIMIT,MOBILE_LIMIT);targetPitch=neutralPitch+THREE.MathUtils.clamp(p,-MOTION.pitchLimit,MOTION.pitchLimit)*DEG;if(!automatic)controlRevision++;if(immediate){yaw=targetYaw;pitch=targetPitch;look();}invalidate();return true;}
 function setLookOffset(value,options={}){return setMobileLook(value,(targetPitch-neutralPitch)/DEG,options);}
 function holdCamera(){edgeIntent=0;targetYaw=yaw;targetPitch=pitch;transition=null;}
 function pointerParallax(x){if(reducedMotion||isMobileDevice)return;const normalized=THREE.MathUtils.clamp(x/innerWidth*2-1,-1,1),edge=Math.max(0,Math.abs(normalized)-MOTION.desktopEdgeStart)/(1-MOTION.desktopEdgeStart);if(edge===0){holdCamera();return;}edgeIntent=-Math.sign(normalized)*edge;invalidate();}
 function hit(e){const r=canvas.getBoundingClientRect();pointer.set((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2);raycaster.setFromCamera(pointer,camera);const hits=raycaster.intersectObjects(targets,true);for(const hit of hits){let o=hit.object;while(o){const id=o.userData.interaction;if(id)return {id:id==='music'?'guitar':id==='chapter'?'notebook':id,object:hit.object};o=o.parent;}}return null;}
 function pointerDown(e,panOnly=false){
  if(!interactive||e.button!==0||down||!e.isPrimary)return;
  canvas.focus({preventScroll:true});
  holdCamera();
  down={id:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,moved:false,panOnly,
   selection:!panOnly&&clarity.progress>.65?hit(e)?.id:null};
  canvas.setPointerCapture(e.pointerId);
 }
 function pointerMove(e){
  if(!interactive)return;
  if(down){
   if(e.pointerId!==down.id)return;
   if(!down.moved&&Math.hypot(e.clientX-down.x,e.clientY-down.y)<=4)return;
   down.moved=true;
   const dx=e.clientX-down.lastX,dy=e.clientY-down.lastY;
   if(isMobileDevice||reducedMotion){
    setMobileLook(targetYaw/DEG+dx*.12,(targetPitch-neutralPitch)/DEG-dy*.10,{immediate:true});
   }else{
    setYaw(yaw+dx*.12*DEG);
   }
   canvas.style.cursor='grabbing';
   down.lastX=e.clientX;down.lastY=e.clientY;
   return;
  }
  const result=clarity.progress>.65?hit(e):null;hoverID=result?.id;
  if(hoverID)holdCamera();else if(e.pointerType==='mouse')pointerParallax(e.clientX);
  canvas.style.cursor=hoverID?'pointer':'grab';for(const d of defs)d.element.classList.toggle('reveal',d.id===hoverID);
 }
 function pointerUp(e){
  if(!down||e.pointerId!==down.id)return;
  const {moved,selection,panOnly}=down;
  down=null;
  if(!interactive)return;
  const target=!panOnly&&clarity.progress>.65?hit(e)?.id:null;
  hoverID=target;
  canvas.style.cursor=target?'pointer':'grab';
  if(moved||panOnly){
   holdCamera();
  }else if(selection||target){
   onSelect(selection||target);
  }else if(e.pointerType==='mouse')pointerParallax(e.clientX);
 }
 function cancelPointer(e){
  if(down?.id!==e.pointerId)return;
  down=null;holdCamera();canvas.style.cursor='grab';
 }
 function wheelLook(e){
  if(!interactive||down||e.ctrlKey||e.metaKey||e.altKey)return;
  // A side swipe and an ordinary mouse wheel both turn the view. Browsers
  // report distances in pixels, lines or pages depending on the device.
  const unit=e.deltaMode===1?16:e.deltaMode===2?canvas.clientWidth:1;
  const delta=Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY;
  if(!delta)return;
  e.preventDefault();
  controlRevision++;
  setYaw(yaw-delta*unit*.12*DEG);
 }
 canvas.addEventListener('pointerdown',pointerDown);canvas.addEventListener('pointermove',pointerMove);canvas.addEventListener('pointerup',pointerUp);
 canvas.addEventListener('pointercancel',cancelPointer);canvas.addEventListener('lostpointercapture',cancelPointer);
 canvas.addEventListener('wheel',wheelLook,{passive:false});
 // The overlay labels share this scene. Leaving the canvas for one must not recenter it.
 canvas.addEventListener('pointerleave',holdCamera);
 function keyLook(e){
  if(!interactive||e.altKey||e.ctrlKey||e.metaKey)return;
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
   e.preventDefault();
   setYaw(yaw+(e.key==='ArrowLeft'?1:-1)*2*DEG);
  }else if(e.key==='Home'){
   e.preventDefault();
   api.reset(true);
  }
 }
 canvas.addEventListener('keydown',keyLook);
 canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();if(disposed)return;stats.failures.push('WebGL context lost');onFailure('WebGL context lost');});
 function resize(){edgeIntent=0;if(innerWidth<1||innerHeight<1)return;renderer.setPixelRatio(pixelRatio());renderer.setSize(innerWidth,innerHeight);camera.aspect=innerWidth/innerHeight;if(!isMobileDevice&&!reducedMotion)pitch=targetPitch=neutralPitch;camera.updateProjectionMatrix();yaw=THREE.MathUtils.clamp(yaw,-lookLimit(),lookLimit());targetYaw=THREE.MathUtils.clamp(targetYaw,-lookLimit(),lookLimit());look();clarity.resize();invalidate();}
 addEventListener('resize',resize);removeResize=()=>removeEventListener('resize',resize);look();invalidate();
 const api={stats,wheelLook,keyLook,startGuidePan:event=>pointerDown(event,true),setYaw,setLookOffset,setMobileLook,holdView:holdCamera,snapshot:()=>({yaw,targetYaw,hoverTarget:hoverID||null,pitch,targetPitch,neutralPitch,controlRevision,dragging:Boolean(down),mode:'rendered',bakedNotebook,notebookProxy:bakedNotebook&&notebook?.isMesh===true,fov:camera.fov,position:camera.position.toArray(),quaternion:camera.quaternion.toArray(),blurred:clarity.active,revealProgress:clarity.progress,parallaxLimitDegrees:isMobileDevice?MOTION.yawLimit:MOTION.desktopYawLimit}),
  displayInfo:()=>({viewport:[innerWidth,innerHeight],devicePixelRatio,renderPixelRatio:renderer.getPixelRatio(),buffer:renderer.getDrawingBufferSize(new THREE.Vector2()).toArray(),image:[pano.material.map.image.width,pano.material.map.image.height],asset:loadedAsset,visual:panoramaInfo.visual||'blender',tiles:tiles?.snapshot()||null,blurStrength:clarity.active?clarity.strength:0,maxTextureSize:renderer.capabilities.maxTextureSize,verticalFov:camera.fov,horizontalFov:2*Math.atan(Math.tan(camera.fov*DEG/2)*camera.aspect)/DEG}),
  setInteractive(value){interactive=value;if(!value&&down){const id=down.id;down=null;if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);}holdCamera();canvas.tabIndex=value?0:-1;markerPositions();},
  setReducedMotion(value){reducedMotion=value;holdCamera();},
  recoverFocus(duration=1200){focusStart=performance.now();focusDuration=duration;invalidate();},
  resetClarity(){focusStart=0;clarity.reset();onClarityChange(0);invalidate();},
  clearView(){focusStart=0;clarity.clear();onClarityChange(1);invalidate();},
  setExposure(value){if(pano)pano.material.color.setScalar(value);tiles?.setExposure(value);invalidate();},
  reset(immediate=false){edgeIntent=0;targetYaw=0;targetPitch=neutralPitch;controlRevision++;if(immediate)pitch=neutralPitch;if(immediate){camera.fov=67;camera.updateProjectionMatrix();setYaw(0);}else{transition={fromYaw:yaw,fromPitch:pitch,toYaw:0,fromFov:camera.fov,toFov:67,start:performance.now(),duration:650};invalidate();}},
  revealObjects(ms=5000){for(const d of defs)d.element.classList.add('reveal');setTimeout(()=>{for(const d of defs)d.element.classList.remove('reveal');},ms);},
  async setQuality(value){
   const revision=++qualityRevision;quality=value;const url=panoURL();
   try{
    const b=await bytes(url,false),t=await textureFrom(b);
    if(disposed||revision!==qualityRevision){t.dispose();return;}
    const old=pano.material.map;pano.material.map=t;loadedAsset=url;committedQuality=value;old.dispose();tiles?.setQuality();resize();
   }catch(error){if(!disposed&&revision===qualityRevision){quality=committedQuality;tiles?.setQuality();resize();}throw error;}
  },
  dispose:cleanup
 };return api;
 }catch(error){cleanup();throw error;}
}
