// Draws drops of water with WebGL2. First the background, the shadows and the
// strands go into a picture. Then each drop bends the picture behind it.

import { Fluid, type Stage } from "./fluid.js";
import { SMALL } from "./pictures.js";

export type Color = readonly [number, number, number];

/** Positions and sizes are in CSS pixels, from the top left corner. */
export interface Drop {
  x: number;
  y: number;
  radius: number;
  color: Color;
  alpha: number;
  /** How far the edge moves, as a part of the radius. */
  wobble: number;
  phase: number;
  /** Rings that run over the surface, from 0 to 1. */
  ripple: number;
  /** From 0, sharp, to 1. */
  blur: number;
  /** The place of its picture, or 0 for clear water. */
  picture: number;
  /** Where its strand pulls a tip out of it, in parts of the radius. */
  pull: readonly [number, number];
  /** Where it flies, and how much that makes it longer. */
  stretch: readonly [number, number];
  /** How much light it gives because it is chosen, from 0 to 1. */
  glow: number;
}

/** The strand of water between two drops. */
export interface Strand {
  from: Drop;
  to: Drop;
  alpha: number;
  /** At 1, mostly only the part near the second drop shows. */
  quiet: number;
}

export interface Backdrop {
  /** Around the names. */
  center: Color;
  dark: boolean;
}

/** The pictures of the drops share one square with so many on each side. */
const CELLS = 16;
export const MAX_PICTURES = CELLS * CELLS - 1;

const HEADER = `#version 300 es
precision highp float;
uniform vec2 u_size;
uniform vec2 u_origin;
uniform float u_ratio;
uniform float u_time;
uniform float u_dark;
`;

/** Turns CSS pixels into clip space. */
const PLACE = `
vec4 place(vec2 point) { point += u_origin; return vec4(point.x / u_size.x * 2.0 - 1.0, 1.0 - point.y / u_size.y * 2.0, 0.0, 1.0); }
`;

const FULL_VERTEX = `${HEADER}
in vec2 a_corner;
void main() { gl_Position = vec4(a_corner, 0.0, 1.0); }
`;

/** Four soft clouds of color, one in each corner. They move very slowly. */
const BACKDROP_FRAGMENT = `${HEADER}
out vec4 color;
float cloud(vec2 p, vec2 center, float size) {
  vec2 d = p - center;
  return exp(-dot(d, d) / (size * size));
}
void main() {
  vec2 p = gl_FragCoord.xy / (u_size * u_ratio);
  // A little noise hides the steps between similar colors.
  float noise = fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) - 0.5;
  vec3 base = mix(vec3(0.975, 0.97, 1.0), vec3(0.055, 0.045, 0.115), u_dark);
  vec3 a = mix(vec3(1.0, 0.80, 0.88), vec3(0.50, 0.10, 0.42), u_dark);
  vec3 b = mix(vec3(0.74, 0.90, 1.0), vec3(0.04, 0.30, 0.55), u_dark);
  vec3 c = mix(vec3(0.84, 0.79, 1.0), vec3(0.30, 0.14, 0.66), u_dark);
  vec3 d = mix(vec3(0.78, 0.97, 0.89), vec3(0.02, 0.36, 0.36), u_dark);
  vec3 tone = mix(base, a, 0.85 * cloud(p, vec2(0.12 + 0.05 * sin(u_time * 0.2), 0.88), 0.42));
  tone = mix(tone, b, 0.9 * cloud(p, vec2(0.92, 0.80 + 0.06 * cos(u_time * 0.1)), 0.45));
  tone = mix(tone, c, 0.9 * cloud(p, vec2(0.10, 0.10 + 0.05 * sin(u_time * 0.1)), 0.45));
  tone = mix(tone, d, 0.9 * cloud(p, vec2(0.90 + 0.05 * cos(u_time * 0.2), 0.10), 0.42));
  color = vec4(tone + noise / 255.0, 1.0);
}
`;

const COPY_FRAGMENT = `${HEADER}
uniform sampler2D u_picture;
out vec4 color;
void main() { color = vec4(texture(u_picture, gl_FragCoord.xy / (u_size * u_ratio)).rgb, 1.0); }
`;

const STRAND_VERTEX = `${HEADER}${PLACE}
in vec2 a_corner;
in vec4 a_ends;
in vec4 a_shape;
in vec4 a_color;
in vec4 a_start;
flat out float v_root;
out vec2 v_point;
flat out vec4 v_shape;
flat out vec4 v_color;
flat out vec3 v_start;
flat out float v_light;
void main() {
  vec2 way = a_ends.zw - a_ends.xy;
  float size = max(length(way), 0.001);
  vec2 along = way / size;
  float wide = max(a_shape.x, a_shape.y) * 0.6 + 4.0;
  v_point = vec2((a_corner.x * 0.5 + 0.5) * size, a_corner.y * wide);
  v_shape = vec4(a_shape.xyz, size);
  v_color = a_color;
  v_start = a_start.rgb;
  v_root = a_shape.w;
  // The light comes from the top left. Is that the left side of the strand?
  v_light = dot(vec2(-along.y, along.x), vec2(-0.55, -0.835));
  gl_Position = place(a_ends.xy + along * v_point.x + vec2(-along.y, along.x) * v_point.y);
}
`;

/** Wide where it leaves a drop, thin in the middle. */
const STRAND_FRAGMENT = `${HEADER}
in vec2 v_point;
flat in vec4 v_shape;
flat in vec4 v_color;
flat in vec3 v_start;
flat in float v_light;
flat in float v_root;
out vec4 color;
void main() {
  float from = max(v_point.x - v_shape.x * 0.9, 0.0) / max(v_shape.x * 0.32, 0.01);
  float to = max(v_shape.w - v_point.x - v_shape.y * 0.9, 0.0) / max(v_shape.y * 0.5, 0.01);
  float gap = v_shape.w - v_point.x - v_shape.y;
  // Drops that just left each other still hang on a thick neck.
  float near = exp(-max(v_shape.w - v_shape.x - v_shape.y, 0.0) / max(v_shape.y * 0.8, 0.01));
  float thin = clamp(v_shape.y * 0.045, 0.35, 1.6) + min(v_shape.x, v_shape.y) * 0.4 * near;
  float wide = thin + v_shape.x * v_root * exp(-from) + v_shape.y * 0.3 * exp(-to);
  float inside = 1.0 - smoothstep(wide - 0.7, wide + 0.7, abs(v_point.y));
  // Inside the first drop, all strands together would look like a star.
  float alpha = inside * v_color.a * smoothstep(0.7, 0.95, v_point.x / max(v_shape.x, 0.01));
  alpha *= mix(1.0, max(0.24, 1.0 - smoothstep(0.3, 1.8, gap / v_shape.y)), v_shape.z * (1.0 - near));
  // It ends just below the tip of the second drop, or it would show inside like dirt.
  alpha *= smoothstep(-0.16, 0.0, gap / v_shape.y);
  // Round like a jet of water: dark edges and a bright line on the lit side.
  float across = clamp(v_point.y / max(wide, 0.01), -1.0, 1.0);
  vec3 tone = mix(v_start, v_color.rgb, smoothstep(0.0, 0.6, v_point.x / v_shape.w));
  tone = mix(tone, vec3(1.0), 0.22 * (1.0 - u_dark)) * (1.0 - 0.26 * across * across);
  float shine = (1.0 - smoothstep(0.0, 0.32, abs(across - 0.45 * sign(v_light)))) * smoothstep(1.0, 3.0, wide);
  tone = mix(tone, vec3(1.0), shine * 0.55);
  // Near the first drop the strand has its pale water, not its full color.
  float foot = 1.0 - smoothstep(1.0, 1.7, v_point.x / max(v_shape.x, 0.01));
  tone = mix(tone, mix(v_start, vec3(1.0), 0.3 * (1.0 - u_dark)) * (1.0 - 0.2 * across * across), foot);
  alpha = mix(alpha, max(alpha, inside * v_color.a * smoothstep(0.7, 0.95, v_point.x / max(v_shape.x, 0.01)) * 0.55 * clamp(v_root * 8.0, 0.35, 1.0)), foot);
  color = vec4(tone * alpha, alpha);
}
`;

const DROP_VERTEX = `${HEADER}${PLACE}
uniform vec4 u_grow;
in vec2 a_corner;
in vec4 a_place;
in vec4 a_color;
in vec4 a_motion;
in vec4 a_shape;
out vec2 v_point;
flat out float v_radius;
flat out vec4 v_color;
flat out vec4 v_motion;
flat out float v_picture;
flat out vec4 v_shape;
void main() {
  v_picture = a_color.w;
  v_shape = a_shape;
  // Space for the tip.
  v_point = a_corner * 1.42;
  v_radius = a_place.z;
  v_color = vec4(a_color.rgb, a_place.w);
  v_motion = a_motion;
  gl_Position = place(a_place.xy + (v_point * u_grow.xy + u_grow.zw) * a_place.z);
  v_point.y = -v_point.y;
}
`;

/** The shadow, with the light that the drop gathers in the middle. */
const SHADOW_FRAGMENT = `${HEADER}
in vec2 v_point;
flat in vec4 v_color;
out vec4 color;
void main() {
  float r = length(v_point);
  float shade = exp(-r * r * 2.6) * mix(0.42, 0.55, u_dark) * (1.0 - smoothstep(0.9, 1.3, r));
  // The drop works like a lens: below its middle it is light, not dark.
  float light = exp(-dot(v_point, v_point) * 3.6) * mix(0.9, 0.4, u_dark);
  vec3 tone = v_color.rgb * mix(0.62, 0.35, u_dark);
  light *= 0.35;
  float alpha = shade * 1.15 * v_color.a;
  vec3 bright = mix(v_color.rgb, vec3(1.0), 0.6);
  color = vec4(mix(tone, bright, light) * alpha, alpha);
}
`;

const DROP_FRAGMENT = `${HEADER}
uniform sampler2D u_picture;
uniform sampler2D u_gallery;
in vec2 v_point;
flat in float v_radius;
flat in vec4 v_color;
flat in vec4 v_motion;
flat in float v_picture;
flat in vec4 v_shape;
out vec4 color;
const vec2 LIGHT = vec2(-0.55, 0.835);
const float CELLS = ${CELLS}.0;
vec3 behind(vec2 shift) { return texture(u_picture, (gl_FragCoord.xy + shift * u_ratio) / (u_size * u_ratio)).rgb; }
void main() {
  // A drop that flies is longer and thinner.
  float fast = length(v_shape.zw);
  vec2 way = v_shape.zw / max(fast, 0.001);
  float along = dot(v_point, way);
  vec2 point = (v_point - way * along) * (1.0 + fast * 0.5) + way * along / (1.0 + fast);
  float angle = atan(point.y, point.x);
  float edge = 1.0 + v_motion.x * (0.75 * sin(2.0 * angle + u_time * 2.1 + v_motion.y)
    + 0.25 * sin(3.0 * angle - u_time * 2.9 + v_motion.y * 1.7));
  // The strand pulls a tip out of the drop, so that both are one body of water.
  float pull = length(v_shape.xy);
  float aside = 1.0 - dot(point, v_shape.xy) / max(length(point) * pull, 0.0001);
  // The lights stay round, as if there was no tip.
  vec2 ball = point / edge;
  // Only near the surface, or a picture in the drop would get a fold.
  edge += pull * exp(-aside * 13.0) * smoothstep(0.35, 1.0, length(point));
  vec2 p = point / edge;
  float r = length(p);
  float soft = 1.5 / (v_radius * u_ratio) + v_motion.w * 0.3;
  float mask = 1.0 - smoothstep(1.0 - soft, 1.0, r);
  if (mask <= 0.0) discard;

  float inside = min(r, 0.995);
  float z = sqrt(1.0 - inside * inside);
  vec2 out_way = p / max(r, 0.001);
  float ring = sin(r * 15.0 - u_time * 10.0) * v_motion.z * (1.0 - smoothstep(0.5, 1.0, r));
  // Slow swells tilt the surface, so the light and the picture behind it move.
  float swell = 0.03 + v_motion.x * 1.8;
  vec2 wave = vec2(
    sin(p.y * 3.4 + u_time * 1.3 + v_motion.y) + 0.5 * sin(p.x * 5.6 - u_time * 1.9 + v_motion.y * 2.0),
    cos(p.x * 3.8 - u_time * 1.1 + v_motion.y) + 0.5 * cos(p.y * 5.2 + u_time * 1.7));
  vec3 n = normalize(vec3(out_way * (inside + ring * 0.22) + wave * swell * z, z));

  // The surface is steep at the edge, so the picture bends more there.
  vec2 bend = -n.xy * (1.0 - z * 0.6) * v_radius * 1.5;
  vec3 back = vec3(behind(bend * 0.94).r, behind(bend).g, behind(bend * 1.06).b);

  float steep = 1.0 - z;
  vec3 tone = v_color.rgb;
  // Thick and full of color, lighter where the light comes in.
  float down = clamp(0.5 - p.y * 0.62, 0.0, 1.0);
  vec3 top = mix(tone, vec3(1.0, 0.93, 0.98), 0.42);
  vec3 deep = pow(tone, vec3(1.35)) * 0.92;
  vec3 body = mix(back, mix(top, deep, smoothstep(0.05, 1.0, down)), 0.86);
  if (v_picture > 0.5) {
    // The picture lies in the drop, which makes its middle larger.
    vec2 spot = 0.5 + vec2(p.x, -p.y) * (0.36 + 0.12 * r * r) + vec2(n.x, -n.y) * ring * 0.05;
    vec2 cell = vec2(mod(v_picture, CELLS), floor(v_picture / CELLS));
    vec4 picture = texture(u_gallery, (cell + clamp(spot, 0.01, 0.99)) / CELLS);
    // Where the picture is transparent, the water shows.
    vec3 inner = picture.rgb + body * (1.0 - picture.a);
    body = mix(inner, inner * tone, 0.6 * steep);
  }
  // Light enters at the top left and gathers on the other side.
  float side = dot(n.xy, -LIGHT);
  body *= mix(vec3(1.0), mix(tone, vec3(1.0), 0.35), 0.55 * smoothstep(0.0, 1.0, -side) * (1.0 - 0.5 * u_dark));
  float gather = smoothstep(-0.25, 0.8, side) * (1.0 - smoothstep(0.84, 1.0, r));
  body = mix(body, mix(tone, vec3(1.0), 0.66), gather * mix(0.38, 0.22, u_dark) * (v_picture > 0.5 ? 0.45 : 1.0));
  body = mix(body, tone * mix(0.5, 1.1, u_dark), pow(steep, 2.4) * 0.8);

  float reach = length(ball);
  float low = min(reach, 0.995);
  vec3 m = normalize(vec3(ball * low / max(reach, 0.001) + n.xy - out_way * inside, sqrt(1.0 - low * low)));
  float shine = dot(m, normalize(vec3(LIGHT * 0.95, 1.0)));
  // A soft window at the top and a thin bright rim, like the sky on water.
  float sky = smoothstep(0.35, 0.8, n.y) * (1.0 - smoothstep(0.86, 0.97, r)) * 0.22;
  float rim = smoothstep(0.9, 0.965, r) * (1.0 - smoothstep(0.975, 1.0, r)) * (0.25 + 0.75 * smoothstep(-0.2, 0.9, side));
  float spot = 0.85 * smoothstep(0.978, 0.996, shine) + 0.22 * pow(max(shine, 0.0), 14.0) + sky + rim * 0.5;
  float second = smoothstep(0.992, 0.998, dot(m, normalize(vec3(-LIGHT * 1.15, 1.0)))) * 0.55;
  // A soft shine on the upper side.
  spot += smoothstep(0.30, 0.95, n.y) * (1.0 - smoothstep(0.80, 0.93, r)) * 0.38;
  body = mix(body, vec3(1.0), clamp(spot + second, 0.0, 1.0) * mix(0.95, 0.8, u_dark));

  // At the tip, the water goes over into the strand without an edge.
  float open = min(pull * 4.0, 1.0) * exp(-aside * 22.0) * smoothstep(0.74, 1.0, r);
  float alpha = mask * v_color.a * (1.0 - open);
  color = vec4(body * alpha, alpha);
}
`;

/** One kind of instanced shape. Every attribute has four numbers. */
interface Batch {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation>;
  array: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  attributes: number;
}

export class Water {
  private readonly backdrop: Batch;
  private readonly copy: Batch;
  private readonly strand: Batch;
  private readonly shadow: Batch;
  private readonly drop: Batch;
  private readonly corners: WebGLBuffer;
  private readonly picture: WebGLTexture;
  private readonly gallery: WebGLTexture;
  private readonly frame: WebGLFramebuffer;
  private width = 0;
  private height = 0;
  /** The gallery has new pictures, but its smaller versions do not. */
  private isGalleryNew = false;
  /** For the other looks. Null if the system cannot draw them. */
  private readonly fluid: Fluid | null;

  /** Returns null if the system cannot do it. */
  static create(canvas: HTMLCanvasElement): Water | null {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false });
    if (!gl) return null;
    try {
      return new Water(gl);
    } catch (error) {
      console.error(error);
      return null;
    }
  }

  private constructor(private readonly gl: WebGL2RenderingContext) {
    this.corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.backdrop = this.batch(FULL_VERTEX, BACKDROP_FRAGMENT, []);
    this.copy = this.batch(FULL_VERTEX, COPY_FRAGMENT, []);
    this.strand = this.batch(STRAND_VERTEX, STRAND_FRAGMENT, ["a_ends", "a_shape", "a_color", "a_start"]);
    this.shadow = this.batch(DROP_VERTEX, SHADOW_FRAGMENT, ["a_place", "a_color", "a_motion", "a_shape"]);
    this.drop = this.batch(DROP_VERTEX, DROP_FRAGMENT, ["a_place", "a_color", "a_motion", "a_shape"]);
    this.picture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.picture);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    this.gallery = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.gallery);
    // Three smaller versions, so that pictures in small drops do not flicker.
    gl.texStorage2D(gl.TEXTURE_2D, 4, gl.RGBA8, CELLS * SMALL, CELLS * SMALL);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
    this.frame = gl.createFramebuffer();
    this.fluid = Fluid.create(gl, this.corners, CELLS);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Puts a picture on a place from 1 to `MAX_PICTURES`. */
  setPicture(place: number, picture: HTMLCanvasElement): void {
    const { gl } = this;
    if (gl.isContextLost()) return;
    gl.activeTexture(gl.TEXTURE1);
    const [x, y] = [(place % CELLS) * SMALL, Math.floor(place / CELLS) * SMALL];
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.activeTexture(gl.TEXTURE0);
    this.isGalleryNew = true;
  }

  get canvas(): HTMLCanvasElement {
    return this.gl.canvas as HTMLCanvasElement;
  }

  /** Whether the system can draw this look. */
  supports(look: Stage["look"]): boolean {
    return this.fluid?.prepare(look) ?? false;
  }

  drawFluid(time: number, stage: Stage, drops: Drop[]): void {
    this.updateGallery();
    this.fluid?.draw(time, stage, drops);
  }

  private updateGallery(): void {
    if (!this.isGalleryNew || this.gl.isContextLost()) return;
    const { gl } = this;
    // Once for all pictures that came since the last frame.
    gl.activeTexture(gl.TEXTURE1);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
    this.isGalleryNew = false;
  }

  /** `drops` must be sorted, the farthest first. `time` is in seconds. */
  draw(time: number, backdrop: Backdrop, strands: Strand[], drops: Drop[], origin: readonly [number, number] = [0, 0]): void {
    const { gl } = this;
    if (gl.isContextLost()) return;
    const { canvas } = this;
    const ratio = Math.min(devicePixelRatio, 2);
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    if (width !== this.width || height !== this.height || canvas.width !== width || canvas.height !== height) {
      this.width = canvas.width = width;
      this.height = canvas.height = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.picture, 0);
    }
    gl.viewport(0, 0, width, height);
    this.updateGallery();

    const use = (batch: Batch) => {
      gl.useProgram(batch.program);
      gl.bindVertexArray(batch.array);
      const { uniforms } = batch;
      gl.uniform2f(uniforms.get("u_size") ?? null, width / ratio, height / ratio);
      gl.uniform2f(uniforms.get("u_origin") ?? null, ...origin);
      gl.uniform1f(uniforms.get("u_ratio") ?? null, ratio);
      gl.uniform1f(uniforms.get("u_time") ?? null, time);
      gl.uniform1f(uniforms.get("u_dark") ?? null, backdrop.dark ? 1 : 0);
      gl.uniform1i(uniforms.get("u_picture") ?? null, 0);
      gl.uniform1i(uniforms.get("u_gallery") ?? null, 1);
      return uniforms;
    };
    const instances = (batch: Batch, numbers: number[]) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(numbers), gl.DYNAMIC_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, numbers.length / (4 * batch.attributes));
    };

    use(this.backdrop);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const shapes = drops.flatMap((drop) => [
      ...[drop.x, drop.y, drop.radius, drop.alpha],
      ...[...drop.color, drop.picture],
      ...[drop.wobble, drop.phase, drop.ripple, drop.blur],
      // The shader counts upwards.
      ...[drop.pull[0], -drop.pull[1], drop.stretch[0], -drop.stretch[1]],
    ]);
    // Lower, wider and flatter than the drop.
    gl.uniform4f(use(this.shadow).get("u_grow") ?? null, 1.1, 0.8, 0.14, 0.55);
    instances(this.shadow, shapes);
    use(this.strand);
    instances(
      this.strand,
      strands.flatMap(({ from, to, alpha, quiet }) => [
        ...[from.x, from.y, to.x, to.y],
        ...[from.radius, to.radius, quiet, strands.length > 12 ? Math.max(0.05, 1.9 / strands.length) : 0.16],
        ...[...to.color, alpha],
        ...[...from.color, 0],
      ]),
    );

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    use(this.copy);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.uniform4f(use(this.drop).get("u_grow") ?? null, 1, 1, 0, 0);
    instances(this.drop, shapes);
  }

  private batch(vertex: string, fragment: string, names: string[]): Batch {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("no shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "program");

    const uniforms = new Map<string, WebGLUniformLocation>();
    for (let index = 0; index < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); index += 1) {
      const name = gl.getActiveUniform(program, index)?.name;
      const location = name && gl.getUniformLocation(program, name);
      if (name && location) uniforms.set(name, location);
    }

    const array = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    const corner = gl.getAttribLocation(program, "a_corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    names.forEach((name, index) => {
      const location = gl.getAttribLocation(program, name);
      // The compiler removes what a shader does not use.
      if (location < 0) return;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 16 * names.length, 16 * index);
      gl.vertexAttribDivisor(location, 1);
    });
    return { program, uniforms, array, buffer, attributes: names.length };
  }
}
