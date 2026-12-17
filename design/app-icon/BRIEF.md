# WaterWays app icon brief

WaterWays is an iPhone app (Canada) showing live river water levels, flows and weather for monitoring stations. Its users are mostly anglers and paddlers checking whether a river is fishable or runnable. It's going to the App Store for the first time, and the owner wants a new icon.

## What the owner asked for
- Water and/or fishing themed.
- NOT a ruler, staff gauge or measuring stick (they rejected that idea).
- The current website icon (a white water drop over two white wavy lines on a flat bright-blue rounded square) is the thing being replaced, so don't just redo that.
- Taste: confident, rich colour (the app's glacial-teal palette), no clutter. The app's home screen already has fishing bobbers, fish and a duck drifting down an illustrated river, so a bobber, fish, lure, fly or river motif fits the brand.

## App palette (hex)
- Teal accent: #0B7F8C (dark mode #45C4CC)
- Water: #0A6F7B, deep water: #075761, shallow: #B5DCDF
- Background tint: #F2F6F6, dark ink: #0D2830 / night bg #06171C
- Warm "flow" amber: #B4691C / #E8A562
- Bobber/alert red: #C8322B, yellow #E3AE12

## Hard technical rules (App Store icon)
- Each concept is ONE standalone SVG file, `viewBox="0 0 1024 1024"`, width/height 1024.
- Full bleed: paint the entire 1024×1024 square with an opaque background. No transparency anywhere, no rounded corners of your own (iOS applies the rounded mask itself).
- Keep the important artwork inside the central ~820×820 area; the corners get clipped.
- No text, letters or words. No photos or embedded raster images. No external references, fonts or filters that depend on the renderer beyond standard SVG (gradients are fine; avoid `<filter>` blur effects).
- Must read clearly at 60×60 px on a home screen: one bold idea, few shapes, strong contrast.

## Deliverable
Write exactly 3 distinct concepts into your folder (given in your task), named `1.svg`, `2.svg`, `3.svg`, plus `notes.md` with one short line per concept (name + the idea in one sentence). Make the three genuinely different from each other. Don't edit anything outside your folder.
