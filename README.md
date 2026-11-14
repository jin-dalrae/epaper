# StoryBook for the Espruino ePaper Badge

A pocket ebook holding **100 short motivational stories** of immigrants who found
work and raised families in the San Francisco Bay Area. The ePaper screen keeps
showing your page with zero power, so you can read anytime.

## Buttons

| Button | Does |
|---|---|
| BACK (BTN2) | Next page; on the last page → next story (wraps) |
| BACK from cover | Resume your bookmarked story |
| SIDE (BTN1) | Next story (kept mapped; unresponsive on this badge) |
| SIDE double-tap | Back one story (2nd tap within ~2s of refresh) |
| SIDE + BACK at boot, or BACK held 1.5s | CONNECT MODE: BLE + USB live, nearby-badge radar; BACK exits |

25 seconds after your last press, the "Rae the Pioneer" cover fades in and the
badge sleeps. Plain power-on also shows the cover. Your bookmark is kept.

LEDs: white wink at boot, green/yellow/red while turning story/page/back,
blue in CONNECT MODE (green flash for a newly met badge), 3× red blink when
a render fails (an error message follows on screen).

## Layout

`app/storybook.js` (flashed as `.bootcde`) renders in PORTRAIT (logical 480×800
over the 800×480 panel: hold the badge turned 90° counter-clockwise, top edge
to your left). It saves your place to `sb_state.json`, then idles 25s before
showing the cover and sleeping. Storage files `sb0`…`sb99` hold one
`TITLE\nBODY` story each (shuffled reading order); `sb_idx.json` holds the
count and titles; `cover0`…`cover9` hold 800×48 photo strips.
`scans.txt` logs badge IDs met in CONNECT MODE.

## Cover

`node tools/makecover.js` converts `assets/cover-src.jpg` (Atkinson dither,
transposed for portrait) to `out/cover0`…`out/cover9` plus
`out/cover-preview.png` for checking the crop.

## Flash it

1. Hold BACK ~1.5s while the badge boots (or SIDE + BACK) until CONNECT MODE shows.
2. Plug in USB, then from this folder:

```sh
node tools/pack.js          # stories/stories.json -> out/
./tools/upload.sh           # uploads out/* + app over USB serial
```

3. Press SIDE to start reading from story 1.

## Stories

Source file: `stories/stories.json` (array of `{title, body, source}`).
Packing normalizes text to ASCII and enforces title/body length limits so every
page renders cleanly. `out/SOURCES.txt` records each story's source link.

Stories were paraphrased from public forum posts for personal motivational use.
