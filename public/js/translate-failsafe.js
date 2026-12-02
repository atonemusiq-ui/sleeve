// Never leave the page hidden if the translator can't run (app/AutoTranslate.tsx).
// Loaded from app/layout.tsx for non-English visitors. Kept as an external
// file so the Content Security Policy needs no inline scripts.
setTimeout(function () {
  document.documentElement.classList.remove("fyby-translating");
}, 2500);
