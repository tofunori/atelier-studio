/** Une phrase où du code est cité : texte et code alternés, le texte d'abord.
 *  C'est ainsi que le serveur explique un message de TeX (`tex_fault.rs`). */
export type CodeWords = readonly string[];

export function codeWordNodes(doc: Document, words: CodeWords): Node[] {
  return words.map((word, index) => {
    if (index % 2 === 0) return doc.createTextNode(word);
    const code = doc.createElement("code");
    code.textContent = word;
    return code;
  });
}

/** La même en texte seul, le code entre accents graves. */
export function plainCodeWords(words: CodeWords): string {
  return words.map((word, index) => index % 2 === 0 ? word : `\`${word}\``).join("");
}
