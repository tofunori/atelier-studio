// Le worker de pdf.js, précédé de ce qui lui manque dans WebKit (pdf_decoder.ts). L'ordre compte :
// pdf.js regarde `ImageDecoder` dès qu'il se charge.
import "./pdf_decoder.js";
export {WorkerMessageHandler} from "./pdfjs/pdf.worker.min.mjs";
