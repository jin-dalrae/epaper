// Diag boot image: identify wake source on LEDs, then stay awake for REPL.
// No rendering, no Storage, no timers that sleep. Green=POWER, red=BTN1,
// yellow=BTN2. Safety sleep after 30 min so a forgotten badge won't drain.
(function () {
  var w = ESP32.getWakeupPin();
  var name = (w == BTN1) ? "BTN1" : (w == BTN2) ? "BTN2" : "POWER";
  print("DIAG-BOOT wake=" + name);
  Badge.setLEDs(w == BTN1 ? "#f00" : (w == BTN2 ? "#ff0" : "#0f0"));
  setTimeout(function () {
    print("DIAG-SLEEP safety timeout");
    Badge.setLEDs();
    Badge.sleep();
  }, 30 * 60 * 1000);
})();
