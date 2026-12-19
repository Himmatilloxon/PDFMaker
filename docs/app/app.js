// PDF Maker for phones: everything runs in the browser; only Word files leave the device (to the user's own Google Drive).
import * as pdfjs from "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs";
import { A4, clampStamp, colorMode, makePdf, normAngle, pageBox, removeBackground } from "./core.js";

pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs";

// OAuth client ID ("Web application") from Google Cloud, with this site as an authorised JavaScript origin.
// Empty: Word files get the Word-app tip instead. Setup steps: README, "Phone app".
const GOOGLE_CLIENT_ID = "544967851279-h8dagtechn17vnnb1chrmbn2tkre00qd.apps.googleusercontent.com";
const WORD_TYPES = { docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword", rtf: "application/rtf", odt: "application/vnd.oasis.opendocument.text" };
const HANDLE = 28, ARM = 34, MARGIN = 20; // touch-sized handles, CSS px
const DEFAULT_PT = 0.25 * A4[0]; // first-time stamp width: a quarter of A4
const MAX_PIXELS = 16e6; // iPhones refuse bigger canvases
const LIB_KEY = "pdfmaker.stamps";

const $ = (id) => document.getElementById(id);
const view = $("view"), ctx = view.getContext("2d");
const state = { pages: [], current: -1, selected: null, drag: null };
let library = JSON.parse(localStorage.getItem(LIB_KEY) || "[]"); // [{ id, name, src (PNG data URL), widthPt }]
const images = new Map(); // stamp id -> <img>; kept after a library delete so placed copies still draw
let base = null, renderToken = 0, nextId = 1, lastPdf = null;

const status = (msg) => ($("status").textContent = msg);
const current = () => state.pages[state.current];
const mode = () => $("mode").value;
const ext = (name) => name.split(".").pop().toLowerCase();
const tick = () => new Promise(requestAnimationFrame); // let the status line paint before heavy work

// ---------- pages ----------

/** Page size with its rotation: points for PDFs, pixels for photos (pageBox only uses their shape). */
function pageSize(p) {
  if (!p.isImage) {
    const vp = p.src.getViewport({ scale: 1, rotation: (p.src.rotate + p.rotation) % 360 });
    return [vp.width, vp.height];
  }
  return p.rotation % 180 ? [p.src.height, p.src.width] : [p.src.width, p.src.height];
}
const box = (p) => pageBox(p.isImage, ...pageSize(p));
const pagePt = (p) => box(p).rect.w; // width of the page picture in the saved PDF

async function render(p, pxW, pxH) {
  const c = document.createElement("canvas");
  c.width = pxW;
  c.height = pxH;
  const g = c.getContext("2d");
  g.fillStyle = "white"; // transparent areas of photos and PDFs become white, not black
  g.fillRect(0, 0, pxW, pxH);
  if (p.isImage) {
    const [w, h] = p.rotation % 180 ? [pxH, pxW] : [pxW, pxH];
    g.translate(pxW / 2, pxH / 2);
    g.rotate((p.rotation * Math.PI) / 180);
    g.drawImage(p.src, -w / 2, -h / 2, w, h);
  } else {
    const viewport = p.src.getViewport({ scale: pxW / pageSize(p)[0], rotation: (p.src.rotate + p.rotation) % 360 });
    await p.src.render({ canvasContext: g, viewport }).promise;
  }
  return c;
}

function applyMode(c, m) {
  if (m === "color") return;
  const g = c.getContext("2d"), data = g.getImageData(0, 0, c.width, c.height);
  colorMode(data.data, m);
  g.putImageData(data, 0, 0);
}

async function makeThumb(p) {
  const [w, h] = pageSize(p);
  p.thumb = (await render(p, Math.max(1, Math.round((144 * w) / h)), 144)).toDataURL("image/jpeg", 0.7);
}

function renderStrip() {
  $("strip").replaceChildren(...state.pages.map((p, i) => {
    const b = document.createElement("button"), img = document.createElement("img");
    img.src = p.thumb || "";
    img.alt = "";
    b.append(img);
    b.setAttribute("aria-label", `Page ${i + 1}: ${p.name}`);
    b.setAttribute("aria-current", i === state.current);
    b.onclick = () => select(i);
    return b;
  }));
  $("strip").children[state.current]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function select(i) {
  state.current = i;
  state.selected = null;
  renderStrip();
  refresh();
}

async function addPage(p) {
  Object.assign(p, { id: nextId++, rotation: 0, stamps: [] });
  await makeThumb(p);
  state.pages.push(p);
  if (state.current < 0) select(0);
  else renderStrip();
}

async function addPdf(data, name) {
  let doc;
  try {
    doc = await pdfjs.getDocument({ data }).promise;
  } catch (e) {
    throw new Error(e.name === "PasswordException" ? "the PDF is password-protected" : "not a readable PDF");
  }
  for (let i = 1; i <= doc.numPages; i++) {
    status(`Opening ${name}: page ${i} of ${doc.numPages}…`);
    await addPage({ name: doc.numPages > 1 ? `${name} p${i}` : name, isImage: false, src: await doc.getPage(i) });
  }
}

async function addFiles(files) {
  const word = [], errors = [];
  for (const f of files) {
    try {
      if (WORD_TYPES[ext(f.name)]) word.push(f);
      else if (f.type === "application/pdf" || ext(f.name) === "pdf") await addPdf(await f.arrayBuffer(), f.name);
      else if (f.type.startsWith("image/")) {
        status(`Opening ${f.name}…`);
        await addPage({ name: f.name, isImage: true, src: await createImageBitmap(f) });
      } else errors.push(`${f.name}: not a PDF, photo or Word file`);
    } catch (e) {
      errors.push(`${f.name}: ${e.message || "could not be opened"}`);
    }
  }
  status(errors.join(" · ") || `${state.pages.length} page${state.pages.length === 1 ? "" : "s"}`);
  if (word.length) askWord(word);
}

// ---------- preview ----------

function layout() {
  const r = view.getBoundingClientRect(), [w, h] = pageSize(current());
  const k = Math.min((r.width - 2 * MARGIN) / w, (r.height - 2 * MARGIN) / h);
  return { x: (r.width - w * k) / 2, y: (r.height - h * k) / 2, w: w * k, h: h * k };
}

async function refresh() {
  const p = current(), dpr = devicePixelRatio || 1, r0 = view.getBoundingClientRect();
  view.width = Math.round(r0.width * dpr);
  view.height = Math.round(r0.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  $("empty").hidden = !!p;
  $("pagebar").hidden = !p;
  $("save").disabled = !state.pages.length;
  if (!p) {
    state.selected = base = null;
    return draw();
  }
  const r = layout(), pxW = Math.max(1, Math.round(r.w * dpr)), pxH = Math.max(1, Math.round(r.h * dpr));
  const key = [p.id, p.rotation, pxW, mode()].join();
  if (base?.key !== key) {
    const token = ++renderToken;
    const c = await render(p, pxW, pxH);
    if (token !== renderToken) return; // a newer page or setting won the race
    applyMode(c, mode());
    base = { key, canvas: c };
  }
  for (const st of p.stamps) clampStamp(st, aspect(st), r.w, r.h); // rotating the page may push stamps off it
  draw();
}

function aspect(st) {
  const img = images.get(st.id);
  return img?.naturalWidth ? img.naturalHeight / img.naturalWidth : 1;
}

function stampRect(st, r) {
  const w = st.w * r.w;
  return { x: r.x + st.x * r.w, y: r.y + st.y * r.h, w, h: w * aspect(st) };
}
const centre = (s) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });

/** The point in the stamp's unrotated frame. */
function local(st, s, pos) {
  const c = centre(s), a = (-st.angle * Math.PI) / 180, dx = pos.x - c.x, dy = pos.y - c.y;
  return { x: c.x + dx * Math.cos(a) - dy * Math.sin(a), y: c.y + dx * Math.sin(a) + dy * Math.cos(a) };
}
const handles = (s) => ({ resize: { x: s.x + s.w, y: s.y + s.h }, rotate: { x: s.x + s.w / 2, y: s.y - ARM } });

function grabAt(st, pos, r) {
  const s = stampRect(st, r), q = local(st, s, pos);
  for (const [name, h] of Object.entries(handles(s))) if (Math.hypot(q.x - h.x, q.y - h.y) < HANDLE / 2 + 6) return name;
  return q.x >= s.x && q.x <= s.x + s.w && q.y >= s.y && q.y <= s.y + s.h ? "move" : null;
}

function drawStamps(g, p, W, H, ox = 0, oy = 0) {
  for (const st of p.stamps) {
    const img = images.get(st.id);
    if (!img?.naturalWidth) continue;
    const w = st.w * W, h = w * aspect(st);
    g.save();
    g.translate(ox + st.x * W + w / 2, oy + st.y * H + h / 2);
    g.rotate((st.angle * Math.PI) / 180);
    g.drawImage(img, -w / 2, -h / 2, w, h);
    g.restore();
  }
}

function draw() {
  const r0 = view.getBoundingClientRect(), p = current(), st = state.selected;
  ctx.clearRect(0, 0, r0.width, r0.height);
  $("stampbar").hidden = !st;
  if (!p || !base) return;
  const r = layout();
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,.5)";
  ctx.shadowBlur = 18;
  ctx.drawImage(base.canvas, r.x, r.y, r.w, r.h);
  ctx.restore();
  drawStamps(ctx, p, r.w, r.h, r.x, r.y);
  if (!st) return;
  const s = stampRect(st, r), c = centre(s), h = handles(s);
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.rotate((st.angle * Math.PI) / 180);
  ctx.translate(-c.x, -c.y);
  ctx.strokeStyle = "#9a82ff";
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(s.x, s.y, s.w, s.h);
  ctx.beginPath();
  ctx.moveTo(c.x, s.y);
  ctx.lineTo(h.rotate.x, h.rotate.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "#7c5cff";
  ctx.strokeStyle = "white";
  for (const pt of Object.values(h)) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, HANDLE / 2, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  $("angle-slider").value = st.angle;
  $("angle").textContent = `${st.angle}°`;
}

// ---------- stamps on the page ----------

const point = (e) => {
  const r = view.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

function resizeAboutCentre(st, w, r) {
  const c = centre(stampRect(st, r));
  st.w = Math.min(Math.max(w, 0.02), 1);
  const s = stampRect(st, r);
  st.x = (c.x - s.w / 2 - r.x) / r.w;
  st.y = (c.y - s.h / 2 - r.y) / r.h;
  clampStamp(st, aspect(st), r.w, r.h);
}

function rememberSize(st) {
  const entry = library.find((e) => e.id === st.id);
  if (entry) {
    entry.widthPt = Math.round(st.w * pagePt(current()) * 10) / 10;
    saveLibrary();
  }
}

view.addEventListener("pointerdown", (e) => {
  if (!current()) return;
  const pos = point(e), r = layout();
  let grab = state.selected && grabAt(state.selected, pos, r);
  if (!grab) {
    state.selected = [...current().stamps].reverse().find((st) => grabAt(st, pos, r) === "move") || null;
    grab = state.selected && "move";
  }
  if (grab) {
    view.setPointerCapture(e.pointerId);
    const s = stampRect(state.selected, r);
    state.drag = { grab, dx: pos.x - s.x, dy: pos.y - s.y };
  }
  view.focus();
  draw();
});

view.addEventListener("pointermove", (e) => {
  const st = state.selected, d = state.drag;
  if (!d) return;
  const pos = point(e), r = layout(), s = stampRect(st, r), c = centre(s);
  if (d.grab === "move") {
    st.x = (pos.x - d.dx - r.x) / r.w;
    st.y = (pos.y - d.dy - r.y) / r.h;
    clampStamp(st, aspect(st), r.w, r.h);
  } else if (d.grab === "rotate") {
    let a = (Math.atan2(pos.y - c.y, pos.x - c.x) * 180) / Math.PI + 90;
    if (Math.abs(a - Math.round(a / 90) * 90) < 4) a = Math.round(a / 90) * 90; // fingers are shaky: snap to straight
    st.angle = normAngle(Math.round(a));
    clampStamp(st, aspect(st), r.w, r.h);
  } else {
    resizeAboutCentre(st, (st.w * Math.hypot(pos.x - c.x, pos.y - c.y)) / (Math.hypot(s.w, s.h) / 2), r);
  }
  draw();
});

const endDrag = () => {
  if (state.drag?.grab === "resize") rememberSize(state.selected);
  state.drag = null;
};
view.addEventListener("pointerup", endDrag);
view.addEventListener("pointercancel", endDrag);

view.addEventListener("keydown", (e) => {
  const st = state.selected, step = e.shiftKey ? 0.02 : 0.004;
  if (!st) return;
  const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (moves[e.key]) {
    st.x += moves[e.key][0];
    st.y += moves[e.key][1];
  } else if (e.key === "[" || e.key === "]" || e.key === "{" || e.key === "}") {
    st.angle = normAngle(st.angle + ("[{".includes(e.key) ? -1 : 1) * (e.shiftKey ? 15 : 1));
  } else if (e.key === "Delete" || e.key === "Backspace") {
    return removeStamp();
  } else return;
  e.preventDefault();
  const r = layout();
  clampStamp(st, aspect(st), r.w, r.h);
  draw();
});

$("angle-slider").addEventListener("input", (e) => {
  const st = state.selected, r = layout();
  st.angle = +e.target.value;
  clampStamp(st, aspect(st), r.w, r.h);
  draw();
});

function removeStamp() {
  const p = current();
  p.stamps.splice(p.stamps.indexOf(state.selected), 1);
  state.selected = null;
  draw();
}
$("delete-stamp").onclick = removeStamp;

async function placeStamp(entry) {
  const p = current();
  if (!p) return status("Add a page first, then tap a stamp to put it on it.");
  await loadImage(entry);
  const r = layout(), w = Math.min(entry.widthPt / pagePt(p), 1);
  const st = { id: entry.id, x: 0.5 - w / 2, y: 0, w, angle: 0 };
  st.y = 0.5 - (w * r.w * aspect(st)) / r.h / 2;
  clampStamp(st, aspect(st), r.w, r.h);
  p.stamps.push(st);
  state.selected = st;
  draw();
  status("Drag to move · corner handle resizes · top handle or the slider rotates");
}

// ---------- stamp library ----------

function saveLibrary() {
  try {
    localStorage.setItem(LIB_KEY, JSON.stringify(library));
  } catch {
    status("Storage is full: remove some stamps so new ones are kept after you close the page.");
  }
}

async function loadImage(entry) {
  if (!images.has(entry.id)) {
    const img = new Image();
    img.src = entry.src;
    images.set(entry.id, img);
  }
  const img = images.get(entry.id);
  await img.decode().catch(() => {});
  return img;
}

function renderLibrary() {
  $("library").replaceChildren(...library.map((entry) => {
    const tile = document.createElement("div"), pick = document.createElement("button"), x = document.createElement("button");
    const img = document.createElement("img"), name = document.createElement("span");
    tile.className = "tile";
    img.src = entry.src;
    img.alt = "";
    name.textContent = entry.name;
    pick.append(img, name);
    pick.setAttribute("aria-label", `Put ${entry.name} on the page`);
    pick.onclick = () => placeStamp(entry);
    x.className = "x";
    x.textContent = "✕";
    x.setAttribute("aria-label", `Delete ${entry.name} from your stamps`);
    x.onclick = () => {
      if (!confirm(`Delete "${entry.name}" from your stamps?`)) return;
      library = library.filter((e) => e !== entry);
      saveLibrary();
      renderLibrary();
    };
    tile.append(pick, x);
    return tile;
  }));
}

async function addStamp(file) {
  status(`Preparing ${file.name}…`);
  await tick();
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height)); // plenty for a stamp, small enough to store
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext("2d");
  g.drawImage(bmp, 0, 0, c.width, c.height);
  if ($("clean").checked) {
    const data = g.getImageData(0, 0, c.width, c.height);
    data.data.set(removeBackground(data.data, c.width, c.height));
    g.putImageData(data, 0, 0);
  }
  const entry = { id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, ""), src: c.toDataURL("image/png"), widthPt: DEFAULT_PT };
  library.push(entry);
  saveLibrary();
  renderLibrary();
  if (current()) await placeStamp(entry);
  else status(`Added ${entry.name}. Add a page, then tap the stamp to put it on it.`);
}

// ---------- Word files via the user's Google Drive ----------

let wordQueue = [], token = null, tokenClient = null, gis = null;

function askWord(files) {
  wordQueue.push(...files);
  const names = wordQueue.map((f) => f.name).join(", ");
  $("word-text").textContent = GOOGLE_CLIENT_ID
    ? `Turn ${names} into PDF with your Google Drive?`
    : `${names}: Word files cannot be opened on this site yet.`;
  $("word-go").hidden = !GOOGLE_CLIENT_ID;
  $("word").hidden = false;
  // Load Google's sign-in now: the popup must open straight from the button tap, or phones block it.
  if (GOOGLE_CLIENT_ID) gis ??= new Promise((ok, fail) => {
    const s = Object.assign(document.createElement("script"), { src: "https://accounts.google.com/gsi/client", onload: ok, onerror: fail });
    document.head.append(s);
  }).catch(() => status("Could not reach Google. Check the internet connection."));
}

$("word-skip").onclick = () => {
  wordQueue = [];
  $("word").hidden = true;
};

$("word-go").onclick = () => {
  if (!window.google?.accounts) return status("Still loading Google sign-in, tap again in a moment.");
  tokenClient ??= google.accounts.oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: "https://www.googleapis.com/auth/drive.file", // only files this app creates; your other Drive files stay invisible to it
    callback: (r) => {
      if (r.error) return status(`Google sign-in failed: ${r.error}`);
      token = { value: r.access_token, until: Date.now() + (r.expires_in - 60) * 1000 };
      convertWord();
    },
    error_callback: () => status("Google sign-in was closed. Word files were not converted."),
  });
  if (token && token.until > Date.now()) convertWord();
  else tokenClient.requestAccessToken();
};

async function convertWord() {
  $("word").hidden = true;
  const errors = [];
  for (const f of wordQueue.splice(0)) {
    status(`Converting ${f.name} with Google Drive…`);
    try {
      await addPdf(await driveToPdf(f), f.name);
    } catch (e) {
      errors.push(`${f.name}: ${e.message}`);
    }
  }
  status(errors.join(" · ") || `${state.pages.length} pages`);
}

async function driveToPdf(file) {
  const auth = { Authorization: `Bearer ${token.value}` }, form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ name: file.name, mimeType: "application/vnd.google-apps.document" })],
    { type: "application/json" }));
  form.append("file", new Blob([file], { type: file.type || WORD_TYPES[ext(file.name)] }));
  const up = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
    { method: "POST", headers: auth, body: form });
  if (!up.ok) throw new Error(`Google Drive refused the file (${up.status})`);
  const { id } = await up.json();
  try {
    const pdf = await fetch(`https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=application/pdf`, { headers: auth });
    if (!pdf.ok) throw new Error(`Google could not convert it (${pdf.status}); documents over 10 MB as PDF are too big`);
    return await pdf.arrayBuffer();
  } finally {
    await fetch(`https://www.googleapis.com/drive/v3/files/${id}`, { method: "DELETE", headers: auth }).catch(() => {});
  }
}

// ---------- saving ----------

async function savePdf() {
  const [dpi, quality] = $("quality").value.split(",").map(Number), m = mode(), out = [];
  $("save").disabled = true;
  $("share").hidden = true;
  try {
    for (const [i, p] of state.pages.entries()) {
      status(`Converting page ${i + 1} of ${state.pages.length}…`);
      await tick();
      const b = box(p);
      let pxW = (b.rect.w * dpi) / 72, pxH = (b.rect.h * dpi) / 72;
      const k = Math.min(1, Math.sqrt(MAX_PIXELS / (pxW * pxH))); // shortcut: huge sheets (A0 posters) get a lower DPI
      pxW = Math.max(1, Math.round(pxW * k));
      pxH = Math.max(1, Math.round(pxH * k));
      const c = await render(p, pxW, pxH);
      applyMode(c, m);
      for (const st of p.stamps) clampStamp(st, aspect(st), pxW, pxH);
      drawStamps(c.getContext("2d"), p, pxW, pxH); // after the colour mode, so stamps keep their colours
      const jpeg = await new Promise((ok) => c.toBlob(ok, "image/jpeg", quality));
      out.push({ jpeg: new Uint8Array(await jpeg.arrayBuffer()), pxW, pxH, pw: b.pw, ph: b.ph, rect: b.rect });
      c.width = c.height = 0; // give the memory back before the next page
    }
    const name = `${state.pages[0].name.replace(/ p\d+$/, "").replace(/\.[^.]+$/, "")}.flattened.pdf`;
    lastPdf = new File([makePdf(out)], name, { type: "application/pdf" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(lastPdf), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    status(`Saved ${name} (${(lastPdf.size / 1e6).toFixed(1)} MB) to Downloads`);
    $("share").hidden = !navigator.canShare?.({ files: [lastPdf] });
  } catch (e) {
    status(`Could not save: ${e.message}`);
  } finally {
    $("save").disabled = false;
  }
}

// ---------- wiring ----------

$("files").onchange = (e) => {
  addFiles([...e.target.files]);
  e.target.value = ""; // picking the same file again still fires
};
$("stamp-file").onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) addStamp(f).catch((err) => status(`Could not use ${f.name}: ${err.message}`));
};
$("save").onclick = savePdf;
$("share").onclick = () => navigator.share({ files: [lastPdf] }).catch(() => {});
$("mode").onchange = refresh;
$("left").onclick = () => movePage(-1);
$("right").onclick = () => movePage(1);
$("rotate").onclick = async () => {
  const p = current();
  p.rotation = (p.rotation + 90) % 360;
  await makeThumb(p);
  renderStrip();
  refresh();
};
$("delete-page").onclick = () => {
  state.pages.splice(state.current, 1);
  select(Math.min(state.current, state.pages.length - 1));
  status(`${state.pages.length} page${state.pages.length === 1 ? "" : "s"}`);
};

function movePage(step) {
  const i = state.current, j = i + step;
  if (j < 0 || j >= state.pages.length) return;
  [state.pages[i], state.pages[j]] = [state.pages[j], state.pages[i]];
  state.current = j;
  renderStrip();
}

// Computers: drop files anywhere on the page.
document.addEventListener("dragover", (e) => {
  e.preventDefault();
  $("empty").classList.add("hot");
});
document.addEventListener("dragleave", () => $("empty").classList.remove("hot"));
document.addEventListener("drop", (e) => {
  e.preventDefault();
  $("empty").classList.remove("hot");
  addFiles([...e.dataTransfer.files]);
});

new ResizeObserver(() => refresh()).observe(view);
renderLibrary();
Promise.all(library.map(loadImage)).then(draw);
refresh();

window.pdfMaker = { state, addFiles, addStamp, placeStamp, savePdf, library: () => library, lastPdf: () => lastPdf }; // for testing
