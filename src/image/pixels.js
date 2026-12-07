// Pixel-level operations on ImageData. Pure functions, no DOM.

export function hexToRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
}

/**
 * Scanline flood fill. Fills the contiguous region around (x, y) whose colour
 * differs from the start pixel by at most `tolerance` per channel, blending
 * `color` ([r, g, b, a]) over it. Returns the number of pixels changed.
 */
export function floodFill(image, x, y, { color, tolerance = 0, bounds }) {
  const { width, data } = image;
  const bx0 = bounds.x;
  const by0 = bounds.y;
  const bx1 = bounds.x + bounds.w - 1;
  const by1 = bounds.y + bounds.h - 1;
  const i0 = (y * width + x) * 4;
  const target = [data[i0], data[i0 + 1], data[i0 + 2], data[i0 + 3]];
  const [fr, fg, fb, fa] = color;
  const alpha = fa / 255;

  // Filling a region that already is the fill colour would loop forever without the visited map.
  const visited = new Uint8Array(image.width * image.height);
  const matches = (px) => {
    const i = px * 4;
    // Fully transparent pixels match each other regardless of their hidden RGB values.
    if (target[3] === 0 && data[i + 3] === 0) return true;
    return Math.abs(data[i] - target[0]) <= tolerance &&
      Math.abs(data[i + 1] - target[1]) <= tolerance &&
      Math.abs(data[i + 2] - target[2]) <= tolerance &&
      Math.abs(data[i + 3] - target[3]) <= tolerance;
  };
  const paint = (px) => {
    const i = px * 4;
    const da = data[i + 3] / 255;
    const outA = alpha + da * (1 - alpha);
    if (outA === 0) return;
    data[i] = Math.round((fr * alpha + data[i] * da * (1 - alpha)) / outA);
    data[i + 1] = Math.round((fg * alpha + data[i + 1] * da * (1 - alpha)) / outA);
    data[i + 2] = Math.round((fb * alpha + data[i + 2] * da * (1 - alpha)) / outA);
    data[i + 3] = Math.round(outA * 255);
  };

  let count = 0;
  const stack = [[x, y]];
  // Matching is decided on the original colours, so collect the region first and paint afterwards.
  const region = [];
  while (stack.length) {
    const [sx, sy] = stack.pop();
    let lx = sx;
    const row = sy * width;
    if (visited[row + sx] || !matches(row + sx)) continue;
    while (lx > bx0 && !visited[row + lx - 1] && matches(row + lx - 1)) lx--;
    let rx = sx;
    while (rx < bx1 && !visited[row + rx + 1] && matches(row + rx + 1)) rx++;
    for (let cx = lx; cx <= rx; cx++) {
      visited[row + cx] = 1;
      region.push(row + cx);
      count++;
    }
    for (const ny of [sy - 1, sy + 1]) {
      if (ny < by0 || ny > by1) continue;
      const nrow = ny * width;
      let inSpan = false;
      for (let cx = lx; cx <= rx; cx++) {
        const ok = !visited[nrow + cx] && matches(nrow + cx);
        if (ok && !inSpan) stack.push([cx, ny]);
        inSpan = ok;
      }
    }
  }
  for (const px of region) paint(px);
  return count;
}

/**
 * Colour adjustments in place.
 * params: hue (-180..180), saturation/lightness/brightness/contrast (-100..100), invert, grayscale
 */
export function adjustPixels(image, { hue = 0, saturation = 0, lightness = 0, brightness = 0, contrast = 0, invert = false, grayscale = false }) {
  const d = image.data;
  const hslNeeded = hue !== 0 || saturation !== 0 || lightness !== 0;
  const b = brightness * 2.55;
  const c = contrast * 2.55;
  const cf = (259 * (c + 255)) / (255 * (259 - c));
  const sat = saturation / 100;
  const light = lightness / 100;
  const hueShift = hue / 360;

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    let r = d[i];
    let g = d[i + 1];
    let bl = d[i + 2];

    if (hslNeeded) {
      let [h, s, l] = rgbToHsl(r, g, bl);
      h = (h + hueShift + 1) % 1;
      s = sat >= 0 ? s + (1 - s) * sat : s * (1 + sat);
      l = light >= 0 ? l + (1 - l) * light : l * (1 + light);
      [r, g, bl] = hslToRgb(h, s, l);
    }
    if (brightness) {
      r += b;
      g += b;
      bl += b;
    }
    if (contrast) {
      r = cf * (r - 128) + 128;
      g = cf * (g - 128) + 128;
      bl = cf * (bl - 128) + 128;
    }
    if (grayscale) {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      r = g = bl = y;
    }
    if (invert) {
      r = 255 - r;
      g = 255 - g;
      bl = 255 - bl;
    }
    d[i] = r; // Uint8ClampedArray clamps and rounds
    d[i + 1] = g;
    d[i + 2] = bl;
  }
  return image;
}

export function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

export function hslToRgb(h, s, l) {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const conv = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [conv(h + 1 / 3) * 255, conv(h) * 255, conv(h - 1 / 3) * 255];
}
