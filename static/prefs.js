/* 首屏前应用深浅色，避免闪白。 */
(function () {
  "use strict";
  var stored = null;
  try { stored = localStorage.getItem("ai-report3-theme"); } catch (e) { /* ignore */ }
  var dark = stored ? stored === "dark"
    : !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var html = document.documentElement;
  html.setAttribute("data-theme", dark ? "dark" : "light");
  html.style.colorScheme = dark ? "dark" : "light";
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#151517" : "#ffffff");
})();
