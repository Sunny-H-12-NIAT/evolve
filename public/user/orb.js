const shapes = {
  idle:       { width: 1, height: 1, tilt: -.34, wave: .06, pulse: .025, phase: 0 },
  opening:    { width: .86, height: 1.08, tilt: -.1, wave: .1, pulse: .05, phase: .5 },
  listening:  { width: 1.04, height: 1.12, tilt: -.26, wave: .14, pulse: .062, phase: 1.2 },
  processing: { width: 1.23, height: .72, tilt: -.055, wave: .12, pulse: .035, phase: 2.4 },
  speaking:   { width: .96, height: 1.04, tilt: -.42, wave: .25, pulse: .077, phase: 3.7 },
};
const palette = [
  ['#edbbf9','#a281ed','#7656b1'], ['#b3ffed','#a9bdfb','#8275d5'], ['#f5ddff','#c28ef4','#7956bc'],
  ['#e1feff','#a48df0','#8b67d6'], ['#e9f0ff','#92cfea','#9a72df'], ['#fff1fb','#ba99fa','#a36bd4'],
];
const tau = Math.PI * 2;

export function createOrb(canvas) {
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return { setMode() {} };
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let target = shapes.idle;
  let state = { ...target };
  let previous = 0;
  let frameId = 0;
  let visible = true;
  let density = 0;

  function draw(timestamp) {
    const dpr = Math.min(devicePixelRatio || 1, 1.75);
    if (density !== dpr) {
      density = dpr;
      canvas.width = Math.round(340 * dpr);
      canvas.height = Math.round(320 * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const time = motion.matches ? 0 : timestamp / 1000;
    for (const key of Object.keys(state)) state[key] += (target[key] - state[key]) * (motion.matches ? 1 : .15);

    ctx.clearRect(0, 0, 340, 320);
    ctx.save();
    ctx.translate(170, 154 + Math.sin(time * 1.35) * 6);
    ctx.rotate(state.tilt + Math.sin(time * .91) * .08);

    const r = 105;
    const glow = ctx.createRadialGradient(-42, -39, 24, 0, 0, 120);
    glow.addColorStop(0, '#e7ffeddd');
    glow.addColorStop(.54, '#b5b1f58c');
    glow.addColorStop(1, '#a47ee000');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.ellipse(0, 1, 116 * state.width, 104 * state.height, 0, 0, tau);
    ctx.fill();

    for (let index = 0; index < 17; index++) {
      const slice = (index - 8) / 9.2;
      const body = Math.sqrt(1 - slice * slice);
      const ripple = Math.sin(time * 2.6 + index * .55 + state.phase);
      const rx = r * body * state.width * (1 + state.pulse * ripple);
      const depth = (9 + 18 * body) * (1 + .15 * ripple);
      const x = Math.sin(slice * 3.4 + time * 1.75 + state.phase) * state.wave * r * body;
      const y = r * slice * state.height + ripple * state.wave * 12;
      const [light, mid, dark] = palette[index % palette.length];
      const coat = ctx.createLinearGradient(x - rx, y - depth * .8, x + rx * .85, y + depth);
      coat.addColorStop(0, light);
      coat.addColorStop(.31, '#ccedfc');
      coat.addColorStop(.58, mid);
      coat.addColorStop(.88, dark);
      coat.addColorStop(1, '#ccb4f6');
      ctx.fillStyle = coat;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, depth, .025 * ripple, 0, tau);
      ctx.fill();

      const shadow = ctx.createLinearGradient(0, y - depth, 0, y + depth);
      shadow.addColorStop(0, '#ffffff00');
      shadow.addColorStop(.58, '#ffffff17');
      shadow.addColorStop(.78, '#6242ab25');
      shadow.addColorStop(.94, '#6944b737');
      shadow.addColorStop(1, '#fff0fc88');
      ctx.fillStyle = shadow;
      ctx.fill();
      ctx.strokeStyle = index % 3 === 0 ? '#eafff3a8' : '#f4f0ff80';
      ctx.lineWidth = index % 3 === 0 ? 1.25 : .75;
      ctx.beginPath();
      ctx.ellipse(x, y, rx - .7, depth - .8, .025 * ripple, Math.PI * 1.03, Math.PI * 1.91);
      ctx.stroke();
    }
    ctx.restore();
  }

  function animate(timestamp) {
    frameId = 0;
    if (!visible || document.hidden) return;
    if (!previous || timestamp - previous >= 31) {
      previous = timestamp;
      draw(timestamp);
    }
    if (!motion.matches) frameId = requestAnimationFrame(animate);
  }

  function refresh() {
    cancelAnimationFrame(frameId);
    frameId = 0;
    previous = 0;
    if (visible && !document.hidden) frameId = requestAnimationFrame(animate);
  }

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      refresh();
    });
    observer.observe(canvas);
  }
  motion.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
  refresh();
  return {
    setMode(mode) {
      target = shapes[mode] ?? shapes.idle;
      if (motion.matches) refresh();
    },
  };
}
