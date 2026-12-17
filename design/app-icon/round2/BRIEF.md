# WaterWays app icon brief — round 2

Read the round 1 brief first for the app, audience, palette and the hard SVG rules: /Users/yirpz/Documents/Waterways/Waterways/design/app-icon/BRIEF.md. Everything there still applies, with one change below about letters.

## What happened in round 1
The owner saw nine concepts and didn't like any of them. They want genuinely new ideas — be more creative and less literal. Round 1 had (don't redo these): a red-and-white bobber on water (twice), a white fish leaping over waves (twice), an aerial S-bend river with a fish or canoe (twice), a copper fishing spoon with a hook, three abstract teal "rapid" strokes, and an amber sunset reflected in a pool inside a circle. You can view them at /Users/yirpz/Documents/Waterways/Waterways/design/app-icon/{claude,astra,neon}/*.svg. Also still off limits: rulers, staff gauges, measuring marks, and the old website icon (a white water drop over two wavy lines on bright blue).

## Existing art you may draw from (optional)
- The v4 redesign mockup, /Users/yirpz/Documents/Waterways/Waterways/design/redesign/waterways-redesign-v4.html: its home page has an animated river with a mallard duck (body #A39079, wing #7E6C58, tail #3B3631, green head #2F6E4E), red-and-white bobbers, and dark fish silhouettes (#021F24) drifting by. The SVG paths are in the `LIFE` object near line 1320. Titles use Archivo Expanded (a wide, bold display face).
- The app's palette is in the round 1 brief.

## Change from round 1
A single letter "W" is allowed as a monogram if it's drawn as a shape (made of water, waves, a river, etc.), not typed text. Still no words, and still no `<text>` element.

## Your direction
Your task message assigns you a direction so the three designers don't overlap. Within it, make 3 concepts that differ from each other in idea and in style (e.g. flat geometric vs layered paper-cut vs bold line art). Each must read at 40–60 px.

## Deliverable
Same as round 1: `1.svg`, `2.svg`, `3.svg` and `notes.md` (`1. Name — idea`, one line each) in the folder your task names. Validate with `xmllint --noout`; root viewBox="0 0 1024 1024", opaque full-bleed background, no `<image>`, `<filter>`, `<text>` or external references. Don't touch anything else and don't commit.
