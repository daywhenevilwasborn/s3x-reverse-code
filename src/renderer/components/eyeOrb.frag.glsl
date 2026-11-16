// The Eye's orb: a thick glass sphere (after the "Aether" orb) holding a black-and-white nebula — a slow vortex of
// silver cloud, rays running out of the centre and sparks drifting along them. Monochrome on purpose: the Void Chrome
// palette, white light in a black void. The state uniforms only change speed, pull and brightness, never colour.
precision highp float;

uniform vec2 uRes;      // canvas size in pixels
uniform float uTime;    // seconds
// phases accumulated on the CPU (speed integrated over time), so a change of speed never jumps the picture
uniform float uSwirl;      // the vortex turn
uniform float uRayPhase;   // the rays streaming outward
uniform float uSparkPhase; // the sparks drifting along them
uniform float uLevel;   // 0..1 loudness of the voice heard or spoken (smoothed)
uniform float uSpin;    // vortex speed (idle slow, thinking fast)
uniform float uPull;    // >0 draws the cloud inward (listening), <0 breathes it out (speaking)
uniform float uGlow;    // overall light of the core
uniform float uDim;     // 1 = the office is paused: the sphere goes grey and quiet
uniform vec3 uTint;     // the colour of the light inside: white for the Eye, violet for Лливель (her eyes)
uniform float uTintAmt; // 0 = pure black and white
// the plastic glass: the same material, but its outline flows with what the presence does (all zero = the round orb)
uniform float uWobble;  // a slow liquid wobble (asleep, idle)
uniform float uBreath;  // breathing in and out, swelling with the voice heard (listening)
uniform float uRipple;  // waves running round the rim with the loudness (speaking)
uniform float uTwist;   // stretched into a turning oval (thinking)
uniform float uLobes;   // three soft lobes turning (working)
uniform float uStar;    // soft points reaching out (an offer waits for «да»)
uniform float uSquash;  // flattened into a wide lens (presenting)

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; }
  return s;
}

// the nebula inside, seen at point q of the inner disc (|q| < 1)
float nebula(vec2 q, float t) {
  float r = length(q);
  float a = atan(q.y, q.x);
  // a vortex: the angle turns more near the centre, and the whole thing rotates
  float tw = a + (0.45 + uSpin * 0.35) * (1.0 - r) * 2.0 + uSwirl;
  vec2 sw = vec2(cos(tw), sin(tw)) * (r - uPull * 0.08 * sin(t * 1.3 + r * 6.0));
  // cloud: two layers of fbm in the swirled space, folded into soft bright tufts
  float c1 = fbm(sw * 2.4 + vec2(t * 0.05, -t * 0.04));
  float c2 = fbm(sw * 5.0 - vec2(t * 0.09, t * 0.03) + c1 * 1.7);
  float cloud = smoothstep(0.42, 0.98, c1 * 0.65 + c2 * 0.6);
  cloud = pow(cloud, 1.4) * (0.45 + 0.95 * smoothstep(0.2, 0.85, r)); // tufts gather toward the wall, the middle stays deep
  // rays out of the centre: noise stretched along the radius, streaming outward
  float lr = log(max(r, 0.02));
  float rays = fbm(vec2(tw * 16.0, lr * 1.1 - uRayPhase));
  rays = pow(smoothstep(0.5, 0.95, rays), 3.0) * smoothstep(0.03, 0.4, r) * 1.3;
  // a dense, quieter core with a hot centre
  float core = exp(-r * r * 14.0) * 0.35 + exp(-r * r * 90.0) * 0.7;
  // sparks drifting along the rays
  float spark = 0.0;
  for (int k = 0; k < 2; k++) {
    float sc = k == 0 ? 1.0 : 2.1;
    vec2 g = vec2(tw * 14.0 * sc, lr * 9.0 * sc - uSparkPhase * sc);
    vec2 gi = floor(g), gf = fract(g) - 0.5;
    float h = hash(gi + float(k) * 19.0);
    float dd = length(gf - (vec2(hash(gi + 7.1), hash(gi + 3.3)) - 0.5) * 0.6);
    spark += step(0.72, h) * smoothstep(0.11, 0.0, dd) * (0.55 + 0.45 * sin(t * 5.0 + h * 40.0)) * (k == 0 ? 1.2 : 0.7);
  }
  spark *= smoothstep(0.05, 0.3, r);
  float dark = smoothstep(1.0, 0.55, r); // the far wall of the sphere stays deep black
  return (cloud * 1.35 + rays * 0.9 + core) * dark * uGlow * (0.85 + uLevel * 0.6) + spark * (1.7 + uLevel);
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * min(uRes.x, uRes.y));
  float t = uTime;
  float R = 0.86 * (1.0 + uLevel * 0.025) * (1.0 - 0.13 * uSquash) * (1.0 - 0.08 * uStar);
  p /= R;
  // the outline: the radius changes with the angle, so the whole glass — rim, lip, the nebula seen through it —
  // follows one flowing shape instead of a fixed circle
  float a0 = atan(p.y, p.x);
  float def = 1.0
    + uWobble * (0.03 * sin(2.0 * a0 + t * 0.7) + 0.022 * sin(5.0 * a0 - t * 0.9) + 0.014 * sin(9.0 * a0 + t * 1.3))
    + uBreath * (0.035 * sin(t * 2.2) + 0.08 * uLevel)
    + uRipple * (0.012 + uLevel) * (0.04 * sin(6.0 * a0 - t * 6.0) + 0.012 * sin(11.0 * a0 + t * 8.0))
    + uTwist * 0.08 * cos(2.0 * (a0 - t * 1.2))
    + uLobes * 0.08 * sin(3.0 * a0 + t * 1.6)
    + uStar * 0.14 * (pow(abs(cos(2.5 * a0 + t * 0.6)), 6.0) - 0.25);
  p /= vec2(1.0 + 0.22 * uSquash, 1.0 - 0.3 * uSquash);
  p /= def;
  float r = length(p);
  if (r > 1.0) {
    // a faint cold halo in the void, and the contact light below
    float halo = exp(-(r - 1.0) * 28.0) * 0.12 * uGlow;
    gl_FragColor = vec4(vec3(halo), halo);
    return;
  }
  vec3 n = vec3(p, sqrt(1.0 - r * r));
  float fres = pow(1.0 - n.z, 3.0);

  // the thick glass: an inner lens (magnified, a little pulled toward the eye) and an outer rim of glass
  float lip = 0.83;
  vec2 q;
  float inRim = smoothstep(lip - 0.015, lip + 0.015, r);
  if (r < lip) {
    float rr = r / lip;
    q = (p / lip) * (0.78 + 0.22 * sqrt(1.0 - rr * rr)) * (1.0 - 0.1 * (1.0 - rr));
  } else {
    // in the rim the inside shows squeezed and turned, as through the curved wall of a thick glass
    float k = (r - lip) / (1.0 - lip);
    float ang = atan(p.y, p.x) + 0.35 * k;
    q = vec2(cos(ang), sin(ang)) * mix(0.98, 0.35, k);
  }
  // three taps a hair apart: the softness of dispersion, kept in grey
  float d = 0.012;
  float lum = (nebula(q, t) + nebula(q * (1.0 + d), t) + nebula(q * (1.0 - d), t)) / 3.0;
  lum *= mix(1.0, 0.75, inRim);

  // the rim: a dark inner lip, then glass that catches the room
  float lipLine = exp(-pow((r - lip) / 0.014, 2.0));
  lum *= 1.0 - 0.85 * lipLine;
  // the inner wall: a soft shadow just inside the lip, as in a thick bowl of glass
  lum *= mix(1.0, 0.45, smoothstep(lip - 0.12, lip, r) * (1.0 - inRim));
  // the lip catches light along its upper-left edge
  float lipLight = exp(-pow((r - lip - 0.012) / 0.008, 2.0)) * smoothstep(-0.2, 0.9, dot(normalize(p), normalize(vec2(-0.6, 0.8))));
  // studio reflection: a soft key light from the upper left and a floor bounce from below
  vec3 rf = reflect(vec3(0.0, 0.0, -1.0), n);
  float key = pow(max(dot(rf, normalize(vec3(-0.55, 0.65, 0.5))), 0.0), 18.0);
  float strip = smoothstep(0.75, 1.0, dot(rf, normalize(vec3(-0.4, 0.75, 0.3)))) * smoothstep(0.55, 0.9, r);
  float floorB = pow(max(dot(rf, vec3(0.0, -1.0, 0.25)), 0.0), 3.0) * 0.25;
  float env = key * 1.4 + strip * 0.55 + floorB;
  // a moving glint along the rim
  float ga = atan(p.y, p.x);
  float glint = pow(max(cos(ga - 2.2 - 0.25 * sin(t * 0.4)), 0.0), 40.0) * smoothstep(0.9, 0.99, r);
  float edge = smoothstep(0.985, 1.0, r);

  float c = lum + fres * 0.45 * smoothstep(lip, 1.0, r) + env + glint * 0.9 + lipLight * 0.8;
  c *= 1.0 - edge * 0.6; // the outline of the glass
  c = mix(c, c * 0.45 + 0.04, uDim);
  // filmic shoulder, then a cool silver tint (still neutral enough to read as black and white)
  c = 1.0 - exp(-c * 1.35);
  vec3 col = vec3(c) * vec3(0.97, 0.985, 1.0);
  // tinted: the mid tones take the colour, black stays black, the brightest light goes back toward white
  vec3 tinted = mix(uTint * c * 1.35, vec3(1.0, 0.96, 1.0), smoothstep(0.62, 1.0, c));
  col = mix(col, tinted, uTintAmt * (1.0 - uDim * 0.6));
  float alpha = smoothstep(1.0, 0.992, r);
  gl_FragColor = vec4(col * alpha, alpha);
}
