// One-shot render battery, run via: espruino -p PORT -e "$(cat tools/battery.js)"
// Prints T-tags; the last tag before a hang/failure names the broken step.
// (No $ or backticks in this file: it travels through double quotes.)
print("T0-MEM", JSON.stringify(process.memory()));
print("T0-ERR", JSON.stringify(E.getErrorFlags()));
print("T0-FILES", require("Storage").list().join(","));
print("T0-HASVECTOR", !!Graphics.createArrayBuffer(8, 8, 2).setFontVector);
Badge.showRendering(function (g) {
  g.setColor(0).setBgColor(1).clear();
  g.setFont("6x8:2");
  g.drawString("LANDSCAPE-OK", 10, 10);
}).then(function () {
  print("T1-LANDSCAPE-RENDER-OK");
  print("T1-MEM", JSON.stringify(process.memory()));
  return Badge.showRendering(function (g) {
    g.setRotation(1);
    g.setOffset(0, 0);
    g.setColor(0).setBgColor(1).clear();
    g.fillRect(0, 0, 100, 800);
  });
}).then(function () {
  print("T2-ROTATE-PRIMITIVE-OK");
  return Badge.showRendering(function (g) {
    g.setRotation(1);
    g.setOffset(0, 0);
    g.setColor(0).setBgColor(1).clear();
    if (g.setFontVector) g.setFontVector(30); else g.setFont("6x8:4");
    g.drawString("ROTATE-TEXT", 10, 400);
  });
}).then(function () {
  print("T3-ROTATED-TEXT-OK");
  var s = require("Storage").read("cover0");
  print("T4-STRIP", s ? ("len=" + s.length) : "MISSING");
  if (!s) { print("BATTERY-DONE-NOSTRIP"); return null; }
  return Badge.showRendering(function (g) {
    g.setColor(0).setBgColor(1);
    g.drawImage({ width: 800, height: 48, bpp: 1, buffer: s }, 0, 0);
  });
}).then(function () {
  print("T4-STRIP-DRAW-OK");
  print("T4-MEM", JSON.stringify(process.memory()));
  print("BATTERY-DONE");
}).catch(function (e) {
  print("BATTERY-FAIL", e && e.message ? e.message : e);
});
