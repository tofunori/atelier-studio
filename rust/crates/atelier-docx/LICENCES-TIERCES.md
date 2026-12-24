# Code tiers repris dans atelier-docx

## wordcraft

- Dépôt : https://github.com/storytold/wordcraft (commit `5243244b99a03ee5f272c6ccd2af26f602dc9131`)
- Licence : MIT ou Apache 2.0, au choix ; reprise ici sous licence MIT.
- Ce qui en vient : les règles de comptage des listes mesurées dans Word pour
  Windows (`crates/doc/src/numbering.rs`), réécrites dans `src/lists.rs` ;
  le sort des cellules fusionnées quand on ajoute, retire ou fractionne
  (`crates/doc/src/table.rs`), réécrit dans `src/table_draft.rs` ; le compte des
  numéros de figures et de tableaux, mesuré dans Word pour Windows, et la façon
  dont Word pose une légende (`crates/engine/src/cmd/references/fields.rs`),
  réécrits dans `src/recount.rs` et `src/caption_edit.rs` ; ce qu'une table des
  matières retient et comment elle l'écrit
  (`crates/engine/src/cmd/references/toc.rs`), réécrit dans `src/toc.rs` ; ce
  qu'une mise en page change selon ce qui est choisi, le saut de page qui prend
  son propre paragraphe, et les numéros de ligne que Word ne montre pas sans
  intervalle (`crates/engine/src/cmd/page.rs`), réécrits dans `src/sections.rs` ;
  un style qu'on modifie ou qui prend l'allure d'un paragraphe
  (`crates/engine/src/cmd/para/styles.rs`), réécrit dans `src/style_edit.rs` ; ce
  que le pinceau prend et pose, mesuré dans Word
  (`crates/engine/src/cmd/edit.rs`, `docs/format-painter-reference.md`), réécrit
  dans `gallery/src/browser/docx_studio.ts`.

```
MIT License

Copyright (c) 2026 ArtCraft Team and the WordCraft contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
