# WireTrace — Industrial Schematic Terminal Finder

An installable Progressive Web App (PWA) for **Mac desktop** and **Android phone** designed for industrial machinery installations (including multi-enclosure **EPLAN Electric P8 / IEC-81346** schematics).

Upload any PDF schematic and ask questions like:
- *"What terminal do I connect wire 17-2 to?"*
- *"Where does -26X1:6 go?"*
- *"What terminal do I connect Lid Close Switch to?"*

## Dual-Engine Architecture
- **Online (Gemini Vision AI — `gemini-3.5-flash-lite` default):** Uses smart EPLAN page routing, high-resolution page rendering, and zoomed detail crops to visually trace wire lines, terminal strips, and multi-sheet cross-references.
- **Offline (Automatic Fallback):** Automatically switches to a local **EPLAN IEC-81346 parser + multi-sheet wire graph + vector/rung + local OCR** engine when no internet is available:
  - Parses 90°-rotated vertical wire numbers and interruption points (`+MAIN ENCLOSURE/26.2`, `+MAIN ENCLOSURE-26X1:2`, `-17A1:3`)
  - Resolves EPLAN logical sheet numbers (`17`, `26`, `18.a`, `4.a`) to exact 1-based PDF pages
  - Stitches wire runs across enclosures (`+TANGENTIAL TAPING-1` ↔ `+MAIN ENCLOSURE`)
  - Pre-index full schematics with Gemini while on Wi-Fi for instant offline field lookup

## Shared Team Hosting (Shared API Key + Shared PDFs for Everyone)
Because GitHub Pages is static-only (cannot safely hold an API key or store uploaded PDFs across users), WireTrace includes ready-to-deploy **Vercel Serverless Functions (`api/`) + Vercel Blob** storage:

1. Go to [vercel.com/new](https://vercel.com/new) and import **`ourhumancondition/Trace`**.
2. In your Vercel project → **Storage** tab → **Create Database → Blob** (choose **Private** store so both your API key and customer schematics stay private) and connect it to the project.
3. Redeploy once so `BLOB_READ_WRITE_TOKEN` is active.
4. Open your live Vercel URL → click **Settings (gear icon)** → paste your Gemini API key → click **Save API Key & Model for Everyone**.
5. Upload any PDF schematic — it is stored in shared Vercel Blob storage so **every visitor on Mac or Android immediately sees the schematic and can use Gemini Vision with zero setup**, while each device also caches opened PDFs locally in IndexedDB for 100% offline use!

*(Alternatively, you can set `GEMINI_API_KEY` directly in Vercel Project Settings → Environment Variables.)*

## Local Development
```bash
npm install
npm run dev
```
