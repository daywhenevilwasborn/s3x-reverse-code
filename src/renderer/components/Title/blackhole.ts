/*
 * (27.11, for the fly-in: the eye is now the stage's own camera, carried into the hole's frame — see stage.ts — so
 * the hole is drawn from wherever the eye is, in true 3D, over the whole screen.)
 *
 * The black hole of the title screen (27.11, Lelouch: the black hole stands on the LEFT, up, placed like the Earth on
 * the right; then «качественней и чуть живее»). The way into REVERSE. Drawn by tracing light back from the eye through
 * bent space: each ray is pulled by the hole (the Schwarzschild bending, a = -1.5·h²·r/|r|⁵ in units of its radius), so
 * the far side of the disk shows over and under the shadow, a thin photon ring hugs the dark, and stars right next to
 * it are lensed.
 *
 * The disk: white-blue at the inner edge, silver in the middle, violet outwards (violet = the unknown in our palette);
 * spiral arms, thin bright filaments and fine grain, all turning by Kepler (the inner rings faster); a few hot clumps
 * ride their orbits; the side coming towards us is brighter (Doppler beaming). Around the disk a glowing haze, gathered
 * along each ray, gives it volume and a soft bloom. Alive: the view sways slowly, the ring breathes. The shadow is
 * opaque; everything else is light added over the cosmos behind, so the square of the canvas never shows.
 *
 * What it eats (30.11, Lelouch: «чтобы она бесконечно что-то поглощала… астероиды… её эффект можно круто обыграть»):
 * rocks fall in from far out, one after another without end, each on its own spiral path — slow out there, then
 * whipping round, stretched along their way by the tides, burning as they near the disk with a hot tail behind, and
 * gone at the inner edge. Two ribbons of gas from outside curl in and feed the disk. Both live inside the tracing, so
 * they are lit by the disk and bent by the hole like everything else here (a rock behind the hole shows above it).
 *
 * 30.11 evening (Lelouch: «она фризит… не вижу 110 fps»): the falls are worked out once a frame on the CPU (rocks.ts)
 * instead of in every pixel, and a ray step looks at a rock only inside the sphere that holds the rock and its tail —
 * the trace got about four times cheaper, so the hole is now drawn every frame (it was every other one, and the rocks
 * jumped). The tails follow the curve of the fall; a rock that goes in leaves a flare in the disk that the gas carries
 * on and shears into an arc; hot veins open on a rock as it burns.
 */

export const HOLE_VS = `#version 300 es
  in vec2 p; out vec2 uv;
  void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

export const HOLE_FS = `#version 300 es
  precision highp float;
  in vec2 uv; out vec4 o;
  uniform float time;
  uniform float diskTime;        // the disk's own clock: it runs faster while the logo comes
  uniform float excite;          // 0..1: how much the disk burns up as the logo nears
  uniform float ringFlash;       // a flash of the photon ring when the logo crosses the horizon
  uniform vec2 res;
  const float RIN = 3.0;         // innermost stable orbit
  const float ROUT = 13.0;

  float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm3(vec3 p, int oct) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { if (i >= oct) break; s += a * noise3(p); p = p * 2.03 + 1.7; a *= 0.5; } return s; }

  float kepler(float r) { return 1.6 / pow(r, 1.5); }

  // ── the rocks it eats ──
  // Their falls are worked out once a frame on the CPU (stage.ts, rocksAt) and come in as uniforms: where the rock is,
  // which way it flies, two earlier points of its path (the tail follows the curve of the fall), a sphere that holds
  // rock and tail (a ray step that misses it never looks closer), and the flare it left in the disk when it went in.
  const int NR = 12;
  uniform vec4 rkP[NR];   // head xyz, size
  uniform vec4 rkV[NR];   // unit velocity xyz, tidal stretch
  uniform vec4 rkT[NR];   // first tail point xyz, heat 0..1
  uniform vec4 rkU[NR];   // second tail point xyz, live 0..1
  uniform vec4 rkB[NR];   // bounding sphere centre xyz, radius (0 = not alive now)
  uniform vec4 rkS[NR];   // seed, |head|, |bound centre|, -
  uniform vec4 flare[NR]; // where it went into the disk: angle, seconds since, radius, strength

  // the nearest points of two segments (p0 p1) and (q0 q1); where on the first, unclamped, in sRaw; on the second in tc
  float segSeg(vec3 p0, vec3 p1, vec3 q0, vec3 q1, out float sRaw, out float tc) {
    vec3 d1 = p1 - p0, d2 = q1 - q0, r = p0 - q0;
    float a = dot(d1, d1), e = max(dot(d2, d2), 1e-8), f = dot(d2, r), c = dot(d1, r), b = dot(d1, d2);
    float den = a * e - b * b;
    sRaw = den > 1e-8 ? (b * f - c * e) / den : 0.0;
    float sc = clamp(sRaw, 0.0, 1.0);
    tc = (b * sc + f) / e;
    if (tc < 0.0) { tc = 0.0; sc = clamp(-c / max(a, 1e-8), 0.0, 1.0); }
    else if (tc > 1.0) { tc = 1.0; sc = clamp((b - c) / max(a, 1e-8), 0.0, 1.0); }
    return length((p0 + d1 * sc) - (q0 + d2 * tc));
  }

  // the two ribbons of gas that feed the disk from outside, each in its own tilted plane
  mat3 streamFrame(float tilt, float yaw) {
    float ct = cos(tilt), st = sin(tilt), cy = cos(yaw), sy = sin(yaw);
    mat3 ry = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
    mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, ct, st, 0.0, -st, ct);
    return rx * ry;
  }
  vec3 stream(vec3 hit, float phase, float k) {
    float r = length(hit.xz);
    if (r < ROUT * 0.75 || r > 22.0) return vec3(0.0);
    float ang = atan(hit.z, hit.x);
    // one arm wound inwards, drifting round with the disk; clumps run along it towards the hole
    float u = ang + log(r) * 3.1 + diskTime * 0.045 + phase;
    float arm = pow(0.5 + 0.5 * cos(u), 14.0);
    float clump = 0.35 + 0.9 * fbm3(vec3(r * 1.3 + diskTime * 0.35, u * 1.5, k * 7.0), 4);
    float fade = smoothstep(22.0, 15.0, r) * smoothstep(ROUT * 0.75, ROUT * 1.05, r);
    float heat = clamp(ROUT / r, 0.0, 1.0);
    return mix(vec3(0.36, 0.3, 0.78), vec3(0.8, 0.8, 0.95), heat * heat) * arm * clump * fade * 1.2;
  }

  // the colour of the gas by its heat: white-blue at the inner edge, silver, then violet with a breath of magenta
  vec3 ramp(float heat) {
    vec3 cold = vec3(0.40, 0.30, 0.82), mid = vec3(0.80, 0.78, 0.92), hot = vec3(0.93, 0.96, 1.0);
    return heat < 0.5 ? mix(cold, mid, heat * 2.0) : mix(mid, hot, heat * 2.0 - 1.0);
  }

  // the light of the disk where a ray crosses its plane; rgb is the light, a how much it hides what lies behind
  vec4 disk(vec3 hit, vec3 v) {
    float r = length(hit.xz);
    float ang = atan(hit.z, hit.x);
    float a = ang + diskTime * kepler(r);
    // spiral arms: the angle wound with the log of the radius
    float sp = a + log(r) * 2.4;
    float arms = fbm3(vec3(cos(sp) * 2.0, sin(sp) * 2.0, r * 0.9 + time * 0.04), 5);
    // thin bright filaments (ridged noise) and fine grain, stretched along the orbit
    float fil = 1.0 - abs(fbm3(vec3(cos(a) * 8.0, sin(a) * 8.0, r * 6.5), 4) * 2.0 - 1.0);
    fil = pow(fil, 5.0);
    float grain = fbm3(vec3(cos(a) * 26.0, sin(a) * 26.0, r * 21.0), 3);
    // hot clumps riding their orbits
    float clumps = 0.0;
    for (int k = 0; k < 4; k++) {
      float rk = 3.6 + float(k) * 1.9;
      float ak = diskTime * kepler(rk) + float(k) * 2.3;
      float da = atan(sin(ang - ak), cos(ang - ak));
      clumps += exp(-da * da * 6.0 - (r - rk) * (r - rk) * 2.2) * (0.6 + 0.4 * sin(time * 0.8 + float(k) * 1.7));
    }
    // where a rock went in: a flash at the point of entry that the gas carries on and shears into an arc (the inner
    // side runs ahead), cooling as it goes
    float burst = 0.0;
    for (int k = 0; k < NR; k++) {
      vec4 f = flare[k];
      if (f.w <= 0.0) continue;
      float dr = r - f.z, spread = 0.35 + f.y * 0.3;
      float radial = exp(-dr * dr / (spread * spread));
      if (radial < 0.01) continue;
      float da = atan(sin(ang - f.x + kepler(r) * f.y), cos(ang - f.x + kepler(r) * f.y));
      float arc = 0.18 + f.y * 0.75;
      burst += radial * exp(-da * da / (arc * arc)) * exp(-f.y * 0.5) * f.w;
    }
    float edge = smoothstep(RIN - 0.05, RIN + 0.25, r) * (1.0 - smoothstep(ROUT * 0.45, ROUT, r));
    float dens = edge * (1.25 * pow(arms, 1.9) + 0.9 * fil * (0.4 + arms) + 0.14 * grain) + clumps * 0.9 * edge;
    float heat = clamp(pow(RIN / r, 1.1) * 1.05, 0.0, 1.0);
    vec3 col = ramp(heat);
    // the inner edge burns brightest
    float rim = exp(-(r - RIN) * 2.6) * 1.4;
    // beaming: the gas that comes towards the eye is brighter and colder in tint, the gas going away dimmer and violet
    vec3 vel = normalize(vec3(-hit.z, 0.0, hit.x));
    float beta = clamp(sqrt(0.5 / max(r - 1.0, 0.5)), 0.0, 0.7);
    float g = sqrt(1.0 - beta * beta) / (1.0 - beta * dot(vel, -normalize(v)));
    float boost = clamp(pow(g, 2.6), 0.18, 2.4);
    col = mix(col * vec3(0.82, 0.7, 1.06), col * vec3(0.94, 1.0, 1.1), clamp(g - 0.6, 0.0, 1.0));
    float light = (pow(RIN / r, 1.5) * dens + rim * edge) * boost * 1.9 * (1.0 + excite * 0.9);
    col = col * light + ramp(1.0) * burst * boost * 2.4;
    return vec4(col, clamp(dens * 0.95 + rim * 0.3 + burst * 0.5, 0.0, 0.94));
  }

  vec3 stars(vec3 d) {
    vec3 p = d * 220.0, c = floor(p), f = fract(p) - 0.5;
    float h = hash3(c);
    return vec3(0.9, 0.92, 1.0) * step(0.992, h) * exp(-dot(f, f) * 30.0) * (0.5 + 0.5 * hash3(c + 3.1));
  }

  // The eye is the stage's camera itself, carried into the hole's own frame (27.11: the fly-in passes the hole in
  // 3D, so it can no longer be a picture on a card): where the eye is, its right / up / forward, the half-height of
  // its view as a tangent; every pixel of the screen sends its own ray.
  uniform vec3 camO, camR, camU, camF;
  uniform float tanH, aspect;

  void main() {
    vec2 q = uv * 2.0 - 1.0;
    float fade = 1.0;
    vec3 eye = camO;
    vec3 dir = normalize(camF + tanH * (q.x * aspect * camR + q.y * camU));
    // alive: the hole sways a little, slowly, as if it turned in its sleep (the disk tilts and rolls about the eye's line)
    float sw1 = 0.03 * sin(time * 0.09) + 0.012 * sin(time * 0.23), sw2 = 0.035 * sin(time * 0.061 + 1.0);
    mat3 rx = mat3(1.0, 0.0, 0.0, 0.0, cos(sw1), sin(sw1), 0.0, -sin(sw1), cos(sw1));
    mat3 rz = mat3(cos(sw2), sin(sw2), 0.0, -sin(sw2), cos(sw2), 0.0, 0.0, 0.0, 1.0);
    eye = rz * rx * eye;
    dir = rz * rx * dir;
    float startR = length(eye);
    // a ray that never comes near the hole sees nothing of it: no light, no bending worth the steps
    float tca = -dot(eye, dir);
    float closest = tca > 0.0 ? length(eye + dir * tca) : startR;
    if (closest > 23.0 && startR > 23.0) { o = vec4(0.0); return; }
    float D = max(startR, 25.0);
    mat3 S1 = streamFrame(0.42, 0.7), S2 = streamFrame(-0.5, 3.6);
    bool hitRock[NR];
    for (int k = 0; k < NR; k++) hitRock[k] = false;
    vec3 tails = vec3(0.0);

    vec3 pos = eye, v = dir;
    vec3 L = cross(pos, v);
    float h2 = dot(L, L);
    vec3 col = vec3(0.0), haze = vec3(0.0);
    float alpha = 0.0, minR = 1e9;
    bool caught = false, gone = false;
    int crossings = 0;
    for (int i = 0; i < 280; i++) {
      float r = length(pos);
      minR = min(minR, r);
      if (r < 1.0) { caught = true; break; }
      float dt = clamp(0.055 * r, 0.02, 1.5);
      v += -1.5 * h2 * pos / pow(r, 5.0) * dt;
      vec3 next = pos + v * dt;
      // the glowing haze around the disk, gathered along the ray (volume and a soft bloom)
      float rr0 = length(pos.xz);
      if (rr0 > RIN && rr0 < ROUT * 1.2) {
        float fall = exp(-abs(pos.y) * 2.2) * pow(RIN / rr0, 1.7) * smoothstep(ROUT * 1.2, ROUT * 0.4, rr0) * smoothstep(RIN, RIN + 0.8, rr0);
        haze += (1.0 - alpha) * ramp(clamp(RIN / rr0, 0.0, 1.0)) * fall * dt * 0.05;
      }
      // the feeding ribbons, where the ray crosses their planes (crossings are exact, so a thin ribbon stays clean)
      vec3 a1 = S1 * pos, b1 = S1 * next;
      if (a1.y * b1.y < 0.0) haze += (1.0 - alpha) * stream(mix(a1, b1, a1.y / (a1.y - b1.y)), 0.0, 1.0);
      vec3 a2 = S2 * pos, b2 = S2 * next;
      if (a2.y * b2.y < 0.0) haze += (1.0 - alpha) * stream(mix(a2, b2, a2.y / (a2.y - b2.y)), 2.1, 2.0);
      // the rocks and their tails: a step looks closer only when it passes through the sphere that holds the rock and
      // its tail, and only rays that have not yet wound round the hole (their later images are a pixel's ripple)
      bool wound = dot(v, dir) < 0.15 * length(v);
      if (!wound) {
        vec3 e = next - pos;
        float ee = max(dot(e, e), 1e-8);
        for (int k = 0; k < NR; k++) {
          vec4 B = rkB[k];
          if (B.w <= 0.0 || abs(r - rkS[k].z) > B.w + dt * 1.2) continue;
          vec3 toB = B.xyz - pos;
          vec3 off = toB - e * clamp(dot(toB, e) / ee, 0.0, 1.0);
          if (dot(off, off) > B.w * B.w) continue;
          vec3 c = rkP[k].xyz, vh = rkV[k].xyz;
          float rs = rkP[k].w, st = rkV[k].w, heat = rkT[k].w, live = rkU[k].w, seed = rkS[k].x;
          float thin = inversesqrt(st);
          // in the rock's own squashed space the stretched rock is a ball
          vec3 m0 = pos - c, m1 = next - c;
          vec3 q0 = (m0 - vh * dot(m0, vh)) / thin + vh * dot(m0, vh) / st;
          vec3 q1 = (m1 - vh * dot(m1, vh)) / thin + vh * dot(m1, vh) / st;
          vec3 eq = q1 - q0;
          float tq = clamp(-dot(q0, eq) / max(dot(eq, eq), 1e-8), 0.0, 1.0);
          vec3 qc = q0 + eq * tq;
          float d = length(qc);
          if (!hitRock[k] && d < rs * 1.25) {
            // not a ball: a lumpy rock, its own shape for each fall
            vec3 nq = normalize(qc + vec3(1e-5));
            float shape = rs * (0.72 + 0.5 * fbm3(nq * 2.1 + seed * 11.0, 3));
            if (d < shape) {
              hitRock[k] = true;
              // the surface: lit by the disk from the hole's side, rough and cratered; as it burns, hot veins open
              vec3 n = normalize(nq + 0.35 * (vec3(fbm3(nq * 5.0 + 1.3, 2), fbm3(nq * 5.0 + 4.1, 2), fbm3(nq * 5.0 + 7.7, 2)) - 0.5));
              float lit = max(dot(n, normalize(-c)), 0.0);
              float rough = 0.5 + 0.8 * fbm3(n * 3.2 + seed * 17.0, 4);
              vec3 rock = vec3(0.24, 0.24, 0.28) * rough * (0.1 + 3.2 * lit * pow(RIN / max(rkS[k].y, RIN), 0.55));
              float rimL = pow(1.0 - abs(dot(n, normalize(-v))), 2.5);
              rock += vec3(0.55, 0.52, 0.72) * rimL * (0.4 + 0.8 * heat);
              float veins = pow(1.0 - abs(fbm3(n * 4.0 + seed * 5.0, 3) * 2.0 - 1.0), 7.0);
              rock += ramp(0.55 + 0.45 * heat) * heat * heat * (0.45 + 0.6 * (1.0 - lit) + 2.2 * veins);
              float a = smoothstep(shape, shape * 0.85, d) * live;
              col += (1.0 - alpha) * rock * a;
              alpha += (1.0 - alpha) * a;
            }
          }
          // the tail: hot dust shed behind along the curve of the fall (two segments), thinning and cooling to its end;
          // counted once, where the ray passes it
          float w0 = min(rs, 0.4) * (0.6 + 0.9 * heat);
          float sRaw, tc;
          float dd = segSeg(pos, next, c, rkT[k].xyz, sRaw, tc);
          if (sRaw >= 0.0 && sRaw < 1.0) {
            float u = tc * 0.5, w = w0 * mix(1.0, 0.35, u);
            tails += (1.0 - alpha) * ramp(0.3 + 0.65 * heat * (1.0 - u)) * exp(-dd * dd / (w * w)) * w * (0.15 + 1.1 * heat) * live * mix(1.0, 0.15, u);
          }
          dd = segSeg(pos, next, rkT[k].xyz, rkU[k].xyz, sRaw, tc);
          if (sRaw >= 0.0 && sRaw < 1.0) {
            float u = 0.5 + tc * 0.5, w = w0 * mix(1.0, 0.35, u);
            tails += (1.0 - alpha) * ramp(0.3 + 0.65 * heat * (1.0 - u)) * exp(-dd * dd / (w * w)) * w * (0.15 + 1.1 * heat) * live * mix(1.0, 0.15, u);
          }
        }
      }
      // the disk's first two images only: later ones, from rays that wound round the hole, are a pixel's noise
      if (pos.y * next.y < 0.0 && crossings < 2) {
        crossings++;
        vec3 hit = mix(pos, next, pos.y / (pos.y - next.y));
        float rr = length(hit.xz);
        if (rr > RIN - 0.05 && rr < ROUT) {
          vec4 d = disk(hit, v);
          col += (1.0 - alpha) * d.rgb;
          alpha += (1.0 - alpha) * d.a;
        }
      }
      pos = next;
      if (alpha > 0.985) break;
      if (r > D * 1.2 && dot(pos, v) > 0.0) { gone = true; break; }
    }
    col += haze + tails;
    // The shadow's edge, exact and smooth (27.11, Lelouch saw its pixels): a ray falls in exactly when its impact
    // parameter b = |r × v| is under 3√3/2 radii, whatever the steps did; a band one pixel wide around that value
    // fades the shadow out, so the circle is clean at any size.
    float b = sqrt(h2);
    float pix = startR * tanH * 2.0 / res.y;
    float shadow = 1.0 - smoothstep(2.598076 - pix, 2.598076 + pix, b);
    vec3 escaped = vec3(0.0);
    if (!caught) {
      if (gone) {
        float bend = 1.0 - dot(normalize(v), dir);
        // no stars right at the edge, where each pixel looks at a different part of the sky (only sparkle noise)
        escaped += stars(normalize(v)) * smoothstep(0.012, 0.08, bend) * smoothstep(2.65, 3.4, b) * 2.0;
      }
      // the photon ring: a thin bright line right at the shadow that breathes, then a soft violet-silver haze
      // measured by the impact parameter too (smooth), not by how close the stepped ray came (that was noisy)
      float near = max(b - 2.598076, 0.0);
      float breath = 1.0 + 0.18 * sin(time * 0.9) + 0.08 * sin(time * 2.3);
      escaped += vec3(0.95, 0.94, 1.0) * exp(-near / max(pix * 1.5, 0.02)) * 0.9 * breath * (1.0 + ringFlash * 5.0) + vec3(0.58, 0.52, 1.0) * exp(-near * 2.2) * 0.08 * (1.0 + ringFlash * 8.0 + excite * 1.5);
    }
    col += (1.0 - alpha) * (1.0 - shadow) * escaped;
    alpha += (1.0 - alpha) * shadow;
    col = 1.0 - exp(-col * 1.15);
    // a whisper of grain, so the gradients do not band
    col += (fract(sin(dot(uv * res, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.006 * step(0.02, col.r + alpha);
    // premultiplied: the shadow and the dense disk hide what lies behind, the glow only adds light over the cosmos
    o = vec4(max(col, 0.0), alpha) * fade;
  }`;
