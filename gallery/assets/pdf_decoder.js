// Generated from gallery/src/browser/pdf_decoder.ts; edit the TypeScript source.
// Chargé dans le worker de pdf.js, AVANT lui (assets/pdf_worker.mjs). Le WebKit de l'app (Mac et
// Linux) n'a pas ImageDecoder : pdf.js y décode chaque JPEG en JavaScript, près d'une seconde pour
// les figures d'une page chargée. `createImageBitmap` le fait dans le code du navigateur.
(function (scope     ) {
  if (scope.ImageDecoder || typeof scope.createImageBitmap !== "function") return;
  /** Un profil couleur logé DANS le JPEG, le navigateur l'appliquerait ; en PDF c'est l'espace
   *  du document qui vaut. WebKit ignore `colorSpaceConversion: "none"` : on le lui cache. */
  function withoutProfile(data                         ) {
    let bytes = data;
    for (let at = 2; at + 16 < data.length && data[at] === 0xff && data[at + 1] !== 0xda; at += 2 + (data[at + 2] << 8 | data[at + 3]))
      if (data[at + 1] === 0xe2 && String.fromCharCode(...data.subarray(at + 4, at + 15)) === "ICC_PROFILE") {
        if (bytes === data) bytes = data.slice();
        bytes[at + 4] = 0;
      }
    return bytes;
  }
  /** Ce que pdf.js demande à ImageDecoder pour un JPEG, et rien de plus : un échec (ou un autre
   *  format) lui fait reprendre son propre décodage. */
  scope.ImageDecoder = class {
    static isTypeSupported(type        ) { return Promise.resolve(type === "image/jpeg"); }
    init                                                                                              ;
    constructor(init) { this.init = init; }
    async decode() {
      const {data, type, desiredWidth: resizeWidth, desiredHeight: resizeHeight} = this.init;
      const image      = await scope.createImageBitmap(new Blob([withoutProfile(data)], {type}), resizeWidth ? {resizeWidth, resizeHeight} : {});
      // pdf.js lit la taille sous les noms d'une VideoFrame
      image.displayWidth = image.width; image.displayHeight = image.height;
      return {image};
    }
    close() {}
  };
})(self);
