# WireTrace — Industrial Schematic Terminal Finder

An installable Progressive Web App (PWA) for **Mac desktop** and **Android phone** designed for industrial machinery installations (including multi-enclosure **EPLAN Electric P8 / IEC-81346** schematics).

Upload any PDF schematic and ask questions like:
- *"What terminal do I connect wire 17-2 to?"*
- *"Where does -26X1:6 go?"*
- *"What terminal do I connect Lid Close Switch to?"*

## Dual-Engine Architecture
- **Online (Gemini Vision AI):** Uses Gemini 2.5 Flash / Pro with smart EPLAN page routing, high-resolution page rendering, and zoomed detail crops to visually trace wire lines, terminal strips, and multi-sheet cross-references. Add your Gemini API key in **Settings** (stored locally in your browser).
- **Offline (Automatic Fallback):** Automatically switches to a local **EPLAN IEC-81346 parser + multi-sheet wire graph + vector/rung + local OCR** engine when no internet is available:
  - Parses 90°-rotated vertical wire numbers and interruption points (`+MAIN ENCLOSURE/26.2`, `+MAIN ENCLOSURE-26X1:2`, `-17A1:3`)
  - Resolves EPLAN logical sheet numbers (`17`, `26`, `18.a`, `4.a`) to exact 1-based PDF pages
  - Stitches wire runs across enclosures (`+TANGENTIAL TAPING-1` ↔ `+MAIN ENCLOSURE`)
  - Pre-index full schematics with Gemini while on Wi-Fi for instant offline field lookup

## Local Development
```bash
npm install
npm run dev
```

## Build
```bash
npm run build
```
