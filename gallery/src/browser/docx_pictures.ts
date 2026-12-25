// Les images qui entrent dans la page Word (choisies dans un fichier, collées ou
// déposées), et celle qui en sort vers le chat.
//
// Word montre tels quels les PNG, les JPEG et les GIF. Ce qui reste (WebP, SVG,
// TIFF, HEIC…) devient un PNG quand le navigateur sait le dessiner. Une photo
// que seule une étiquette dit couchée se redresse aussi : l'étiquette, Word ne
// la lit pas.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AtelierDocxPictures = api;
})(typeof globalThis !== "undefined" ? globalThis : this, createDocxPicturesApi);

/** Une image prête à poser, telle que la base l'attend : ses octets en base64, ou le chemin d'un fichier du projet. */
export type DocxPicture = { path: string; data?: string };
type Named = { name: string; type: string };

function createDocxPicturesApi() {
  "use strict";
  /** Ce que la base reçoit d'un seul geste, en octets. */
  const MOST = 48 * 1024 * 1024;
  /** Un dessin vectoriel devient une image à 288 points par pouce, nette à l'impression, d'au plus tant de pixels de côté. */
  const FINE = 3, WIDEST = 8000;

  // ---- reconnaître
  const ENDS = /\.(png|jpe?g|jfif|gif|webp|svg|tiff?|bmp|hei[cf]|avif)$/i;
  const isPicture = (f: Named) => f.type.startsWith("image/") || (!f.type && ENDS.test(f.name));
  /** Des fichiers sont-ils portés ? Leur contenu ne se lit qu'une fois lâchés. */
  const carries = (dt: DataTransfer) => Array.from(dt.types).includes("Files");
  /** Y a-t-il peut-être une image parmi eux ? Safari ne dit pas leur type en chemin. */
  const maybe = (dt: DataTransfer) => {
    const files = Array.from(dt.items || []).filter((i) => i.kind === "file");
    return !files.length || files.some((i) => !i.type || i.type.startsWith("image/"));
  };
  const picturesOf = <T extends Named>(files: Iterable<T> | ArrayLike<T>): T[] => Array.from(files).filter(isPicture);

  /** Le dernier nom d'un chemin ; macOS écrit ses accents à part. */
  const nameOf = (path: string) => path.trim().split(/[\\/]/).pop()!.normalize();
  /** Les images d'un presse-papiers. Excel ou Word y mettent aussi le portrait
   *  du texte copié : le texte passe alors avant, sauf s'il ne fait que nommer
   *  les fichiers, ou l'adresse de l'image. */
  function pasted<T extends Named>(files: ArrayLike<T>, text: string, html: string): T[] {
    const found = picturesOf(files), names = found.map((f) => nameOf(f.name));
    const told = text.split(/[\r\n\0]+/).some((l) => l.trim() && !/^(https?|file|blob|data):\S+$/i.test(l.trim()) && !names.includes(nameOf(l)));
    const bare = html.replace(/<(style|script|title|xml)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<[^>]*>|&nbsp;|\s/gi, "");
    return told || (bare && !text.trim()) ? [] : found;
  }

  // ---- lire l'en-tête
  /** Format que Word montre tel quel, d'après les premiers octets et non d'après le nom. */
  function sort(b: Uint8Array): "png" | "jpeg" | "gif" | "" {
    const begins = (...x: number[]) => x.every((v, i) => b[i] === v);
    return begins(0x89, 0x50, 0x4e, 0x47) ? "png" : begins(0xff, 0xd8, 0xff) ? "jpeg" : begins(0x47, 0x49, 0x46, 0x38) ? "gif" : "";
  }
  /** Sens et densité (en points par pouce) que dit un bloc TIFF, celui d'un
   *  fichier .tif ou des étiquettes d'une photo ; il commence à `at`. */
  function tags(b: Uint8Array, at: number): { turn: number; dpi: number } {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = { turn: 1, dpi: 0 };
    try {
      const le = b[at] === 0x49, u16 = (i: number) => v.getUint16(i, le), u32 = (i: number) => v.getUint32(i, le);
      if (u16(at + 2) !== 42) return out;
      const dir = at + u32(at + 4);
      let inch = 1;
      for (let i = dir + 2, n = u16(dir); n > 0; n--, i += 12) {
        const tag = u16(i);
        if (tag === 0x112) out.turn = u16(i + 8);
        else if (tag === 0x11a) { const r = at + u32(i + 8); out.dpi = u32(r) / u32(r + 4); }
        else if (tag === 0x128) inch = u16(i + 8) === 3 ? 2.54 : u16(i + 8) === 2 ? 1 : 0;
      }
      out.dpi = out.dpi * inch || 0;
    } catch { /* bloc coupé ou abîmé : ce qu'on en a lu */ }
    return out;
  }
  /** Sens d'une photo JPEG : 1 quand elle est déjà droite. */
  function turned(b: Uint8Array): number {
    for (let i = 2; i + 10 < b.length && b[i] === 0xff && b[i + 1] !== 0xda; i += 2 + b[i + 2] * 256 + b[i + 3]) {
      if (b[i + 1] === 0xe1 && String.fromCharCode(...b.subarray(i + 4, i + 8)) === "Exif") return tags(b, i + 10).turn;
    }
    return 1;
  }
  /** Le même PNG, qui dit sa densité : la base lui donne sa vraie taille. */
  function dense(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
    const chunk = new Uint8Array(21), v = new DataView(chunk.buffer), per = Math.round(dpi / 0.0254);
    v.setUint32(0, 9);
    chunk.set([0x70, 0x48, 0x59, 0x73], 4); // « pHYs », en points par mètre
    v.setUint32(8, per);
    v.setUint32(12, per);
    chunk[16] = 1;
    let crc = ~0;
    for (const x of chunk.subarray(4, 17)) {
      crc ^= x;
      for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    v.setUint32(17, ~crc);
    // Juste après l'en-tête IHDR, qui a toujours 25 octets.
    const out = new Uint8Array(png.length + 21);
    out.set(png.subarray(0, 33));
    out.set(chunk, 33);
    out.set(png.subarray(33), 54);
    return out;
  }

  // ---- préparer
  const HEAVY = "Cette image est trop lourde : 48 Mo au plus.";
  const base64 = (b: Blob) => new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result); ok(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => no(r.error);
    r.readAsDataURL(b);
  });
  /** Redessine une image que Word ne saurait pas montrer : une photo reste un JPEG, le reste devient un PNG. `ground` : la couleur mise dessous. */
  async function redraw(file: File, photo: boolean, dpi: number, ground = ""): Promise<Blob | null> {
    const vector = /svg/i.test(file.type || file.name.slice(-4));
    const url = URL.createObjectURL(vector ? new Blob([file], { type: "image/svg+xml" }) : file), img = new Image();
    try {
      if (!await new Promise<boolean>((ok) => { img.onload = () => ok(true); img.onerror = () => ok(false); img.src = url; })) return null;
      // Un SVG peut ne dire que ses proportions.
      const w = img.naturalWidth || 300, h = img.naturalHeight || 150, k = Math.min(vector ? FINE : 1, WIDEST / Math.max(w, h));
      const paper = document.createElement("canvas");
      paper.width = Math.round(w * k);
      paper.height = Math.round(h * k);
      const pen = paper.getContext("2d")!;
      if (ground) { pen.fillStyle = ground; pen.fillRect(0, 0, paper.width, paper.height); }
      pen.drawImage(img, 0, 0, paper.width, paper.height);
      const drawn = await new Promise<Blob | null>((ok) => paper.toBlob(ok, photo ? "image/jpeg" : "image/png", 0.95));
      if (!drawn || photo || !(vector || dpi)) return drawn;
      return new Blob([dense(new Uint8Array(await drawn.arrayBuffer()), vector ? 96 * k : dpi * k)]);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  /** Ce que Word, ou un agent, saura montrer de ce fichier : tel quel, ou redessiné. */
  async function prepare(file: File, ground = ""): Promise<Blob | null> {
    const head = new Uint8Array(await file.slice(0, 1 << 17).arrayBuffer()), as = sort(head), tilted = as === "jpeg" && turned(head) > 1;
    return as && !tilted ? file : redraw(file, tilted, as ? 0 : tags(new Uint8Array(await file.arrayBuffer()), 0).dpi, ground);
  }
  /** Prépare ces fichiers ; un refus dit pourquoi, et rien n'entre. */
  async function read(files: File[]): Promise<DocxPicture[] | string> {
    const out: DocxPicture[] = [];
    let size = 0;
    for (const file of files) {
      const ready = await prepare(file).catch(() => null);
      size += ready?.size || 0;
      if (size > MOST) return files.length > 1 ? "Trop lourd pour un seul geste (48 Mo au plus) : ajoute ces images en plusieurs fois." : HEAVY;
      const data = ready && await base64(ready).catch(() => "");
      // Pas une image, un dossier qui en porte le nom, ou un fichier disparu depuis.
      if (!data) return `« ${file.name} » ne se lit pas ici : enregistre-la en PNG ou en JPEG.`;
      out.push({ path: file.name, data });
    }
    return out;
  }

  /** L'image que la page montre à cette adresse, pour un agent : ses octets, ou
   *  son dessin sur le blanc de la page (graphique d'Excel, EMF). Rend une
   *  adresse `data:` ; un refus dit pourquoi. */
  async function shown(src: string): Promise<string> {
    const ready = await fetch(src).then(async (r) => (r.ok ? prepare(new File([await r.blob()], "image", { type: r.headers.get("content-type") || "" }), "#fff") : null)).catch(() => null);
    if (!ready) throw new Error("Cette image ne se lit pas ici.");
    if (ready.size > MOST) throw new Error(HEAVY);
    return `data:image/${sort(new Uint8Array(await ready.slice(0, 8).arrayBuffer()))};base64,${await base64(ready)}`;
  }

  return { carries, maybe, picturesOf, pasted, sort, turned, tags, dense, read, shown };
}
export type DocxPicturesApi = ReturnType<typeof createDocxPicturesApi>;
