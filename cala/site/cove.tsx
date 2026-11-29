"use client";
import { useEffect, useRef } from "react";
import { observe } from "./motion-client";

export type Moment = "dawn" | "day" | "sunset" | "night";

/* Shallow and deep water at each time of the day. */
const palette: Record<Moment, [number[], number[]]> = {
  dawn: [[0.87, 0.9, 0.87], [0.66, 0.82, 0.79]],
  day: [[0.76, 0.89, 0.86], [0.47, 0.73, 0.7]],
  sunset: [[0.95, 0.89, 0.83], [0.89, 0.78, 0.71]],
  night: [[0.6, 0.74, 0.73], [0.33, 0.55, 0.54]],
};

const vertex = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

/* A cove seen from above: sand under the headline, water under the phone. The
   foam line laps slowly; `s` carries the ripples (slope in xy, height in z).
   port: 0 wide screen, 1 narrow with the water below, -1 narrow with it above. */
const fragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 r;uniform float t;uniform vec3 wa,wb;uniform float port;uniform sampler2D s;uniform vec3 dec;
float h(vec2 q){q=fract(q*vec2(123.34,345.45));q+=dot(q,q+34.345);return fract(q.x*q.y);}
float n(vec2 q){vec2 i=floor(q),f=fract(q);f=f*f*(3.-2.*f);
 return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float ca(vec2 q){vec2 w=vec2(n(q*.9+t*.16),n(q*.9+vec2(7.3,2.1)-t*.14));
 float a=n(q*1.9+w*1.9+t*.1),b=n(q*2.1-w*1.7+vec2(3.7,9.2)-t*.12);
 return pow(clamp(1.-abs(a-b)*2.6,0.,1.),5.);}
void main(){
 vec2 uv=gl_FragCoord.xy/r;float as=r.x/r.y;vec2 q=vec2(uv.x*as,uv.y);
 vec3 rp=texture2D(s,uv).xyz*dec.x+dec.y;
 float f=mix(uv.x-.565+.11*uv.y,port<0.?uv.y-.47+.05*uv.x:.5-uv.y+.05*uv.x,abs(port));
 f+=(n(q*2.1+t*.045)-.5)*.1+(n(q*6.+vec2(t*.07,-t*.05))-.5)*.022;
 f+=sin(t*.42)*.014+clamp(rp.z,-.6,.6)*.02;
 vec3 sand=vec3(.961,.949,.918);
 float wet=smoothstep(-.075,-.004,f)*(1.-smoothstep(-.004,.01,f));
 vec3 c=mix(sand,sand*vec3(.945,.93,.905),wet*.75);
 float w=smoothstep(-.004,.012,f);
 if(w>0.){
  float dp=smoothstep(0.,.42,f);
  vec3 sea=mix(mix(sand,wa,.82),mix(wa,wb,.62),dp);
  float k=ca(q*3.9+rp.xy*.55)*smoothstep(.0,.16,f);
  sea+=vec3(.2,.17,.13)*k*(1.-dp*.35);
  float sh=dot(rp.xy,vec2(.62,.78));
  sea+=vec3(.95,1.,.97)*clamp(sh,-.22,.4)*.62+vec3(.1)*max(rp.z,0.)*.5;
  c=mix(c,sea,w);
 }
 float br=smoothstep(.34,.72,n(q*11.+vec2(t*.11,t*.06)));
 float fo=smoothstep(.013,.0,abs(f-.006))*(.45+.55*br);
 fo+=smoothstep(.006,.0,abs(f-.045-.012*sin(t*.42+1.)))*br*.55;
 fo+=smoothstep(.005,.0,abs(f-.088-.016*sin(t*.36+2.)))*br*.3;
 c=mix(c,vec3(1.,.995,.975),clamp(fo,0.,1.)*.95);
 gl_FragColor=vec4(c,1.);
}`;

/**
 * The surface of the water: a small wave equation on the CPU (a few thousand
 * cells, ~0.2 ms per frame) uploaded as a texture.
 */
class Surface {
  readonly cells: Float32Array;
  private now: Float32Array;
  private before: Float32Array;
  private rest = 0;
  /** True while there is still something moving. */
  awake = false;
  /** Moving enough to deserve every frame. */
  lively = false;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.now = new Float32Array(w * h);
    this.before = new Float32Array(w * h);
    this.cells = new Float32Array(w * h * 4);
  }
  /** Pushes the water down around a point (cell units). */
  drop(cx: number, cy: number, radius: number, force: number) {
    const { w, h, now } = this;
    const x0 = Math.max(2, Math.floor(cx - radius * 2));
    const x1 = Math.min(w - 3, Math.ceil(cx + radius * 2));
    const y0 = Math.max(2, Math.floor(cy - radius * 2));
    const y1 = Math.min(h - 3, Math.ceil(cy + radius * 2));
    const k = 1 / (radius * radius);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
        now[y * w + x] -= force * Math.exp(-d * k);
      }
    this.awake = true;
  }
  /** Fixed steps of 1/120 s, whatever the frame rate. */
  advance(dt: number) {
    if (!this.awake) return false;
    this.rest = Math.min(this.rest + dt, 0.05);
    const { w, h } = this;
    let energy = 0;
    while (this.rest >= 1 / 120) {
      this.rest -= 1 / 120;
      const a = this.now;
      const b = this.before;
      energy = 0;
      for (let y = 1; y < h - 1; y++) {
        let i = y * w + 1;
        for (let x = 1; x < w - 1; x++, i++) {
          const v = (a[i] * 2 - b[i] + (a[i - 1] + a[i + 1] + a[i - w] + a[i + w] - a[i] * 4) * 0.24) * 0.9865;
          b[i] = v;
          energy = Math.max(energy, v < 0 ? -v : v);
        }
      }
      this.now = b;
      this.before = a;
    }
    if (energy) this.lively = energy > 0.12;
    if (energy && energy < 0.006) {
      this.now.fill(0);
      this.before.fill(0);
      this.awake = this.lively = false;
    }
    const { cells } = this;
    const a = this.now;
    for (let y = 1; y < h - 1; y++)
      for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
        cells[i * 4] = a[i - 1] - a[i + 1];
        cells[i * 4 + 1] = a[i - w] - a[i + w];
        cells[i * 4 + 2] = a[i];
      }
    return true;
  }
}

/**
 * Background of the hero and of the panel's welcome guide (WebGL, no library).
 * The water only ripples when `beat` changes: the phone moved on to another
 * hour. It draws at half size, 30 fps on its own and 60 while it ripples. It
 * stops out of sight and gives up by itself on slow graphics; the CSS gradient
 * underneath is the fallback.
 */
export function Cove({
  moment,
  beat,
  playing,
  shore = "above",
}: {
  moment: Moment;
  beat: number;
  playing: boolean;
  /** Where the sand is on narrow screens. Wide ones always have it on the left. */
  shore?: "above" | "below";
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ moment, beat, playing, wake: () => {} });
  useEffect(() => {
    Object.assign(live.current, { moment, beat, playing });
    live.current.wake();
  }, [moment, beat, playing]);

  useEffect(() => {
    const el = canvas.current;
    const area = el?.parentElement;
    if (!el || !area) return;
    const options: WebGLContextAttributes = { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power" };
    const gl2 = el.getContext("webgl2", options);
    const gl = gl2 ?? (el.getContext("webgl", options) as WebGLRenderingContext | null);
    if (!gl) return;
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    const at = (name: string) => gl.getUniformLocation(program, name);
    const u = { r: at("r"), t: at("t"), wa: at("wa"), wb: at("wb"), port: at("port"), dec: at("dec") };
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    ])
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    // WebGL 2 reads half floats; WebGL 1 gets the same numbers in bytes.
    gl.uniform3f(u.dec, gl2 ? 1 : 4, gl2 ? 0 : -2.008, 0);

    const narrow = shore === "above" ? 1 : -1;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shallow = [...palette[live.current.moment][0]];
    const deep = [...palette[live.current.moment][1]];
    let surface = new Surface(8, 8);
    let bytes: Uint8Array | null = null;
    let scale = 0.5;
    let time = 12;
    let seen = live.current.beat;
    /** Rings still to come: seconds left and strength. */
    const rings: { wait: number; force: number }[] = [];
    const box = { x: 0, y: 0, w: 1, h: 1 };
    const phone = { x: 0, y: 0 };
    let visible = false;
    let frame = 0;
    let last = 0;
    let slow = 0;
    let tired = false;

    const upload = () => {
      const { w, h, cells } = surface;
      if (gl2) gl2.texImage2D(gl2.TEXTURE_2D, 0, gl2.RGBA16F, w, h, 0, gl2.RGBA, gl2.FLOAT, cells);
      else {
        bytes ??= new Uint8Array(cells.length);
        for (let i = 0; i < cells.length; i++) bytes[i] = Math.max(0, Math.min(255, cells[i] * 63.75 + 128));
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      }
    };
    /** Returns whether the canvas changed (resizing it clears it). */
    const size = () => {
      const rect = el.getBoundingClientRect();
      box.x = rect.left + window.scrollX;
      box.y = rect.top + window.scrollY;
      box.w = Math.max(1, rect.width);
      box.h = Math.max(1, rect.height);
      const device = area.querySelector("[data-ripple], .phone")?.getBoundingClientRect();
      if (device) {
        phone.x = (device.left + device.width / 2 - rect.left) / box.w;
        phone.y = 1 - (device.top + device.height / 2 - rect.top) / box.h;
      }
      const width = Math.max(2, Math.min(960, Math.round(box.w * scale)));
      const height = Math.max(2, Math.round((width * box.h) / box.w));
      // (8: the first time, also when React mounts the effect twice in development.)
      if (width === el.width && height === el.height && surface.w > 8) return false;
      el.width = width;
      el.height = height;
      gl.viewport(0, 0, width, height);
      gl.uniform1f(u.port, box.w < 900 ? narrow : 0);
      // Square cells, about 18,000 of them on any shape of screen.
      const cell = Math.sqrt((box.w * box.h) / 18000);
      const w = Math.max(16, Math.round(box.w / cell));
      const h = Math.max(16, Math.round(box.h / cell));
      if (w !== surface.w || h !== surface.h) {
        surface = new Surface(w, h);
        bytes = null;
        upload();
      }
      return true;
    };
    const draw = (dt: number) => {
      time += dt;
      const { moment: now, beat: count } = live.current;
      if (count !== seen) {
        // Another hour on the phone: the water around it answers, ring by ring.
        seen = count;
        if (!calm) rings.push({ wait: 0, force: 1.35 }, { wait: 0.45, force: 0.7 });
      }
      for (let i = rings.length - 1; i >= 0; i--) {
        rings[i].wait -= dt;
        if (rings[i].wait > 0) continue;
        surface.drop(phone.x * surface.w, phone.y * surface.h, 11, rings[i].force);
        rings.splice(i, 1);
      }
      if (surface.advance(dt)) upload();
      const ease = 1 - Math.exp(-dt * 0.9);
      for (let i = 0; i < 3; i++) {
        shallow[i] += (palette[now][0][i] - shallow[i]) * ease;
        deep[i] += (palette[now][1][i] - deep[i]) * ease;
      }
      gl.uniform2f(u.r, el.width, el.height);
      gl.uniform1f(u.t, time);
      gl.uniform3f(u.wa, shallow[0], shallow[1], shallow[2]);
      gl.uniform3f(u.wb, deep[0], deep[1], deep[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const tick = (now: number) => {
      frame = 0;
      if (!visible || tired || !live.current.playing) return;
      const gap = now - last;
      // Full speed while the water ripples; half on its own.
      const busy = rings.length > 0 || surface.lively;
      if (gap >= (busy ? 14 : 30)) {
        if (last && gap < 400) {
          // Keeps a budget: first fewer pixels, then a still image.
          slow = gap > (busy ? 34 : 55) ? slow + 1 : Math.max(0, slow - 0.5);
          if (slow > 24) {
            slow = 0;
            if (scale < 0.22) {
              tired = true;
              return;
            }
            scale *= 0.7;
            size();
          }
        }
        draw(Math.min(0.05, last ? gap / 1000 : 0.016));
        last = now;
      }
      frame = requestAnimationFrame(tick);
    };
    const wake = () => {
      if (calm) {
        draw(1);
        return;
      }
      if (visible && !tired && live.current.playing && !frame) {
        last = 0;
        frame = requestAnimationFrame(tick);
      }
    };
    live.current.wake = wake;
    size();
    upload();
    draw(0);
    el.dataset.ready = "";
    const stop = observe(el, "0px", (now) => {
      visible = now;
      if (now) size();
      wake();
    });
    const resize = () => {
      if (size()) draw(0);
    };

    const lost = (e: Event) => {
      e.preventDefault();
      visible = false;
      tired = true;
      delete el.dataset.ready;
    };
    el.addEventListener("webglcontextlost", lost);
    window.addEventListener("resize", resize);
    const state = live.current;
    return () => {
      stop();
      state.wake = () => {};
      cancelAnimationFrame(frame);
      el.removeEventListener("webglcontextlost", lost);
      window.removeEventListener("resize", resize);
    };
  }, [shore]);

  return <canvas ref={canvas} className="cove" aria-hidden="true" />;
}
