// Glass energy orb (after the Apollo "Aether" study): deep navy glass, radial warp rays, big luminous lumps,
// concentric glass-thickness bands near the rim, dispersive edge, a burst of sparks at the centre.
varying vec3 vN;
uniform float uTime;
uniform vec3 uColor;
uniform float uPower;
uniform float uLevel;
uniform float uVoid; // 1 = black to the centre (the orb behind the sigil), 0 = the open glass

float h21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) {
    s += a * vn(p);
    p = p * 2.03 + 7.1;
    a *= 0.5;
  }
  return s;
}

// fbm that is periodic in x (the angle), so the rays have no seam
float pfbm(float x, float y, float P) {
  x = mod(x, P);
  return mix(fbm(vec2(x, y)), fbm(vec2(x - P, y)), x / P);
}

vec3 sparks(vec2 q, float t) {
  float r = length(q);
  float a = atan(q.y, q.x);
  float lr = log(r + 0.06);
  vec2 pr = vec2(a * (10.0 + 30.0 * r) * 0.62, lr * 12.0 - t * 0.5);
  vec2 id = floor(pr);
  float st = h21(id);
  vec2 fr = fract(pr) - 0.5;
  float tw = 0.5 + 0.5 * sin(t * (1.0 + st * 4.0) + st * 50.0);
  float sp = step(0.9, st) * smoothstep(0.5, 0.05, length(fr * vec2(1.7, 0.75))) * tw;
  return vec3(0.8, 0.97, 1.0) * sp * 1.1;
}

vec3 interior(vec2 q, float t, float k) {
  float r = length(q);
  float a = atan(q.y, q.x);
  float lr = log(r + 0.06);
  float swirl = 0.35 * sin(lr * 3.0 - t * 0.4) + uLevel * 0.8 * sin(r * 9.0 - t * 4.0);
  float aa = a + swirl + r * 0.8;

  // fine rays fanning out from the centre, stretched hard along the radius
  float rays = pfbm((aa + 3.14159) * 3.0, lr * 1.5 - t * (0.25 + uPower * 0.5), 6.2832 * 3.0);
  float rays2 = pfbm((aa + 3.14159) * 8.0 + 4.0, lr * 2.4 + t * 0.2, 6.2832 * 8.0 + 4.0);
  float ray = smoothstep(0.3, 0.8, rays) * (0.35 + 1.1 * rays2);

  // luminous lumps drifting in the glass, bent by the swirl
  vec2 w = q + 0.16 * vec2(sin(t * 0.21 + q.y * 3.0), cos(t * 0.17 + q.x * 3.0));
  float lump1 = smoothstep(0.46, 0.74, fbm(w * 1.9 + vec2(t * 0.06, -t * 0.05)));
  float lump2 = smoothstep(0.52, 0.76, fbm(w * 2.8 - vec2(t * 0.05, t * 0.07) + 11.0));

  vec3 navy = vec3(0.01, 0.02, 0.13);
  vec3 blue = uColor;
  vec3 cyan = mix(uColor, vec3(0.35, 0.95, 1.0), 0.75);
  vec3 white = vec3(0.82, 1.0, 1.0);

  vec3 c = navy;
  c += blue * ray * (0.45 + 0.9 * smoothstep(0.1, 0.9, r));
  c += cyan * ray * rays2 * 0.35;
  c = mix(c, cyan * 0.95, lump1 * (0.35 + 0.65 * smoothstep(0.15, 0.75, r)));
  c = mix(c, white, lump2 * 0.55 * smoothstep(0.2, 0.7, r));

  // concentric glass-thickness bands near the rim
  float band = 0.5 + 0.5 * sin(r * 52.0 + sin(a * 3.0 + t * 0.3) * 0.8 - t * 0.5);
  float zone = smoothstep(0.58, 0.8, r) * (1.0 - smoothstep(0.94, 1.0, r));
  c += mix(blue, cyan, band) * band * zone * 0.55;

  // the burst at the centre
  float core = exp(-r * r * 9.0);
  c += cyan * core * (0.5 + uPower * 0.5 + uLevel * 1.5) * (1.0 - uVoid);
  c += white * exp(-r * r * 60.0) * (0.55 + uLevel) * (1.0 - uVoid);

  return c * k;
}

void main() {
  if (length(vN.xy) > 1.0) discard;
  vec3 n = normalize(vN);
  vec2 q = n.xy;
  float r = length(q);
  float t = uTime;

  // refraction bends the picture toward the rim; each channel bends differently (dispersion)
  float bend = 0.5 * pow(r, 2.0);
  vec3 col;
  col.r = interior(q * (1.0 - bend * 0.93), t, 1.0).r;
  col.g = interior(q * (1.0 - bend * 0.99), t, 1.0).g;
  col.b = interior(q * (1.0 - bend * 1.05), t, 1.0).b;
  col += sparks(q * (1.0 - bend), t);

  // the void: the glass goes black toward the centre so the sigil reads against it
  col *= mix(1.0, mix(0.02, 1.0, smoothstep(0.34, 0.92, r)), uVoid);

  // thick dark glass edge, then a thin bright dispersive line
  vec3 rim = vec3(0.01, 0.03, 0.18);
  col = mix(col, rim, smoothstep(0.86, 0.985, r) * 0.9);
  float edge = smoothstep(0.955, 0.99, r) * (1.0 - smoothstep(0.99, 1.0, r));
  vec3 disp = mix(vec3(0.3, 0.85, 1.0), vec3(0.65, 0.35, 1.0), 0.5 + 0.5 * normalize(q + 0.0001).x);
  col += disp * edge * (1.1 + uPower * 0.5);
  float inner = smoothstep(0.9, 0.93, r) * (1.0 - smoothstep(0.93, 0.95, r));
  col += vec3(0.2, 0.5, 1.0) * inner * 0.6;

  // glass highlights
  float arc = smoothstep(0.03, 0.0, abs(length(q - vec2(-0.1, 0.12)) - 0.78)) * smoothstep(-0.2, 0.7, dot(normalize(q + 0.0001), normalize(vec2(-0.6, 0.8))));
  col += vec3(0.85, 0.97, 1.0) * arc * 0.55;
  col += vec3(0.9, 0.98, 1.0) * smoothstep(0.3, 0.0, length(q - vec2(-0.42, 0.5))) * 0.22;

  gl_FragColor = vec4(col, 1.0);
}
