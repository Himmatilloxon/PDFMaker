// Pure logic for the phone app, mirroring convert.py. No DOM here, so `node core.test.mjs` can check it.

export const A4 = [595.276, 841.89]; // points

/** Output sheet size and image rectangle, in points, for a page of w x h (points, or any unit for photos). */
export function pageBox(isImage, w, h) {
  if (!isImage) return { pw: w, ph: h, rect: { x: 0, y: 0, w, h } };
  const [pw, ph] = h >= w ? A4 : [A4[1], A4[0]]; // photos have no paper size: centre them on an A4 sheet
  const k = Math.min(pw / w, ph / h);
  return { pw, ph, rect: { x: (pw - w * k) / 2, y: (ph - h * k) / 2, w: w * k, h: h * k } };
}

/** Keep a stamp's rotated outline inside a W x H page. st.x/y/w are fractions of the page; aspect = image h / w. */
export function clampStamp(st, aspect, W, H) {
  st.w = Math.min(Math.max(st.w, 0.02), 1);
  const w = st.w * W, h = w * aspect;
  const a = (st.angle * Math.PI) / 180, cos = Math.abs(Math.cos(a)), sin = Math.abs(Math.sin(a));
  const bw = w * cos + h * sin, bh = w * sin + h * cos;
  const cx = Math.min(Math.max(st.x * W + w / 2, bw / 2), Math.max(bw / 2, W - bw / 2));
  const cy = Math.min(Math.max(st.y * H + h / 2, bh / 2), Math.max(bh / 2, H - bh / 2));
  st.x = (cx - w / 2) / W;
  st.y = (cy - h / 2) / H;
  return st;
}

export const normAngle = (a) => Math.round(((((a + 180) % 360) + 360) % 360 - 180) * 10) / 10;

/** Grayscale or black-and-white in place, like convert.process. */
export function colorMode(px, mode) {
  if (mode === "color") return;
  for (let i = 0; i < px.length; i += 4) {
    let v = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
    if (mode === "bw") v = v > 150 ? 255 : 0;
    px[i] = px[i + 1] = px[i + 2] = v;
  }
}

// ---------- background remover (convert.remove_background) ----------

function shrink(src, w, h, sw, sh) {
  // area average: each small pixel is the mean of the big pixels it covers
  const out = new Float32Array(sw * sh * 3);
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor((y * h) / sh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / sh));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor((x * w) / sw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / sw));
      let r = 0, g = 0, b = 0;
      for (let yy = y0; yy < Math.min(y1, h); yy++)
        for (let xx = x0; xx < Math.min(x1, w); xx++) {
          const i = yy * w + xx;
          r += src[i * 3]; g += src[i * 3 + 1]; b += src[i * 3 + 2];
        }
      const n = (Math.min(y1, h) - y0) * (Math.min(x1, w) - x0), o = (y * sw + x) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  }
  return out;
}

function separable(img, w, h, pass) {
  const tmp = new Float32Array(img.length), out = new Float32Array(img.length);
  for (let y = 0; y < h; y++) pass(img, tmp, (i) => (y * w + i) * 3, w); // rows
  for (let x = 0; x < w; x++) pass(tmp, out, (i) => (i * w + x) * 3, h); // columns
  return out;
}

const maxPass = (r) => (src, dst, at, n) => {
  for (let i = 0; i < n; i++)
    for (let c = 0; c < 3; c++) {
      let m = 0;
      for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) m = Math.max(m, src[at(k) + c]);
      dst[at(i) + c] = m;
    }
};

const gaussPass = (sigma) => {
  const r = Math.ceil(sigma * 3), kernel = [];
  for (let k = -r; k <= r; k++) kernel.push(Math.exp(-(k * k) / (2 * sigma * sigma)));
  return (src, dst, at, n) => {
    for (let i = 0; i < n; i++)
      for (let c = 0; c < 3; c++) {
        let s = 0, wsum = 0;
        for (let k = -r; k <= r; k++) {
          const j = Math.min(Math.max(i + k, 0), n - 1); // edge pixels repeat
          s += src[at(j) + c] * kernel[k + r];
          wsum += kernel[k + r];
        }
        dst[at(i) + c] = s / wsum;
      }
  };
};

/**
 * Make the paper behind a photographed signature or stamp transparent.
 * rgba: Uint8ClampedArray (w*h*4). Returns a new RGBA array of the same size.
 * Estimates the paper colour around every pixel (brightest nearby, blurred), divides it out so
 * shadows flatten to white, then lets light pixels fade out so pen edges stay smooth.
 */
export function removeBackground(rgba, w, h) {
  const rgb = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3] / 255; // transparent areas count as white paper
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = rgba[i * 4 + c] * a + 255 * (1 - a);
  }
  const sw = 100, sh = Math.max(1, Math.round((100 * h) / w)); // coarse: thick strokes and filled seals stay solid
  let paper = shrink(rgb, w, h, sw, sh);
  paper = separable(paper, sw, sh, maxPass(4));
  paper = separable(paper, sw, sh, gaussPass(4));
  const k = (255 * 255) / 235, out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(Math.max(((y + 0.5) * sh) / h - 0.5, 0), sh - 1), y0 = Math.floor(fy), y1 = Math.min(y0 + 1, sh - 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(Math.max(((x + 0.5) * sw) / w - 0.5, 0), sw - 1), x0 = Math.floor(fx), x1 = Math.min(x0 + 1, sw - 1), tx = fx - x0;
      const i = y * w + x;
      for (let c = 0; c < 3; c++) {
        const p = (paper[(y0 * sw + x0) * 3 + c] * (1 - tx) + paper[(y0 * sw + x1) * 3 + c] * tx) * (1 - ty) +
                  (paper[(y1 * sw + x0) * 3 + c] * (1 - tx) + paper[(y1 * sw + x1) * 3 + c] * tx) * ty;
        out[i * 4 + c] = Math.min((rgb[i * 3 + c] * k) / Math.max(p, 1), 255);
      }
      const L = (out[i * 4] * 299 + out[i * 4 + 1] * 587 + out[i * 4 + 2] * 114) / 1000;
      out[i * 4 + 3] = L >= 235 ? 0 : Math.min(255, (235 - L) * 3);
    }
  }
  return out;
}

// ---------- PDF writer ----------

/**
 * One JPEG per page, nothing else: an image-only PDF.
 * pages: [{ jpeg: Uint8Array, pxW, pxH, pw, ph, rect: {x, y, w, h} }] with sizes in points, rect from the top-left.
 */
export function makePdf(pages) {
  const enc = new TextEncoder(), chunks = [], offsets = [];
  let len = 0;
  const push = (part) => {
    const b = typeof part === "string" ? enc.encode(part) : part;
    chunks.push(b);
    len += b.length;
  };
  const obj = (n, ...parts) => {
    offsets[n] = len;
    push(`${n} 0 obj\n`);
    parts.forEach(push);
    push("\nendobj\n");
  };
  const f = (v) => +v.toFixed(3);
  push("%PDF-1.4\n%\u00e2\u00e3\n"); // non-ASCII comment marks the file as binary
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + 3 * i} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const page = 3 + 3 * i, content = page + 1, image = page + 2;
    obj(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(p.pw)} ${f(p.ph)}] ` +
      `/Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`);
    const draw = `q ${f(p.rect.w)} 0 0 ${f(p.rect.h)} ${f(p.rect.x)} ${f(p.ph - p.rect.y - p.rect.h)} cm /Im0 Do Q`;
    obj(content, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(image, `<< /Type /XObject /Subtype /Image /Width ${p.pxW} /Height ${p.pxH} /ColorSpace /DeviceRGB ` +
      `/BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`, p.jpeg, "\nendstream");
  });
  const size = 3 + 3 * pages.length, xref = len;
  push(`xref\n0 ${size}\n0000000000 65535 f \n` +
    offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join(""));
  push(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
