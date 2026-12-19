// Self-check for core.js: node docs/app/core.test.mjs [out.pdf]  (writes a sample PDF when a path is given)
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { A4, clampStamp, colorMode, makePdf, normAngle, pageBox, removeBackground } from "./core.js";

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// pages: PDFs keep their size, photos are fitted onto an A4 sheet in their own orientation
assert.deepEqual(pageBox(false, 300, 400).rect, { x: 0, y: 0, w: 300, h: 400 });
const photo = pageBox(true, 1600, 900);
assert.equal(photo.pw, A4[1]);
near(photo.rect.w, A4[1]);
near(photo.rect.y, (A4[0] - (A4[1] * 900) / 1600) / 2);

// stamps: a stamp past the edge is pulled back; a rotated one by its rotated outline
const st = clampStamp({ x: 0.95, y: 0.98, w: 0.2, angle: 0 }, 0.5, 1000, 1400);
near(st.x, 0.8);
near(st.y, 1 - 100 / 1400);
const turned = clampStamp({ x: 0.9, y: 0.5, w: 0.2, angle: 90 }, 0.5, 1000, 1400); // 200x100 box stands up: 100 wide
near(turned.x * 1000 + 100, 1000 - 50); // centre is half the rotated width from the edge
assert.equal(normAngle(270), -90);
assert.equal(normAngle(-190), 170);

// colour modes
const px = new Uint8ClampedArray([200, 100, 50, 255, 10, 10, 10, 255]);
colorMode(px, "bw");
assert.deepEqual([...px], [0, 0, 0, 255, 0, 0, 0, 255]); // grey 124 is under the 150 threshold

// background remover: grey paper with a shadow goes transparent, thick blue ink stays solid
const w = 600, h = 240, img = new Uint8ClampedArray(w * h * 4);
for (let y = 0; y < h; y++)
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, ink = x >= 60 && x < 540 && y >= 100 && y < 130;
    const paper = 230 - (x / w) * 64; // darker towards the right, like a shadow
    img.set(ink ? [20, 40, 160, 255] : [paper, paper - 5, paper - 15, 255], i);
  }
const clear = removeBackground(img, w, h);
const at = (x, y) => [...clear.slice((y * w + x) * 4, (y * w + x) * 4 + 4)];
assert.equal(at(20, 200)[3], 0, "bright paper is transparent");
assert.equal(at(580, 200)[3], 0, "shadowed paper is transparent");
assert.equal(at(300, 115)[3], 255, "thick ink stays solid");
assert.ok(at(300, 115)[2] > at(300, 115)[0], "ink keeps its blue");

// PDF writer: every xref offset points at its object, the page uses the JPEG as-is
const jpeg = Uint8Array.from(Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwKiiivzI/uM//2Q==", "base64"));
const pdf = makePdf([
  { jpeg, pxW: 8, pxH: 4, pw: 300, ph: 200, rect: { x: 0, y: 0, w: 300, h: 150 } },
  { jpeg, pxW: 8, pxH: 4, pw: A4[0], ph: A4[1], rect: { x: 10, y: 20, w: 100, h: 50 } },
]);
const text = Buffer.from(pdf).toString("latin1");
const xref = +text.match(/startxref\n(\d+)/)[1];
assert.ok(text.startsWith("xref", xref));
const entries = text.slice(xref).match(/(\d{10}) 00000 n/g).map((e) => +e.slice(0, 10));
assert.equal(entries.length, 8);
entries.forEach((o, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`));
assert.ok(text.includes("q 100 0 0 50 10 771.89 cm"), "image placed from the top-left");
if (process.argv[2]) writeFileSync(process.argv[2], pdf);

console.log("ok");
