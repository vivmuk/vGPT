// The lagoon: one fragment shader behind the interface. Its level follows how far
// a run has gone, and its surface answers touch, voice and finished work.
const FRAG = `precision highp float;
uniform vec2 R; uniform float S,T,L,E,D; uniform vec3 P[5];
float h(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*45758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float surf(float x){
  float y=L+sin(x*.0052+T*.31)*(5.+9.*E)+sin(x*.0121-T*.52)*(2.5+8.*E)+sin(x*.031+T*1.3)*(.6+4.*E);
  for(int i=0;i<5;i++){float a=T-P[i].y,d=abs(x-P[i].x)-a*230.;if(P[i].z>0.&&a>0.)y-=P[i].z*17.*cos(d*.05)*exp(-d*d*.0006)*exp(-a*1.5);}
  return y;}
vec3 pal(float x){ // the watercolour in the logo: lagoon, periwinkle, lilac, coral, apricot
  x=fract(x)*6.;
  vec3 a=mix(vec3(.70,.85,.95),vec3(.035,.13,.23),D),b=mix(vec3(.72,.755,.98),vec3(.08,.09,.33),D),c=mix(vec3(.87,.77,.95),vec3(.19,.07,.30),D),
  d=mix(vec3(.995,.80,.745),vec3(.36,.11,.13),D),e=mix(vec3(.995,.895,.77),vec3(.27,.14,.05),D),f=mix(vec3(.95,.955,.975),vec3(.03,.04,.10),D);
  vec3 r=mix(a,b,smoothstep(0.,1.,x)); r=mix(r,c,smoothstep(1.,2.,x)); r=mix(r,d,smoothstep(2.,3.,x)); r=mix(r,e,smoothstep(3.,4.,x)); r=mix(r,f,smoothstep(4.,5.,x)); return mix(r,a,smoothstep(5.,6.,x));}
void main(){
  vec2 p=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)*S; float d=p.y-surf(p.x);
  if(d<-3.){gl_FragColor=vec4(0);return;}
  float w=n(p*vec2(.0036,.0062)+vec2(T*.05,-T*.035)), w2=n(p*vec2(.009,.021)+w*3.-T*.05);
  float th=d*.0011+w*.82+w2*.2+T*.012; vec3 film=pal(th);
  // light raking across the swell gives the surface its silk
  float sheen=w2-n(p*vec2(.009,.021)+vec2(.10,.16)+w*3.-T*.05);
  float depth=smoothstep(0.,260.,d);
  // depth soundings: fine contour lines that crowd together near the surface
  float c=fract(sqrt(max(d,0.)*.16+w*7.)+.5), fine=1.-smoothstep(0.,.055,abs(c-.5));
  vec3 col=film*(1.-depth*mix(.05,.3,D))+sheen*mix(.42,.30,D)+fine*mix(.10,.05,D);
  float edge=exp(-d*d*.32); col=mix(col,mix(vec3(1.),vec3(.95,.9,.98),D),edge*.85);
  float under=exp(-pow(d-5.,2.)*.06)*(1.-D); col-=under*vec3(.13,.11,.04);
  float a=smoothstep(-1.5,.8,d)*mix(.74,1.,smoothstep(0.,150.,d));
  gl_FragColor=vec4(clamp(col,0.,1.)*a,a);}`;

const still = matchMedia('(prefers-reduced-motion: reduce)');
const s = { level: 0, to: null, energy: 0, push: 0, base: 0.06, drops: [], next: 0, dark: 0, draw: null };
const t0 = performance.now(), now = () => (performance.now() - t0) / 1000;

export const water = {
  /** Where the surface should rest, in CSS px from the top. */
  level(y) { s.to = y; if (s.level === 0 || still.matches) s.level = y; poke(); },
  /** Resting agitation: 0 is a flat calm, 1 is a storm. */
  mood(v) { s.base = v; poke(); },
  stir(v) { s.push = Math.min(1, Math.max(s.push, v)); poke(); },
  drop(x, force = 1) { if (still.matches) return; s.drops[s.next++ % 5] = [x, now(), force]; poke(); },
  theme(dark) { s.dark = dark ? 1 : 0; poke(); },
};
let queued = false, last = 0;
function poke() { if (!queued && s.draw && !document.hidden) { queued = true; requestAnimationFrame(tick); } }
function tick(ms) {
  queued = false; if (!s.draw) return;
  if (ms - last < 30 && !still.matches) return poke(); // ~30 fps is plenty for water, and kind to batteries
  last = ms;
  s.level += ((s.to ?? s.level) - s.level) * 0.055; s.push *= 0.93;
  s.energy += (Math.min(1, s.base + s.push) - s.energy) * 0.09;
  s.draw(); if (!still.matches) poke();
}

export function fill(canvas) {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) { canvas.classList.add('flat'); return; }
  const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); return x; };
  let u;
  const setup = () => {
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, 'attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}')); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { canvas.classList.add('flat'); return false; }
    gl.useProgram(p); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.bindAttribLocation(p, 0, 'a'); gl.vertexAttribPointer(gl.getAttribLocation(p, 'a'), 2, gl.FLOAT, false, 0, 0);
    u = Object.fromEntries(['R', 'S', 'T', 'L', 'E', 'D', 'P'].map(k => [k, gl.getUniformLocation(p, k)])); return true;
  };
  if (!setup()) return;
  const k = Math.min(devicePixelRatio || 1, 2) * (innerWidth > 1000 ? 0.7 : 0.8);
  const size = () => { canvas.width = innerWidth * k; canvas.height = innerHeight * k; gl.viewport(0, 0, canvas.width, canvas.height); poke(); };
  s.draw = () => {
    gl.uniform2f(u.R, canvas.width, canvas.height); gl.uniform1f(u.S, 1 / k); gl.uniform1f(u.T, still.matches ? 4 : now()); gl.uniform1f(u.L, s.level); gl.uniform1f(u.E, s.energy); gl.uniform1f(u.D, s.dark);
    gl.uniform3fv(u.P, new Float32Array(Array.from({ length: 5 }, (_, i) => s.drops[i] || [0, 0, 0]).flat()));
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); s.draw = null; });
  canvas.addEventListener('webglcontextrestored', () => location.reload());
  addEventListener('resize', size); document.addEventListener('visibilitychange', poke); size();
}

/** Headline whose letters widen as a swell passes beneath them, or under a finger. */
export function swell(node, lines) {
  const letters = [];
  node.setAttribute('aria-label', lines.join(' '));
  node.replaceChildren(...lines.map((l) => {
    const row = document.createElement('span'); row.className = 'swell'; row.setAttribute('aria-hidden', 'true');
    for (const ch of l) { const x = document.createElement('span'); x.textContent = ch === ' ' ? '\u00a0' : ch; row.append(x); if (ch !== ' ') letters.push(x); }
    return row;
  }));
  if (still.matches) return;
  let touch = null, seen = 0;
  node.addEventListener('pointermove', e => { touch = e.clientX; }); node.addEventListener('pointerleave', () => { touch = null; });
  const w = letters.map(() => 100);
  const step = (ms) => {
    if (!node.isConnected) { if (seen) return; } else seen = 1;
    if (ms - last2 > 32) {
      last2 = ms; const t = now(), at = touch == null ? null : letters.map(l => { const r = l.getBoundingClientRect(); return r.left + r.width / 2; });
      letters.forEach((l, i) => {
        const goal = at ? 78 + 72 * Math.exp(-((at[i] - touch) ** 2) / 3200) : 100 + 30 * Math.sin(i * 0.62 - t * 1.1);
        w[i] += (goal - w[i]) * 0.14; l.style.fontStretch = `${w[i].toFixed(1)}%`;
      });
    }
    requestAnimationFrame(step);
  };
  let last2 = 0; requestAnimationFrame(step);
}
