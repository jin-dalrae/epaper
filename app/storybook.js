// StoryBook v6 - a pocket ebook of 100 Bay Area immigrant stories.
// Runs as .bootcde on the Espruino ePaper Badge (800x480 panel,
// held in PORTRAIT: turn the badge 90 degrees counter-clockwise,
// top edge to your left).
//
// Single-button navigation (SIDE is unresponsive on this badge,
// its mapping stays in case the button revives):
//   BACK              : next page; on the last page -> next story (wraps)
//                       from the cover -> resume your bookmarked story
//   SIDE single       : next story (kept for a working SIDE button)
//   SIDE double-tap   : back one story (2nd tap within ~2s of refresh)
//   CONNECT MODE      : SIDE+BACK together at boot, or BACK held ~1.5s.
//     Blue LEDs, BLE advertising + nearby-badge radar, USB REPL live.
//     Any button exits (auto-exits after 10 min).
// Rest behavior: 25s after your last press, the "Rae the Pioneer" cover
// fades in and the badge sleeps. Plain power-on also shows the cover.
//
// LEDs: white wink at boot ("I woke up"), green/yellow/red for
// story/page/back actions, blue in connect mode, 3x red blink on errors.
(function () {
  var S = require("Storage");

  var COUNT_FILE = "sb_idx.json";
  var STATE_FILE = "sb_state.json";
  var SCANS_FILE = "scans.txt";
  var BLE_ID_FILE = "ble_id";

  var IDLE_MS = 25000;   // rest -> cover after 25s without a press
  var DOUBLE_MS = 2000;  // 2nd SIDE within 2s of refresh = step back
  var SCAN_MS = 4000;    // BLE scan window
  var RESCAN_MS = 20000; // re-scan while in connect mode
  var CONNECT_TIMEOUT_MS = 10 * 60 * 1000; // auto-exit connect mode

  // Portrait canvas (logical 480x800 over the 800x480 panel).
  // Firmware renders 48px horizontal slices, so each slice callback
  // re-applies rotation=1 plus a compensating X offset (slice counter).
  var SLICE_H = 48; // must match Badge.showRendering's slice height
  var W = 480, H = 800, M = 10;
  var TEXT_W = W - 2 * M;

  // Story layout (title block is dynamic: rule/body hug the title).
  var HEADER_Y = 4;
  var TITLE_Y = 28;
  var TITLE_PX = 30, TITLE_LEAD = 36, TITLE_MAX_LINES = 3;
  var BODY_PX = 25, BODY_LEAD = 33;
  var FOOT_Y = 764;

  // Cover layout
  var BAND_TOP = 660; // white title band covers photo bottom

  var BLE_NAME = "RaeStory";

  var idx = null, st = null; // initialized in main (Espruino has no hoisting:
  // functions must be DEFINED before top-level code calls them)
  var lastSideDone = -1e9;
  var idleTimer = 0, w1 = 0, w2 = 0;
  var sliceN = 0, sliceY = 0;
  var connectTimer = 0, rescanTimer = 0;
  var nearbyBadges = -1, nearbyDevices = -1; // -1 = scanning

  function setHeaderFont(g) { g.setFont("6x8:2"); }
  function setTitleFont(g) {
    if (g.setFontVector) g.setFontVector(TITLE_PX);
    else g.setFont("6x8:4");
  }
  function setBodyFont(g) {
    if (g.setFontVector) g.setFontVector(BODY_PX);
    else g.setFont("6x8:3");
  }
  function setCoverTitleFont(g) {
    if (g.setFontVector) g.setFontVector(40);
    else g.setFont("6x8:5");
  }

  // Portrait wrapper: reset the slice counter, track each slice's Y.
  // Draw callbacks apply rotation/offset themselves (cover strips stay
  // unrotated for the fast path; everything else uses rotatePortrait).
  function showPortrait(draw) {
    sliceN = 0;
    return Badge.showRendering(function (g) {
      sliceY = (sliceN++) * SLICE_H;
      draw(g);
    });
  }
  function rotatePortrait(g) {
    g.setRotation(1);
    g.setOffset(-sliceY, 0);
  }
  // Firmware leaves epaperBusy latched if a render throws mid-slices;
  // reset it before showing an error so rendering keeps working.
  function unlockEpaper() {
    try { Badge.epaperBusy = false; } catch (e) {}
  }
  // Latch-proof render: Badge.showRendering throws SYNCHRONOUSLY when the
  // latch is stuck (e.g. after an older crashed render), which a promise
  // .catch can never see. Catch it, unlock, retry once, else fail loudly.
  function safePortrait(draw, onDone, onFail) {
    var p = null;
    try {
      p = showPortrait(draw);
    } catch (e) {
      print("render sync throw, unlocking + retry:", e);
      unlockEpaper();
      try {
        p = showPortrait(draw);
      } catch (e2) {
        onFail("sync:" + e2);
        return;
      }
    }
    p.then(onDone).catch(function (e) { onFail("async:" + e); });
  }
  function blinkRed(n, done) {
    var i = 0;
    var step = function () {
      if (i >= n * 2) { Badge.setLEDs(); done(); return; }
      if (i % 2) Badge.setLEDs();
      else Badge.setLEDs("#f00");
      i++;
      setTimeout(step, 180);
    };
    step();
  }
  function renderFailed(label) {
    unlockEpaper();
    print("render failed:", label);
    blinkRed(3, function () {
      try {
        Badge.showError("Render failed:\n" + label).then(sleepNow).catch(function () {
          sleepNow();
        });
      } catch (e) {
        sleepNow();
      }
    });
  }

  // Connect mode: SIDE+BACK together, or BACK held ~1.5s at boot.
  function wantsConnect() {
    if (BTN1.read() && BTN2.read()) return true;
    var until = getTime() + 1.5;
    while (getTime() < until) {
      if (!BTN2.read()) return false;
    }
    return true;
  }

  function loadIndex() {
    return S.readJSON(COUNT_FILE, 1) || { count: 0, titles: [] };
  }
  function loadState(count) {
    var raw = S.readJSON(STATE_FILE, 1) || { s: -1, p: 0 };
    var fresh = (raw.s | 0) < 0 || count < 1;
    var s = fresh ? 0 : (((raw.s | 0) % count) + count) % count;
    return { s: s, p: Math.max(0, raw.p | 0),
             pc: (raw.pc | 0) > 0 ? (raw.pc | 0) : 99, fresh: fresh };
  }
  function saveState() {
    S.writeJSON(STATE_FILE, { s: st.s, p: st.p, pc: st.pc });
  }

  function loadStory(i) {
    var raw = S.read("sb" + i);
    if (!raw) return null;
    var nl = raw.indexOf("\n");
    if (nl < 0) return { title: raw, body: "" };
    return { title: raw.slice(0, nl), body: raw.slice(nl + 1) };
  }

  // ---- badge radar (connect mode) ----
  function loadSeen() {
    var seen = {};
    try {
      var f = S.open(SCANS_FILE, "r");
      var l = f.readLine();
      while (l !== undefined) {
        var t = ("" + l).trim();
        if (t) seen[t] = 1;
        l = f.readLine();
      }
    } catch (e) {}
    return seen;
  }
  function seenCount() {
    var n = 0, seen = loadSeen();
    for (var k in seen) n++;
    return n;
  }
  function addSeen(id) {
    var seen = loadSeen();
    if (seen[id]) return false;
    try { S.open(SCANS_FILE, "a").write(id + "\n"); } catch (e) {}
    return true;
  }
  function myBleId() {
    var id = null;
    try { id = S.readJSON(BLE_ID_FILE, 1); } catch (e) {}
    if (id === null || id === undefined) {
      id = Math.floor(Math.random() * 0x7fffffff);
      try { S.writeJSON(BLE_ID_FILE, id); } catch (e) {}
    }
    return id >>> 0;
  }
  function bleOn() {
    try {
      NRF.wake();
      var buf = new Uint32Array([myBleId()]);
      NRF.setAdvertising({}, { manufacturerData: buf.buffer });
    } catch (e) { print("BLE advertise failed:", e); }
  }
  function bleOff() {
    try { NRF.sleep(); } catch (e) {}
  }
  function scanOnce(done) {
    var finish = function (devs) {
      devs = devs || [];
      var badges = 0, devices = 0, fresh = 0;
      for (var i = 0; i < devs.length; i++) {
        var d = devs[i];
        if (!d.rssi || d.rssi < -90) continue;
        devices++;
        var md = d.manufacturerData;
        if (md && md.length === 4 && d.rssi > -85) {
          badges++;
          var id = "badge:" + (new Uint32Array(md))[0].toString(16);
          if (addSeen(id)) fresh++;
        } else if (d.id && addSeen("ble:" + d.id)) {
          fresh++;
        }
      }
      nearbyBadges = badges;
      nearbyDevices = devices;
      if (fresh) {
        Badge.setLEDs("#0a0");
        setTimeout(function () { Badge.setLEDs("#007"); }, 1500);
      }
      done();
    };
    try {
      NRF.findDevices(finish, { timeout: SCAN_MS });
    } catch (e) {
      print("BLE scan failed:", e);
      nearbyBadges = 0; nearbyDevices = 0;
      done();
    }
  }

  function disarm() {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; }
    if (w1) { clearWatch(w1); w1 = 0; }
    if (w2) { clearWatch(w2); w2 = 0; }
  }
  function sleepNow() {
    disarm();
    Badge.setLEDs();
    Badge.sleep();
  }
  function armIdle(fromSide) {
    disarm();
    if (fromSide) lastSideDone = getTime();
    w1 = setWatch(function () { onPress(BTN1); }, BTN1, { edge: "rising", debounce: 50 });
    w2 = setWatch(function () { onPress(BTN2); }, BTN2, { edge: "rising", debounce: 50 });
    idleTimer = setTimeout(onIdle, IDLE_MS);
  }

  function onPress(btn) {
    disarm();
    if (idx.count < 1) { showEmptyThenSleep(); return; }
    if (btn === BTN1) {
      var now = getTime();
      if (!st.fresh && (now - lastSideDone) * 1000 < DOUBLE_MS) {
        Badge.setLEDs("#a00"); // double-tap: step back
        st.s = (st.s - 1 + idx.count) % idx.count;
      } else if (st.fresh) {
        Badge.setLEDs("#0a0");
        st.s = 0; st.fresh = false;
      } else {
        Badge.setLEDs("#0a0");
        st.s = (st.s + 1) % idx.count;
      }
      st.p = 0;
      renderStoryThenArm(true);
    } else {
      Badge.setLEDs("#aa0");
      if (st.fresh) { st.s = 0; st.p = 0; st.fresh = false; }
      else if (st.p + 1 >= st.pc) { st.s = (st.s + 1) % idx.count; st.p = 0; }
      else st.p = st.p + 1;
      renderStoryThenArm(false);
    }
  }
  function onIdle() {
    disarm();
    renderCoverThenSleep();
  }

  function renderStoryThenArm(fromSide) {
    var story = loadStory(st.s);
    if (!story) {
      renderFailed("story file sb" + st.s + " missing");
      return;
    }
    safePortrait(function (g) {
      st.p = renderStory(g, story, st.s, idx.count, st.p);
    }, function () {
      saveState();
      Badge.setLEDs();
      armIdle(fromSide);
    }, function (m) {
      renderFailed("story " + m);
    });
  }
  function renderCoverThenSleep() {
    safePortrait(function (g) {
      renderCover(g);
    }, function () {
      saveState();
      sleepNow();
    }, function (m) {
      renderFailed("cover " + m);
    });
  }

  // ---- story page (portrait, dynamic title block) ----
  function paginate(g, body, linesPerPage) {
    setBodyFont(g);
    var lines = g.wrapString(body, TEXT_W);
    var pages = [];
    for (var i = 0; i < lines.length; i += linesPerPage)
      pages.push(lines.slice(i, i + linesPerPage));
    if (!pages.length) pages.push([""]);
    return pages;
  }
  function renderStory(g, story, s, count, p) {
    rotatePortrait(g);
    g.setColor(0).setBgColor(1).clear();
    setHeaderFont(g);
    g.setColor(0).setBgColor(1);
    g.setFontAlign(-1, -1);
    g.drawString("STORY " + (s + 1) + "/" + count, M, HEADER_Y);
    setTitleFont(g);
    g.setColor(3).setBgColor(1).setFontAlign(-1, -1);
    var tlines = g.wrapString(story.title, TEXT_W).slice(0, TITLE_MAX_LINES);
    for (var i = 0; i < tlines.length; i++)
      g.drawString(tlines[i], M, TITLE_Y + i * TITLE_LEAD);
    var ruleY = TITLE_Y + tlines.length * TITLE_LEAD + 4;
    var bodyY = ruleY + 10;
    var linesPerPage = Math.max(1, Math.floor((FOOT_Y - bodyY) / BODY_LEAD));
    g.setColor(0);
    g.fillRect(M, ruleY, W - M, ruleY + 2);
    var pages = paginate(g, story.body, linesPerPage);
    st.pc = pages.length;
    if (p >= pages.length) p = 0;
    setHeaderFont(g);
    g.setColor(0).setBgColor(1).setFontAlign(1, -1);
    g.drawString("PAGE " + (p + 1) + "/" + pages.length, W - M, HEADER_Y);
    setBodyFont(g);
    g.setColor(0).setBgColor(1).setFontAlign(-1, -1);
    var lines = pages[p];
    for (var j = 0; j < lines.length; j++)
      g.drawString(lines[j], M, bodyY + j * BODY_LEAD);
    setHeaderFont(g);
    g.setColor(0).setBgColor(1).setFontAlign(-1, -1);
    g.drawString("BACK: next page - last: next", M, FOOT_Y + 2);
    var bw = TEXT_W, bx = M, by = FOOT_Y + 22, bh = 8;
    g.setColor(0).fillRect(bx, by, bx + Math.round(bw * (s + 1) / count), by + bh);
    g.drawRect(bx, by, bx + bw, by + bh);
    return p;
  }

  // ---- cover (portrait): photo strips unrotated (fast), chrome rotated ----
  function renderCover(g) {
    g.setRotation(0);
    g.setOffset(0, -sliceY);
    var strip = S.read("cover" + (sliceY / SLICE_H));
    if (strip) {
      g.setColor(0).setBgColor(1);
      g.drawImage({ width: 800, height: 48, bpp: 1, buffer: strip }, 0, sliceY);
    }
    rotatePortrait(g);
    g.setColor(1).fillRect(0, BAND_TOP, W - 1, H - 1);      // title band
    g.setColor(3).fillRect(0, BAND_TOP - 2, W - 1, BAND_TOP + 1); // red rule
    g.setColor(0);
    g.drawRect(3, 3, W - 4, H - 4);                          // frame
    setCoverTitleFont(g);
    g.setFontAlign(0, 0);
    g.setColor(0).drawString("RAE THE PIONEER", W / 2 + 2, 694);
    g.setColor(3).drawString("RAE THE PIONEER", W / 2, 692);
    setHeaderFont(g);
    g.setColor(0).setBgColor(1);
    var l1 = st.fresh ? "100 bay area stories" : ("bookmark: story " + (st.s + 1) + "/" + idx.count);
    var l2 = st.fresh ? "press BACK to begin" : "BACK to read";
    g.drawString(l1, W / 2, 732);
    g.drawString(l2, W / 2, 756);
  }

  // ---- connect mode ----
  function renderConnect(g) {
    rotatePortrait(g);
    g.setColor(0).setBgColor(1).clear();
    if (g.setFontVector) g.setFontVector(40); else g.setFont("6x8:4");
    g.setColor(0).setFontAlign(0, 0);
    g.drawString("CONNECT MODE", W / 2, 200);
    g.setColor(3).fillRect(M, 248, W - M, 251);
    g.setFont("6x8:2");
    g.setColor(0);
    g.drawString("BLE+USB live as " + BLE_NAME, W / 2, 300);
    g.drawString(nearbyBadges < 0 ? "scanning..." : ("badges nearby: " + nearbyBadges), W / 2, 344);
    g.drawString(nearbyDevices < 0 ? "" : ("BLE devices: " + nearbyDevices), W / 2, 376);
    g.drawString("badges met total: " + seenCount(), W / 2, 420);
    g.drawString("upload.sh, then BACK.", W / 2, 484);
    g.drawString("BACK exits.", W / 2, 516);
  }
  function drawConnectScreen(done) {
    safePortrait(function (g) { renderConnect(g); }, done, function (m) {
      unlockEpaper();
      print("connect screen failed:", m);
      done(); // stay awake anyway; BLE+USB still work
    });
  }
  function enterConnectMode() {
    disarm();
    Badge.setLEDs("#007");
    bleOn();
    nearbyBadges = -1; nearbyDevices = -1;
    print("StoryBook connect mode: BLE+USB live, BACK exits.");
    w1 = setWatch(function () { exitConnectMode(); }, BTN1, { edge: "rising", debounce: 50 });
    w2 = setWatch(function () { exitConnectMode(); }, BTN2, { edge: "rising", debounce: 50 });
    connectTimer = setTimeout(exitConnectMode, CONNECT_TIMEOUT_MS);
    var cycle = function () {
      drawConnectScreen(function () {
        scanOnce(function () {
          drawConnectScreen(function () {
            rescanTimer = setTimeout(cycle, RESCAN_MS);
          });
        });
      });
    };
    cycle();
  }
  function exitConnectMode() {
    if (connectTimer) { clearTimeout(connectTimer); connectTimer = 0; }
    if (rescanTimer) { clearTimeout(rescanTimer); rescanTimer = 0; }
    disarm();
    bleOff();
    renderCoverThenSleep();
  }

  function showEmptyThenSleep() {
    unlockEpaper();
    try {
      Badge.showError(
        "No stories yet.\nHold BACK 2s at boot for CONNECT MODE,\nthen run tools/upload.sh"
      ).then(sleepNow).catch(function () { sleepNow(); });
    } catch (e) {
      sleepNow();
    }
  }

  // ---- main ----
  Badge.setLEDs("#333"); // boot wink: "I woke up"
  var winkUntil = getTime() + 0.3;
  while (getTime() < winkUntil) {}
  try {
    if (S.list().indexOf("cover.img") >= 0) S.erase("cover.img"); // legacy v2/v4 file
  } catch (e) {}
  idx = loadIndex();
  st = loadState(idx.count);
  if (wantsConnect()) {
    enterConnectMode();
    return; // STAY AWAKE
  }
  if (idx.count < 1) { showEmptyThenSleep(); return; }
  var woke = ESP32.getWakeupPin();
  if (woke == BTN1) onPress(BTN1);
  else if (woke == BTN2) onPress(BTN2);
  else renderCoverThenSleep(); // plain power-on: rest = cover
})();
