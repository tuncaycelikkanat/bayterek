// The water of the looks from the future, as it was approved in the demo.
//
// S is the look: 0 Orbit, 1 Liquid chrome, 2 Plasma, 3 Inside the drop. B has the place,
// the radius and the wobble of each drop, and C its color and light. Near drops grow
// together within K pixels. P is 1 while the soft background is drawn into G.

/** The M of the shader. */
export const MAX_DROPS = 64;

export const VERTEX = `#version 300 es
void main(){vec2 p=vec2(gl_VertexID%2,gl_VertexID/2)*4.-1.;gl_Position=vec4(p,0,1);}`;

export const FRAGMENT = `#version 300 es
precision highp float;out vec4 o;const int M=64;
uniform vec4 B[M],C[M];uniform int n;uniform vec2 R,ct;uniform float t,K,dv,mr;uniform int S,P;uniform sampler2D G;uniform vec3 mc;
float h(vec2 p){vec3 a=fract(vec3(p.xyx)*.1031);a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1)),f.x),f.y);}
float fb(vec2 p){return ns(p)*.55+ns(p*2.1+7.)*.3+ns(p*4.3+3.)*.15;}
vec3 film(float x){return .5+.5*cos(6.2832*(x+vec3(0.,.33,.67)));}
vec3 base(vec2 p){vec2 u=(p-ct)/R.y;
 if(S==0){float a=fb(u*2.2+vec2(t*.01,0));vec3 c=mix(vec3(.010,.014,.035),vec3(.05,.07,.20),a*a*1.5);c+=vec3(.20,.06,.34)*pow(fb(u*1.5-4.),4.)*1.9;
  c+=vec3(.05,.30,.45)*exp(-dot(u,u)*7.);return c;}
 if(S==1){vec3 c=mix(vec3(.80,.83,.89),vec3(.97,.975,.99),smoothstep(.75,-.1,length(u-vec2(-.1,.25))));float w=sin(u.x*5.+u.y*8.+fb(u*2.)*5.);c+=(film(w*.12+u.x*.4)-.5)*.055;return c;}
 if(S==2){vec3 c=vec3(.006,.020,.022);
  c+=vec3(.0,.13,.11)*exp(-dot(u,u)*3.);return c;}
 float a=fb(u*1.7+vec2(t*.015,t*.01));vec3 c=mix(vec3(.045,.03,.15),vec3(.19,.08,.36),a);c+=vec3(.62,.18,.50)*pow(a,3.)*.75;c+=vec3(.08,.28,.62)*exp(-dot(u-vec2(-.3,-.3),u-vec2(-.3,-.3))*3.);return c;}
// The soft part is drawn once a frame at half the size; only stars and the grid are drawn sharp.
vec3 bg(vec2 p){vec3 c=texture(G,vec2(p.x,R.y-p.y)/R).rgb;c*=c;
 if(S==0){vec2 g=floor(p/7.);float s=h(g);if(s>.9965)c+=h(g+3.)*vec3(.7,.85,1.)*smoothstep(3.5,0.,length(fract(p/7.)*7.-2.-3.*vec2(h(g+5.),h(g+8.))));}
 if(S==2){vec2 u=(p-ct)/R.y,g=abs(fract(p/46.)-.5)*46.;c+=vec3(.05,.42,.34)*smoothstep(1.,0.,min(23.-g.x,23.-g.y))*.20*exp(-dot(u,u)*1.6);}
 return c;}
vec3 env(vec3 r){float a=atan(r.x,r.z),y=r.y;
 if(S==1){float b=smoothstep(-.85,-.35,y);vec3 c=mix(vec3(.30,.32,.38),vec3(.96),b);c*=1.-.72*smoothstep(.10,0.,abs(y+.42+.10*sin(a*2.)));c+=smoothstep(.55,.8,y)*.5;c=mix(c,film(y*.5+a*.2)*vec3(1.05),.16);return c;}
 vec3 A=S==0?vec3(.25,.85,1.):S==2?vec3(.2,1.,.78):vec3(1.,.62,.90),D=S==0?vec3(.75,.35,1.):S==2?vec3(.1,.5,.5):vec3(.45,.60,1.);
 vec3 c=mix(vec3(.01,.02,.05),D*.20,smoothstep(-1.,1.,y));c+=A*1.7*smoothstep(.07,.0,abs(y-.80+.10*a*a))*smoothstep(1.25,.5,abs(a+.35));
 c+=D*1.3*smoothstep(.10,0.,abs(y+.84-.08*a*a))*smoothstep(1.3,.3,abs(a-.4));c+=vec3(1.)*smoothstep(.15,.08,length(vec2(a+.85,y-.60)*vec2(.55,1.)));return c;}
void main(){if(P==1){vec2 s=gl_FragCoord.xy*2.;o=vec4(sqrt(base(vec2(s.x,R.y-s.y)))+(h(s)-.5)/200.,1);return;}
 vec2 p=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y);
 float e=0.,mn=1e5;vec2 g=vec2(0);float rr=0.;vec4 col=vec4(0);vec3 halo=vec3(0);float sh=0.;
 for(int i=0;i<M;i++){if(i>=n)break;vec4 b=B[i];vec2 q=p-b.xy;float l=length(q)+1e-4,d=l-b.z;if(d>b.z*5.+60.)continue;if(abs(d)<b.z+30.)d-=b.z*.007*sin(3.*atan(q.y,q.x)+t*1.3+float(i)*2.)*b.w;
  mn=min(mn,d);float w=exp(-clamp(d/K,-30.,30.));e+=w;g+=w*q/l;rr+=w*b.z;col+=w*C[i];
  halo+=C[i].rgb*exp(-max(d,0.)/(b.z*.55+6.))*(.35+C[i].a);vec2 k=q-vec2(b.z*.25,b.z*.55);sh=max(sh,smoothstep(b.z*1.25,b.z*.45,length(k)));}
 float d=-K*log(max(e,1e-12));g/=max(e,1e-12);rr/=max(e,1e-12);col/=max(e,1e-12);
 vec3 c=bg(p);
 // The open folder as a membrane around everything.
 if(S==3){vec2 q=(p-ct);float an=atan(q.y,q.x),l=length(q/vec2(1.16,1.))-mr*(1.+.008*sin(2.*an+t*.5)+.004*sin(5.*an-t*.4));
  float ins=smoothstep(1.,-1.,l),rim=exp(-abs(min(l,0.))/(mr*.085))*ins;c*=mix(.42,1.,ins);vec2 nn=normalize(q);
  c=mix(c,bg(p-nn*rim*130.)*1.3,rim);c+=film(an/6.28318+rim*.9+t*.02)*rim*rim*.85;c+=vec3(1.,.9,1.)*exp(-abs(l+3.)/1.6)*.75;
  c+=vec3(1)*smoothstep(.11,0.,abs(an+2.25+.0))*smoothstep(7.,0.,abs(l+mr*.055))*.9;c+=mc*exp(-abs(l)/40.)*(1.-ins)*.3;}
 if(S==1)c*=1.-.30*sh*smoothstep(-2.,6.,d);else c+=halo*(S==2?.34:S==0?.17:.14)*smoothstep(-1.,2.,d);
 float aa=smoothstep(.9,-.9,d);
 if(aa>0.){float q=clamp(1.+d/rr,0.,1.);float nz=sqrt(max(1.-q*q,0.));vec2 nx=g*q;nx+=(vec2(ns(p*.03+t*.35),ns(p*.03+9.-t*.3))-.5)*.10*nz;
  vec3 N=normalize(vec3(nx.x,-nx.y,nz+.02));vec3 r=reflect(vec3(0,0,-1),N);float f=.05+.95*pow(1.-N.z,3.2);
  vec2 rf=-nx*(1.-nz)*rr*1.15;vec3 w;if(S!=1)r=N;
  vec3 tr=vec3(bg(p+rf).r,bg(p+rf*1.07).g,bg(p+rf*1.14).b);vec3 T=film(N.z*1.25+fb(p*.006+t*.04)*.9+N.y*.25);
  if(S==0){w=tr*.9+col.rgb*(.16+.85*pow(1.-nz,1.4))+col.rgb*col.a*.22;float cst=pow(max(dot(normalize(vec3(.45,-.75,.35)),N),0.),5.);w+=col.rgb*cst*1.5;w=mix(w,env(r)+T*.7,clamp(f*.75,0.,1.));w+=env(r)*.75;}
  else if(S==1){vec3 me=env(r);w=mix(me,me*mix(vec3(1.),col.rgb*1.2+.05,.88),.96);w=mix(w,T*1.1,.05+.42*f);w=mix(w,tr*1.02,.20*nz);w+=pow(max(dot(N,normalize(vec3(-.45,.6,.65))),0.),60.)*.9;}
  else if(S==2){vec2 pu=nx*1.7;float a=fb(pu*1.6+vec2(t*.22,-t*.16)+col.rg*9.),pl=smoothstep(.10,.0,abs(a-.5))*nz;w=vec3(.004,.016,.018)+col.rgb*(.13+.95*pl*pl+1.15*pow(1.-nz,3.));w*=mix(1.,.45,exp(-dot(nx,nx)*9.));w+=env(r)*(.25+f*.5);}
  else{w=tr*.95+col.rgb*(.34*nz+.35);float cst=pow(max(dot(normalize(vec3(.4,-.8,.4)),N),0.),4.);w+=(col.rgb+.15)*cst*.65;w=mix(w,T,.03+.55*f);w+=env(r)*.6;}
  w+=(S==1?vec3(.35,.2,1.):S==3?vec3(.5,.35,.5):vec3(1.))*max(col.a-.4,0.)*pow(1.-nz,2.)*.9;c=mix(c,w,aa);}
 if(S!=1)c=c/(1.+c*.22);c+=(h(p+fract(t))-.5)*.012;o=vec4(c,1);}`;
