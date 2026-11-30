import * as THREE from 'three';

// The awakening shifts the whole camera image from soft to sharp.
export class ClarityVeil {
 constructor(renderer){
  this.renderer=renderer;this.active=false;
  this.target=new THREE.WebGLRenderTarget(1,1,{depthBuffer:true,stencilBuffer:false});
  this.blurTarget=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false,stencilBuffer:false});
  this.verticalTarget=new THREE.WebGLRenderTarget(1,1,{depthBuffer:false,stencilBuffer:false});
  this.material=new THREE.ShaderMaterial({
   uniforms:{image:{value:this.target.texture},blurredImage:{value:this.verticalTarget.texture},strength:{value:1}},
   depthTest:false,depthWrite:false,
   vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
   fragmentShader:`uniform sampler2D image,blurredImage;uniform float strength;varying vec2 vUv;
    void main(){
     vec4 sharp=texture2D(image,vUv);
     gl_FragColor=vec4(mix(sharp.rgb,texture2D(blurredImage,vUv).rgb,strength),1.);
     #include <tonemapping_fragment>
     #include <colorspace_fragment>
    }`
  });
  this.blurMaterial=new THREE.ShaderMaterial({
   uniforms:{image:{value:this.target.texture},direction:{value:new THREE.Vector2(1,0)}},depthTest:false,depthWrite:false,toneMapped:false,
   vertexShader:this.material.vertexShader,
   fragmentShader:`uniform sampler2D image;uniform vec2 direction;varying vec2 vUv;
    void main(){
     vec3 blurred=vec3(0.);float sum=0.;
     for(int i=-12;i<=12;i++){
      float offset=float(i),weight=exp(-offset*offset/50.);
      blurred+=texture2D(image,vUv+direction*offset).rgb*weight;sum+=weight;
     }
     gl_FragColor=vec4(blurred/sum,1.);
    }`
  });
  this.scene=new THREE.Scene();this.camera=new THREE.Camera();this.quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.material);this.scene.add(this.quad);
  this.clear();
 }
 resize(){
  const size=this.active?this.renderer.getDrawingBufferSize(new THREE.Vector2()):new THREE.Vector2(1,1);this.target.setSize(size.x,size.y);
  const blurScale=Math.min(640/size.x,640/size.y,1);this.blurTarget.setSize(Math.max(1,Math.round(size.x*blurScale)),Math.max(1,Math.round(size.y*blurScale)));
  this.verticalTarget.setSize(this.blurTarget.width,this.blurTarget.height);
 }
 get progress(){return 1-this.strength;}
 setFocus(value){this.strength=Math.max(0,Math.min(1,value));this.material.uniforms.strength.value=this.strength;}
 reset(){this.active=true;this.setFocus(1);this.resize();}
 clear(){this.active=false;this.setFocus(0);this.resize();}
 render(scene,camera){
  if(!this.active){this.renderer.setRenderTarget(null);this.renderer.render(scene,camera);return;}
  this.renderer.setRenderTarget(this.target);this.renderer.render(scene,camera);
  this.quad.material=this.blurMaterial;this.blurMaterial.uniforms.image.value=this.target.texture;this.blurMaterial.uniforms.direction.value.set(1/this.blurTarget.width,0);this.renderer.setRenderTarget(this.blurTarget);this.renderer.render(this.scene,this.camera);
  this.blurMaterial.uniforms.image.value=this.blurTarget.texture;this.blurMaterial.uniforms.direction.value.set(0,1/this.blurTarget.height);this.renderer.setRenderTarget(this.verticalTarget);this.renderer.render(this.scene,this.camera);
  this.quad.material=this.material;this.renderer.setRenderTarget(null);this.renderer.render(this.scene,this.camera);
 }
 dispose(){this.target.dispose();this.blurTarget.dispose();this.verticalTarget.dispose();this.material.dispose();this.blurMaterial.dispose();this.quad.geometry.dispose();}
}
