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
    return vec4(col * light, clamp(dens * 0.95 + rim * 0.3, 0.0, 0.94));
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
    if (closest > 17.0 && startR > 17.0) { o = vec4(0.0); return; }
    float D = max(startR, 20.0);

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
    col += haze;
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
