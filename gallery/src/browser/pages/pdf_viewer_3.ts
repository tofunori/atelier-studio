
  import * as pdfjsLib from "/.fig_thumbs/pdfjs/pdf.min.mjs";
  window.pdfjsLib = pdfjsLib;
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/.fig_thumbs/pdf_worker.mjs";
  window.__pdfjsResolve(pdfjsLib);
