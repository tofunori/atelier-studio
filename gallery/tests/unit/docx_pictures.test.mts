import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {crc32} from "node:zlib";
import vm from "node:vm";
import type {DocxPicturesApi} from "../../src/browser/docx_pictures.ts";

const source = await readFile(new URL("../../assets/docx_pictures.js", import.meta.url), "utf8");
const module = {exports: {} as DocxPicturesApi};
vm.runInNewContext(source, {module, exports: module.exports, globalThis: {} as Record<string, unknown>, Array, DataView, Math, Number, String, Uint8Array}, {filename: "docx_pictures.js"});
const {dense, pasted, picturesOf, sort, tags, turned} = module.exports;

const file = (name: string, type = "image/png") => ({name, type});
const names = (files: {name: string}[]) => Array.from(files, (f) => f.name);

test("une image se reconnaît à son type, sinon à son nom", () => {
  const all = [file("a.png"), file("note.txt", "text/plain"), file("scan.tif", ""), file("article.pdf", "application/pdf"), file("IMG_2.HEIC", ""), file("faux.png", "text/html")];
  assert.deepEqual(names(picturesOf(all)), ["a.png", "scan.tif", "IMG_2.HEIC"]);
});

test("collée avec du texte, l'image n'est que son portrait", () => {
  const shot = [file("image.png")];
  const cells = "<html><body><table><tr><td>Zone</td><td>12</td></tr></table></body></html>";
  assert.deepEqual(names(pasted(shot, "Zone\t12", cells)), [], "Excel : ce sont les cellules");
  assert.deepEqual(names(pasted(shot, "", "<p>Zone</p>")), [], "du texte sans version simple");
  assert.deepEqual(names(pasted([], "", "<img src=\"https://exemple.org/a.png\">")), []);
});

test("une image seule se colle, d'où qu'elle vienne", () => {
  const shot = [file("image.png")];
  assert.deepEqual(names(pasted(shot, "", "")), ["image.png"], "une capture d'écran");
  assert.deepEqual(names(pasted(shot, "", "<meta charset='utf-8'><!--StartFragment--><img src=\"https://exemple.org/a.png\" alt=\"Carte\">&nbsp;<!--EndFragment-->")), ["image.png"], "copiée d'une page web");
  assert.deepEqual(names(pasted(shot, "https://exemple.org/a.png", "")), ["image.png"], "Safari donne aussi son adresse");
  // Fichiers copiés dans le Finder : le texte les nomme, accents à part.
  const two = [file("été.png"), file("carte 1.jpg", "image/jpeg"), file("notes.txt", "text/plain")];
  assert.deepEqual(names(pasted(two, "e\u0301te\u0301.png\rcarte 1.jpg", "")), ["été.png", "carte 1.jpg"]);
  assert.deepEqual(names(pasted(two, "/Users/moi/Figures/été.png\n/Users/moi/carte 1.jpg\0", "")), ["été.png", "carte 1.jpg"]);
  assert.deepEqual(names(pasted(two, "Voir été.png", "")), [], "une phrase reste une phrase");
});

test("le format se lit dans les octets, pas dans le nom", () => {
  assert.equal(sort(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13])), "png");
  assert.equal(sort(new Uint8Array([0xff, 0xd8, 0xff, 0xe1])), "jpeg");
  assert.equal(sort(new TextEncoder().encode("GIF89a")), "gif");
  assert.equal(sort(new TextEncoder().encode("RIFF....WEBP")), "");
  assert.equal(sort(new Uint8Array()), "");
});

/** Un bloc TIFF : ses étiquettes, chacune [numéro, type, valeur], et une fraction au bout. */
function tiff(entries: [number, number, number][], little: boolean): Uint8Array {
  const at = 8 + 2 + 12 * entries.length + 4, out = new DataView(new ArrayBuffer(at + 8));
  const u16 = (i: number, x: number) => out.setUint16(i, x, little), u32 = (i: number, x: number) => out.setUint32(i, x, little);
  u16(0, little ? 0x4949 : 0x4d4d);
  u16(2, 42);
  u32(4, 8);
  u16(8, entries.length);
  entries.forEach(([tag, kind, value], k) => {
    const i = 10 + 12 * k;
    u16(i, tag);
    u16(i + 2, kind);
    u32(i + 4, 1);
    if (kind === 3) u16(i + 8, value); else u32(i + 8, at);
  });
  u32(at, 3000);
  u32(at + 4, 10);
  return new Uint8Array(out.buffer);
}
/** Une photo JPEG avec ces étiquettes, derrière un en-tête JFIF. */
const photo = (exif: Uint8Array) => {
  const size = exif.length + 8;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xe1, size >> 8, size & 255, ...new TextEncoder().encode("Exif\0\0"), ...exif, 0xff, 0xda, 0, 2]);
};

test("le sens d'une photo et la densité d'un TIFF se lisent, dans les deux ordres d'octets", () => {
  for (const little of [true, false]) {
    assert.equal(turned(photo(tiff([[0x10f, 2, 0], [0x112, 3, 6]], little))), 6);
    assert.equal(turned(photo(tiff([[0x112, 3, 1]], little))), 1);
    assert.equal(tags(tiff([[0x112, 3, 1], [0x11a, 5, 0], [0x128, 3, 2]], little), 0).dpi, 300);
    assert.equal(Math.round(tags(tiff([[0x11a, 5, 0], [0x128, 3, 3]], little), 0).dpi), 762, "par centimètre");
    assert.equal(tags(tiff([[0x11a, 5, 0], [0x128, 3, 1]], little), 0).dpi, 0, "sans unité, ce n'est pas une densité");
  }
  assert.equal(turned(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2])), 1, "sans étiquette");
  assert.equal(turned(photo(tiff([[0x112, 3, 6]], true)).subarray(0, 24)), 1, "un en-tête coupé ne casse rien");
  assert.equal(tags(new TextEncoder().encode("RIFF....WEBP"), 0).dpi, 0);
});

test("un PNG redessiné garde sa densité", () => {
  const head = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10], rest = Array.from({length: 40}, (_, i) => i);
  const out = Buffer.from(dense(new Uint8Array([...head, ...rest]), 288));
  assert.deepEqual([...out.subarray(0, 33)], [...head, ...rest.slice(0, 25)]);
  assert.equal(out.readUInt32BE(33), 9);
  assert.equal(out.toString("latin1", 37, 41), "pHYs");
  assert.deepEqual([out.readUInt32BE(41), out.readUInt32BE(45), out[49]], [11339, 11339, 1], "288 points par pouce");
  assert.equal(out.readUInt32BE(50), crc32(out.subarray(37, 50)));
  assert.deepEqual([...out.subarray(54)], rest.slice(25));
});
