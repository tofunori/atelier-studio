/** Les polices des formules. Chacune refait la mise en page de la page quand elle
 *  arrive : elles se chargent d'un coup. Celle qui n'est pas là au bout d'une
 *  seconde ne fait plus attendre. */
export async function formulaFonts(doc: Document, win: Window): Promise<void> {
  const late = [...doc.fonts ?? []].filter((face) => face.status !== "loaded" && /KaTeX/.test(face.family));
  if (late.length) await Promise.race([Promise.all(late.map((face) => face.load().catch(() => undefined))), new Promise((done) => win.setTimeout(done, 1000))]);
}
