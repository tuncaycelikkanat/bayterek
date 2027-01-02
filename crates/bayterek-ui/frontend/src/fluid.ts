// Draws the drops of the looks from the future. All drops of a picture are one
// liquid: each adds itself to a field, so near ones grow together and tear apart.

import type { Look } from "./looks.js";
import type { Color, Drop } from "./water.js";

export interface Stage {
  look: Exclude<Look, "flow">;
  /** Where the drops are measured from, in the picture of the water. */
  origin: readonly [number, number];
  /** The middle of the drops. */
  middle: readonly [number, number];
  /** How far drops reach out to each other, in pixels. */
  reach: number;
  /** The folder as a drop around all others: its middle, and half of its width and height. */
  shell: readonly [number, number, number, number] | null;
  shellColor: Color;
}

const LOOK_NUMBER = { orbit: 0, chrome: 1, plasma: 2, inside: 3 } as const;
/** More pixels than this are not worth the work. */
const MAX_RATIO = 1.5;

const HEADER = `#version 300 es
precision highp float;
uniform vec2 u_size;
uniform vec2 u_origin;
uniform vec2 u_middle;
uniform float u_ratio;
uniform float u_time;
uniform float u_reach;
`;

const NOISE = `
float hash(vec2 p) {
  vec3 a = fract(vec3(p.xyx) * 0.1031);
  a += dot(a, a.yzx + 33.33);
  return fract((a.x + a.y) * a.z);
}
float noise(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(cell), hash(cell + vec2(1, 0)), f.x), mix(hash(cell + vec2(0, 1)), hash(cell + 1.0), f.x), f.y);
}
float clouds(vec2 p) { return noise(p) * 0.55 + noise(p * 2.1 + 7.0) * 0.3 + noise(p * 4.3 + 3.0) * 0.15; }
vec3 film(float x) { return 0.5 + 0.5 * cos(6.28318 * (x + vec3(0.0, 0.33, 0.67))); }
`;

const FULL_VERTEX = `${HEADER}
in vec2 a_corner;
void main() { gl_Position = vec4(a_corner, 0.0, 1.0); }
`;

/** The soft part of the background. It is kept as a square root, which hides its steps. */
const BASE_FRAGMENT = `${HEADER}${NOISE}
out vec4 color;
vec3 base(vec2 u) {
#if LOOK == 0
  float a = clouds(u * 2.2 + vec2(u_time * 0.01, 0.0));
  vec3 c = mix(vec3(0.010, 0.014, 0.035), vec3(0.05, 0.07, 0.20), a * a * 1.5);
  c += vec3(0.20, 0.06, 0.34) * pow(clouds(u * 1.5 - 4.0), 4.0) * 1.9;
  return c + vec3(0.05, 0.30, 0.45) * exp(-dot(u, u) * 7.0);
#elif LOOK == 1
  vec3 c = mix(vec3(0.80, 0.83, 0.89), vec3(0.97, 0.975, 0.99), smoothstep(0.75, -0.1, length(u - vec2(-0.1, 0.25))));
  float wave = sin(u.x * 5.0 + u.y * 8.0 + clouds(u * 2.0) * 5.0);
  return c + (film(wave * 0.12 + u.x * 0.4) - 0.5) * 0.055;
#elif LOOK == 2
  return vec3(0.006, 0.020, 0.022) + vec3(0.0, 0.13, 0.11) * exp(-dot(u, u) * 3.0);
#else
  float a = clouds(u * 1.7 + vec2(u_time * 0.015, u_time * 0.01));
  vec3 c = mix(vec3(0.045, 0.03, 0.15), vec3(0.19, 0.08, 0.36), a) + vec3(0.62, 0.18, 0.50) * pow(a, 3.0) * 0.75;
  vec2 side = u + 0.3;
  return c + vec3(0.08, 0.28, 0.62) * exp(-dot(side, side) * 3.0);
#endif
}
void main() {
  vec2 p = gl_FragCoord.xy * 2.0 / u_ratio;
  p.y = u_size.y - p.y;
  color = vec4(sqrt(base((p - u_middle) / u_size.y)) + (hash(gl_FragCoord.xy) - 0.5) / 200.0, 1.0);
}
`;

const DROP_VERTEX = `${HEADER}
in vec2 a_corner;
in vec4 a_place;
in vec4 a_color;
in vec4 a_motion;
in vec4 a_shape;
uniform vec2 u_grow;
out vec2 v_point;
flat out float v_radius;
flat out vec4 v_color;
flat out vec4 v_motion;
flat out vec4 v_shape;
void main() {
  v_radius = a_place.z;
  v_color = vec4(a_color.rgb, a_place.w);
  v_motion = vec4(a_motion.xyz, a_color.w);
  v_shape = a_shape;
  v_point = a_corner * (a_place.z * u_grow.x + u_grow.y);
  vec2 point = (a_place.xy + u_origin + v_point) / u_size;
  gl_Position = vec4(point.x * 2.0 - 1.0, 1.0 - point.y * 2.0, 0.0, 1.0);
}
`;

const DROP_INPUTS = `
in vec2 v_point;
flat in float v_radius;
flat in vec4 v_color;
flat in vec4 v_motion;
flat in vec4 v_shape;
`;

/** Light around a drop, or its shadow if everything is light. */
const HALO_FRAGMENT = `${HEADER}${DROP_INPUTS}
uniform float u_share;
out vec4 color;
void main() {
#if LOOK == 1
  float d = length(v_point - vec2(v_radius * 0.25, v_radius * 0.5));
  float shade = smoothstep(v_radius * 1.25, v_radius * 0.45, d);
  color = vec4(0.0, 0.0, 0.0, 0.17 * shade * v_color.a);
#else
  float d = length(v_point) - v_radius;
  float glow = exp(-max(d, 0.0) / (v_radius * 0.55 + 6.0)) * smoothstep(-0.5 * v_radius, 0.0, d);
  color = vec4(v_color.rgb * glow * v_color.a * (0.16 + 0.34 * v_shape.x) * u_share, 0.0);
#endif
}
`;

/** Adds one drop to the field. Its weight falls off outside of its edge. */
const FIELD_FRAGMENT = `${HEADER}${DROP_INPUTS}
layout(location = 0) out vec4 shape;
layout(location = 1) out vec4 tone;
layout(location = 2) out vec4 extra;
void main() {
  // A drop that flies is longer and thinner.
  float fast = length(v_shape.zw);
  vec2 way = v_shape.zw / max(fast, 0.001);
  float along = dot(v_point, way);
  vec2 point = (v_point - way * along) * (1.0 + fast * 0.5) + way * along / (1.0 + fast);
  float l = length(point) + 0.0001;
  float angle = atan(point.y, point.x);
  float edge = v_radius * (1.0 + v_motion.x * (0.75 * sin(2.0 * angle + u_time * 2.1 + v_motion.y) + 0.25 * sin(3.0 * angle - u_time * 2.9 + v_motion.y * 1.7)));
  // Half floats end at 65504.
  float w = exp(min((edge - l) / u_reach, 8.5));
  if (w < 0.002) discard;
  float ring = sin(l / v_radius * 15.0 - u_time * 10.0) * v_motion.z * (1.0 - smoothstep(0.5, 1.0, l / v_radius));
  shape = vec4(w, w * point / edge * (1.0 + ring * 0.22), w * edge * 0.001);
  tone = vec4(v_color.rgb * w, w * l / edge);
  extra = vec4(v_color.a, v_shape.x, v_shape.y, 0.0) * w;
}
`;

/** The pictures lie in the drops, which make their middles larger. */
const PICTURE_FRAGMENT = `${HEADER}${DROP_INPUTS}
uniform sampler2D u_gallery;
uniform float u_cells;
out vec4 color;
void main() {
  vec2 p = v_point / v_radius;
  float r = length(p);
  if (v_motion.w < 0.5 || r > 1.0) discard;
  vec2 spot = 0.5 + p * (0.36 + 0.12 * r * r);
  vec2 cell = vec2(mod(v_motion.w, u_cells), floor(v_motion.w / u_cells));
  color = texture(u_gallery, (cell + clamp(spot, 0.01, 0.99)) / u_cells) * (1.0 - smoothstep(0.82, 1.0, r));
}
`;

const LIQUID_FRAGMENT = `${HEADER}${NOISE}
uniform vec4 u_shell;
uniform vec3 u_shell_color;
uniform sampler2D u_base;
uniform sampler2D u_shape;
uniform sampler2D u_tone;
uniform sampler2D u_extra;
uniform sampler2D u_pictures;
out vec4 color;

vec3 behind(vec2 p) {
  vec3 c = texture(u_base, vec2(p.x, u_size.y - p.y) / u_size).rgb;
  c *= c;
#if LOOK == 0
  vec2 cell = floor(p / 7.0);
  if (hash(cell) > 0.9965) {
    vec2 star = 2.0 + 3.0 * vec2(hash(cell + 5.0), hash(cell + 8.0));
    c += hash(cell + 3.0) * vec3(0.7, 0.85, 1.0) * smoothstep(1.7, 0.0, length(p - cell * 7.0 - star));
  }
#elif LOOK == 2
  vec2 u = (p - u_middle) / u_size.y;
  vec2 g = abs(fract(p / 46.0) - 0.5) * 46.0;
  c += vec3(0.05, 0.42, 0.34) * smoothstep(1.0, 0.0, min(23.0 - g.x, 23.0 - g.y)) * 0.2 * exp(-dot(u, u) * 1.6);
#endif
  return c;
}

/** The lights of the room, as the surface shows them. */
vec3 room(vec3 n) {
  float a = atan(n.x, n.z);
#if LOOK == 1
  float y = n.y;
  vec3 c = mix(vec3(0.30, 0.32, 0.38), vec3(0.96), smoothstep(-0.85, -0.35, y));
  c *= 1.0 - 0.72 * smoothstep(0.10, 0.0, abs(y + 0.42 + 0.10 * sin(a * 2.0)));
  c += smoothstep(0.55, 0.8, y) * 0.5;
  return mix(c, film(y * 0.5 + a * 0.2) * 1.05, 0.16);
#else
#if LOOK == 0
  vec3 first = vec3(0.25, 0.85, 1.0), second = vec3(0.75, 0.35, 1.0);
#elif LOOK == 2
  vec3 first = vec3(0.2, 1.0, 0.78), second = vec3(0.1, 0.5, 0.5);
#else
  vec3 first = vec3(1.0, 0.62, 0.90), second = vec3(0.45, 0.60, 1.0);
#endif
  vec3 c = mix(vec3(0.01, 0.02, 0.05), second * 0.2, smoothstep(-1.0, 1.0, n.y));
  c += first * 1.7 * smoothstep(0.07, 0.0, abs(n.y - 0.80 + 0.10 * a * a)) * smoothstep(1.25, 0.5, abs(a + 0.35));
  c += second * 1.3 * smoothstep(0.10, 0.0, abs(n.y + 0.84 - 0.08 * a * a)) * smoothstep(1.3, 0.3, abs(a - 0.4));
  return c + smoothstep(0.15, 0.08, length(vec2(a + 0.85, n.y - 0.60) * vec2(0.55, 1.0)));
#endif
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, u_size.y * u_ratio - gl_FragCoord.y) / u_ratio;
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 shape = texelFetch(u_shape, at, 0);
  vec3 c = behind(p);
#if LOOK == 3
  if (u_shell.w > 1.0) {
    // The folder is a skin around everything.
    vec2 q = p - u_shell.xy;
    float around = atan(q.y, q.x);
    float l = length(q * vec2(u_shell.w / u_shell.z, 1.0)) - u_shell.w * (1.0 + 0.008 * sin(2.0 * around + u_time * 0.5) + 0.004 * sin(5.0 * around - u_time * 0.4));
    float inner = smoothstep(1.0, -1.0, l);
    float rim = exp(-abs(min(l, 0.0)) / (u_shell.w * 0.085)) * inner;
    c *= mix(0.42, 1.0, inner);
    if (rim > 0.01) c = mix(c, behind(p - q / max(length(q), 0.001) * rim * 130.0) * 1.3, rim);
    c += film(around / 6.28318 + rim * 0.9 + u_time * 0.02) * rim * rim * 0.85;
    c += vec3(1.0, 0.9, 1.0) * exp(-abs(l + 3.0) / 1.6) * 0.75;
    c += smoothstep(0.11, 0.0, abs(around + 2.25)) * smoothstep(7.0, 0.0, abs(l + u_shell.w * 0.055)) * 0.9;
    c += u_shell_color * exp(-abs(l) / 40.0) * (1.0 - inner) * 0.3;
  }
#endif
  float weight = max(shape.x, 0.00001);
  float d = -u_reach * log(weight);
  float soft = 0.9 / u_ratio;
  float mask = smoothstep(soft, -soft, d);
  if (mask > 0.0) {
    vec4 tone = texelFetch(u_tone, at, 0) / weight;
    vec3 extra = texelFetch(u_extra, at, 0).rgb / weight;
    vec4 picture = texelFetch(u_pictures, at, 0);
    float radius = shape.w * 1000.0 / weight;
    vec2 flat_normal = vec2(shape.y, shape.z) / weight;
    // Near the edge the depth tells the slope, so necks are round, too. Farther in, the place does.
    float deep = clamp(1.0 + d / max(radius, 1.0), 0.0, 1.0);
    float r = clamp(mix(deep, tone.a, smoothstep(5.0, 8.0, -d / u_reach)), 0.0, 1.0);
    vec2 nx = flat_normal / max(length(flat_normal), 0.0001) * r * smoothstep(0.0, 0.02, length(flat_normal));
    float nz = sqrt(max(1.0 - r * r, 0.0));
    nx += (vec2(noise(p * 0.03 + u_time * 0.35), noise(p * 0.03 + 9.0 - u_time * 0.3)) - 0.5) * 0.10 * nz;
    vec3 n = normalize(vec3(nx.x, -nx.y, nz + 0.02));
    float steep = 1.0 - nz;
    float fresnel = 0.05 + 0.95 * pow(1.0 - n.z, 3.2);
    vec2 bend = -nx * steep * min(radius, 90.0) * 1.15;
    vec3 back = vec3(behind(p + bend).r, behind(p + bend * 1.07).g, behind(p + bend * 1.14).b);
    vec3 skin = film(n.z * 1.25 + clouds(p * 0.006 + u_time * 0.04) * 0.9 + n.y * 0.25);
    vec3 lights = room(n);
    vec3 body;
#if LOOK == 0
    body = back * 0.9 + tone.rgb * (0.16 + 0.85 * pow(steep, 1.4)) + tone.rgb * extra.y * 0.22;
    body = mix(body, picture.rgb + body * (1.0 - picture.a), 0.95);
    body += tone.rgb * pow(max(dot(normalize(vec3(0.45, -0.75, 0.35)), n), 0.0), 5.0) * 1.5;
    body = mix(body, lights + skin * 0.7, clamp(fresnel * 0.75, 0.0, 1.0)) + lights * 0.75;
#elif LOOK == 1
    body = mix(lights, lights * (tone.rgb * 1.2 + 0.05), 0.845);
    body = mix(body, skin * 1.1, 0.05 + 0.42 * fresnel);
    body = mix(body, back * 1.02, 0.2 * nz);
    body = mix(body, picture.rgb + body * (1.0 - picture.a), 0.92);
    body += pow(max(dot(n, normalize(vec3(-0.45, 0.6, 0.65))), 0.0), 60.0) * 0.9;
#elif LOOK == 2
    vec2 spot = nx * 1.7;
    float vein = abs(clouds(spot * 1.6 + vec2(u_time * 0.22, -u_time * 0.16) + extra.z * 9.0) - 0.5);
    float plasma = smoothstep(0.10, 0.0, vein) * nz;
    body = vec3(0.004, 0.016, 0.018) + tone.rgb * (0.13 + 0.95 * plasma * plasma + 1.15 * pow(steep, 3.0));
    // The icon needs a quiet place.
    body *= mix(1.0, 0.45, exp(-dot(nx, nx) * 9.0));
    body = mix(body, picture.rgb + body * (1.0 - picture.a), 0.9);
    body += lights * (0.25 + fresnel * 0.5);
#else
    body = back * 0.95 + tone.rgb * (0.34 * nz + 0.35);
    body = mix(body, picture.rgb + body * (1.0 - picture.a), 0.95);
    body += (tone.rgb + 0.15) * pow(max(dot(normalize(vec3(0.4, -0.8, 0.4)), n), 0.0), 4.0) * 0.65;
    body = mix(body, skin, 0.03 + 0.55 * fresnel) + lights * 0.6;
#endif
    body += tone.rgb * extra.y * steep * steep * 0.7;
    c = mix(c, body, mask * clamp(extra.x, 0.0, 1.0));
  }
#if LOOK != 1
  c = c / (1.0 + c * 0.22);
#endif
  color = vec4(c + (hash(gl_FragCoord.xy) - 0.5) / 128.0, 1.0);
}
`;

interface Program {
  program: WebGLProgram;
  array: WebGLVertexArrayObject;
  uniforms: (name: string) => WebGLUniformLocation | null;
}

interface Programs {
  base: Program;
  halo: Program;
  field: Program;
  picture: Program;
  liquid: Program;
}

/** What a part of the picture is drawn into. */
interface Target {
  frame: WebGLFramebuffer;
  textures: WebGLTexture[];
  format: number;
  /** One part of the size of the picture. */
  part: number;
}

const DROP_NAMES = ["a_place", "a_color", "a_motion", "a_shape"];
/** The first two belong to `Water`. */
const FIRST_UNIT = 2;

/** Shares the canvas, the corners and the gallery of `Water`. */
export class Fluid {
  private readonly looks = new Map<Stage["look"], Programs>();
  private readonly buffer: WebGLBuffer;
  private readonly base: Target;
  private readonly field: Target;
  private readonly pictures: Target;
  private width = 0;
  private height = 0;

  /** Returns null if the system cannot do it. */
  static create(gl: WebGL2RenderingContext, corners: WebGLBuffer, cells: number): Fluid | null {
    // Either of them lets drops add up in half floats.
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return null;
    return new Fluid(gl, corners, cells);
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly corners: WebGLBuffer,
    private readonly cells: number,
  ) {
    this.buffer = gl.createBuffer();
    this.base = this.target(1, gl.RGBA8, 2);
    this.field = this.target(3, gl.RGBA16F, 1);
    this.pictures = this.target(1, gl.RGBA8, 1);
  }

  /** Whether the system can draw this look. It may take a moment the first time. */
  prepare(look: Stage["look"]): boolean {
    if (this.looks.has(look)) return true;
    if (this.gl.isContextLost()) return false;
    try {
      this.looks.set(look, {
        base: this.program(look, FULL_VERTEX, BASE_FRAGMENT, []),
        halo: this.program(look, DROP_VERTEX, HALO_FRAGMENT, DROP_NAMES),
        field: this.program(look, DROP_VERTEX, FIELD_FRAGMENT, DROP_NAMES),
        picture: this.program(look, DROP_VERTEX, PICTURE_FRAGMENT, DROP_NAMES),
        liquid: this.program(look, FULL_VERTEX, LIQUID_FRAGMENT, []),
      });
      return this.resize(16, 16);
    } catch (error) {
      console.error(error);
      this.looks.delete(look);
      return false;
    }
  }

  draw(time: number, stage: Stage, drops: Drop[]): void {
    const { gl } = this;
    const programs = this.looks.get(stage.look);
    if (!programs || gl.isContextLost()) return;
    const canvas = gl.canvas as HTMLCanvasElement;
    const ratio = Math.min(devicePixelRatio, MAX_RATIO);
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    this.resize(width, height);

    const use = ({ program, array, uniforms }: Program) => {
      gl.useProgram(program);
      gl.bindVertexArray(array);
      gl.uniform2f(uniforms("u_size"), width / ratio, height / ratio);
      gl.uniform2f(uniforms("u_origin"), ...stage.origin);
      gl.uniform2f(uniforms("u_middle"), stage.middle[0] + stage.origin[0], stage.middle[1] + stage.origin[1]);
      gl.uniform1f(uniforms("u_ratio"), ratio);
      gl.uniform1f(uniforms("u_time"), time);
      gl.uniform1f(uniforms("u_reach"), stage.reach);
      return uniforms;
    };
    const into = (target: Target | null) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target?.frame ?? null);
      gl.viewport(0, 0, Math.ceil(width / (target?.part ?? 1)), Math.ceil(height / (target?.part ?? 1)));
    };
    const each = () => gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, drops.length);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const numbers = drops.flatMap((drop) => [
      ...[drop.x, drop.y, drop.radius, drop.alpha],
      ...[...drop.color, drop.picture],
      ...[drop.wobble, drop.phase, drop.ripple, 0],
      ...[drop.glow, drop.phase / 6.3, ...drop.stretch],
    ]);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(numbers), gl.DYNAMIC_DRAW);

    into(this.base);
    use(programs.base);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const halo = use(programs.halo);
    gl.uniform2f(halo("u_grow"), 2.6, 20);
    // Many lights together would hide the background.
    gl.uniform1f(halo("u_share"), Math.min(1, Math.sqrt(14 / Math.max(1, drops.length))));
    each();

    into(this.field);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform2f(use(programs.field)("u_grow"), 1.25, 6.5 * stage.reach);
    each();
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    into(this.pictures);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (drops.some((drop) => drop.picture > 0)) {
      const picture = use(programs.picture);
      gl.uniform2f(picture("u_grow"), 1, 0);
      gl.uniform1i(picture("u_gallery"), 1);
      gl.uniform1f(picture("u_cells"), this.cells);
      each();
    }

    into(null);
    const liquid = use(programs.liquid);
    const [shape, tone, extra] = this.field.textures;
    [
      ["u_base", this.base.textures[0]!],
      ["u_shape", shape!],
      ["u_tone", tone!],
      ["u_extra", extra!],
      ["u_pictures", this.pictures.textures[0]!],
    ].forEach(([name, texture], index) => {
      gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + index);
      gl.bindTexture(gl.TEXTURE_2D, texture as WebGLTexture);
      gl.uniform1i(liquid(name as string), FIRST_UNIT + index);
    });
    const [x, y, across, up] = stage.shell ?? [0, 0, 0, 0];
    gl.uniform4f(liquid("u_shell"), x + stage.origin[0], y + stage.origin[1], across, up);
    gl.uniform3f(liquid("u_shell_color"), ...stage.shellColor);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // The next picture draws into these.
    for (let index = 0; index < 5; index += 1) {
      gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + index);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  private target(count: number, format: number, part: number): Target {
    const { gl } = this;
    return { frame: gl.createFramebuffer(), textures: Array.from({ length: count }, () => gl.createTexture()), format, part };
  }

  /** False if the system cannot draw into such a picture. */
  private resize(width: number, height: number): boolean {
    if (width === this.width && height === this.height) return true;
    const { gl } = this;
    let works = true;
    gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT);
    for (const { frame, textures, format, part } of [this.base, this.field, this.pictures]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      const isFloat = format === gl.RGBA16F;
      textures.forEach((texture, index) => {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, Math.ceil(width / part), Math.ceil(height / part), 0, gl.RGBA, isFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
        const filter = part > 1 ? gl.LINEAR : gl.NEAREST;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + index, gl.TEXTURE_2D, texture, 0);
      });
      gl.drawBuffers(textures.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
      works &&= gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    [this.width, this.height] = [width, height];
    return works;
  }

  private program(look: Stage["look"], vertex: string, fragment: string, names: string[]): Program {
    const { gl } = this;
    const program = gl.createProgram();
    const define = (source: string) => source.replace("\n", `\n#define LOOK ${LOOK_NUMBER[look]}\n`);
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("no shader");
      gl.shaderSource(shader, define(source));
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "program");

    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    const attribute = (name: string, size: number, step: number, offset: number, each: number) => {
      const location = gl.getAttribLocation(program, name);
      // The compiler removes what a shader does not use.
      if (location < 0) return;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, step, offset);
      gl.vertexAttribDivisor(location, each);
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    attribute("a_corner", 2, 0, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    names.forEach((name, index) => attribute(name, 4, 16 * names.length, 16 * index, 1));
    const known = new Map<string, WebGLUniformLocation | null>();
    const uniforms = (name: string) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(program, name));
      return known.get(name) ?? null;
    };
    return { program, array, uniforms };
  }
}
