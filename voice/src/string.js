// The string across the screen. It fills up while the models download, shivers with your voice,
// carries a pulse while the model thinks, and vibrates with the app's own voice.
// It stops drawing when it is still, so an idle page costs no battery.

const HARMONICS = 10;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export function createString(canvas) {
  const context = canvas.getContext('2d');
  const pluckEnergy = new Float32Array(HARMONICS);
  let width = 0;
  let height = 0;
  let mode = 'rest'; // rest, listening, thinking or speaking
  let readLevel = () => 0;
  let filled = 1;
  let shownFill = 1;
  let level = 0;
  let pulse = 0;
  let goal = readColor('--string');
  let color = [...goal];
  let clock = 0;
  let last = 0;
  let frame = 0;

  /** The colours live in the style sheet, and change with the tab and the theme. */
  function readColor(name) {
    const hex = getComputedStyle(canvas).getPropertyValue(name).trim();
    return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  }

  const near = (from, to, dt, seconds) => from + (to - from) * (1 - Math.exp(-dt / seconds));

  /** How far the string is from its resting line at x. `echo` is 0 for the string, more for its after-images. */
  function offset(x, echo) {
    const t = clock - echo * 0.05;
    const along = x / width;
    let y = 0;
    for (let k = 0; k < HARMONICS; k += 1) {
      if (pluckEnergy[k]) y += pluckEnergy[k] * Math.sin((k + 1) * Math.PI * along) * Math.cos((k + 1) * 17 * t);
    }
    if (level > 0.002) {
      // Waves run outwards from the button when the app talks, and into it when you do.
      const fromButton = Math.abs(x - width / 2);
      const way = mode === 'listening' ? -1 : 1;
      const wave = 0.6 * Math.sin(fromButton / 26 - way * 13 * t)
        + 0.3 * Math.sin(fromButton / 11 - way * 21 * t)
        + 0.25 * Math.sin(fromButton / 47 - way * 8 * t);
      y += wave * level * height * 0.42 * (1 - (2 * along - 1) ** 2) * (1 - echo * 0.22);
    }
    if (pulse > 0.002) {
      const at = width * (0.5 - 0.5 * Math.cos(t * 2.4));
      y -= pulse * height * 0.24 * Math.exp(-(((x - at) / 34) ** 2));
    }
    return y;
  }

  function stroke(from, to, alpha, thickness, echo) {
    if (to <= from) return;
    context.beginPath();
    for (let x = from; x < to; x += 3) context.lineTo(x, height / 2 + offset(x, echo));
    context.lineTo(to, height / 2 + offset(to, echo));
    context.strokeStyle = `rgb(${color.map(Math.round).join(' ')} / ${alpha})`;
    context.lineWidth = thickness;
    context.stroke();
  }

  function draw(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    clock += dt;

    const voiced = mode === 'listening' || mode === 'speaking';
    const target = voiced ? Math.min(1, readLevel()) : 0;
    level = near(level, target, dt, target > level ? 0.03 : 0.14);
    pulse = near(pulse, mode === 'thinking' ? 1 : 0, dt, 0.15);
    shownFill = near(shownFill, filled, dt, 0.2);
    color = color.map((channel, i) => near(channel, goal[i], dt, 0.1));
    let ringing = 0;
    for (let k = 0; k < HARMONICS; k += 1) {
      pluckEnergy[k] *= Math.exp(-dt * (2.2 + k * 0.7));
      if (Math.abs(pluckEnergy[k]) < 0.05) pluckEnergy[k] = 0;
      ringing += Math.abs(pluckEnergy[k]);
    }

    const resting = mode === 'rest' && level < 0.003 && pulse < 0.003 && !ringing
      && Math.abs(shownFill - filled) < 0.001 && color.every((channel, i) => Math.abs(channel - goal[i]) < 1);
    if (resting) { level = 0; pulse = 0; shownFill = filled; }

    context.clearRect(0, 0, width, height);
    if (calm.matches) {
      // No movement: the line only gets thicker with the voice.
      context.fillStyle = `rgb(${color.map(Math.round).join(' ')})`;
      const thick = 2.5 + level * 14 + pulse * 2;
      context.globalAlpha = 0.25;
      context.fillRect(0, height / 2 - thick / 2, width, thick);
      context.globalAlpha = 1;
      context.fillRect(0, height / 2 - thick / 2, width * shownFill, thick);
    } else {
      if (!resting) {
        stroke(0, width * shownFill, 0.16, 1.5, 3);
        stroke(0, width * shownFill, 0.32, 1.5, 1.5);
      }
      stroke(width * shownFill, width, 0.25, 2.5, 0);
      stroke(0, width * shownFill, 1, 2.5, 0);
    }
    frame = resting ? 0 : requestAnimationFrame(draw);
  }

  function wake() {
    goal = readColor(mode === 'listening' ? '--listen' : '--string');
    if (frame || !width) return;
    last = performance.now();
    frame = requestAnimationFrame(draw);
  }

  new ResizeObserver(() => {
    const scale = Math.min(2, devicePixelRatio);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width * scale;
    canvas.height = height * scale;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.lineJoin = 'round';
    wake();
  }).observe(canvas);

  /** Pluck the string at `along` (0 to 1), like a finger would. */
  function pluck(along, strength = 1) {
    if (calm.matches) return;
    for (let k = 0; k < HARMONICS; k += 1) {
      const push = strength * height * 0.3 * Math.sin((k + 1) * Math.PI * along) / (k + 1) ** 1.3;
      pluckEnergy[k] = Math.max(-40, Math.min(40, pluckEnergy[k] + push));
    }
    wake();
  }

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', wake);

  let lastSide = 0;
  canvas.addEventListener('pointermove', (event) => {
    const side = Math.sign(event.offsetY - height / 2);
    if (side && lastSide && side !== lastSide) pluck(event.offsetX / width, side * 0.5);
    lastSide = side || lastSide;
  });
  canvas.addEventListener('pointerleave', () => { lastSide = 0; });
  canvas.addEventListener('pointerdown', (event) => pluck(event.offsetX / width, 0.7));

  return {
    pluck,
    /** `level` is a function returning how loud the voice is right now, 0 to 1. */
    setMode(next, level = () => 0) {
      mode = next;
      readLevel = level;
      wake();
    },
    /** Show a download: 0 is a faint string, 1 a bright one. */
    setFill(fraction) {
      filled = fraction;
      wake();
    },
  };
}
