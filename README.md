# WireTrace — Industrial Schematic Terminal Finder

An installable Progressive Web App (PWA) for **Mac desktop** and **Android phone** designed for industrial machinery installations (including multi-enclosure **EPLAN Electric P8 / IEC-81346** schematics), backed by **PocketBase** (`https://wiretrace.pockethost.io`) with automatic offline sync.

- **Live App (GitHub Pages):** https://ourhumancondition.github.io/Trace/
- **PocketBase Backend:** https://wiretrace.pockethost.io

## How It Works
- **Shared Gemini API Key (`app_settings` table):** Save your Gemini API key & model (`gemini-3.5-flash-lite` default) once in **Settings → Save API Key & Model for Everyone (PocketBase)** so anyone opening the URL automatically gets Gemini Vision.
- **Shared PDF Schematics (`schematics` table):** Any uploaded PDF (up to 150 MB) is stored in PocketBase and automatically visible to everyone in the **Schematic Library**, while caching locally in IndexedDB on each device for offline field use.
- **Shared AI Discovery Table (`wire_traces` table):** Every wire termination discovered by Gemini Vision (individual searches + full pre-indexing) is written directly to the `wire_traces` table in PocketBase and synced down to every device's local IndexedDB for instant 0ms offline lookup — backed by the built-in **EPLAN IEC-81346** multi-sheet offline tracer.

## One-Time PocketBase Schema Import (5 Seconds)
1. Copy [`pb_schema.json`](./pb_schema.json) (or click **Copy Schema JSON** inside WireTrace's Settings modal).
2. Open https://wiretrace.pockethost.io/_/#/settings/import-collections.
3. Paste the JSON → **Load & Review** → **Confirm** to create `app_settings`, `schematics`, and `wire_traces`.
