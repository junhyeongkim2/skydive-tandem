---
name: skydive-figma-design
description: Design screens in the Figma desktop app quickly by writing the design spec yourself and letting Skydive build frames, text and components, then checking and iterating. Use when the user asks for a Figma design, mockup or screen and the Figma desktop app is open.
---

# Figma design in tandem

You decide the design. Skydive moves the mouse in Figma. Keep every Skydive step small.

## 0. Plan (your tools)

1. Write `design/spec.md`: screen size (e.g. iPhone 16, 393×852), grid, colors (hex), type scale,
   components, and each screen as a list of layers top to bottom with exact text.
2. If the Figma MCP server (Dev Mode) is connected, read existing components and variables first
   and reuse them. If not, keep the palette and type scale small (4 colors, 3 sizes).
3. Ask the user which Figma file to use. Open it (`open "figma://file/<key>"` or have them open it).

## 1. Build in small steps

One `skydive_run` per step, app `com.figma.Desktop`, `screenshot: true`:
1. "Create a frame named Home, 393 by 852, fill #0F172A, then stop."
2. "Inside Home, add a text layer 'Good morning' at the top left, 28 px, white, semi-bold, then stop."
3. "Add a rectangle 361 by 120 with corner radius 16 and fill #1E293B below the title, then stop."
Use `expected_text` with the layer name or text you just added (it shows in the layers panel).

Tip: Skydive is quickest with keyboard shortcuts. Mention them: "Press F to draw a frame", "T for text",
"R for rectangle", "Cmd+Option+K to create a component".

## 2. Check and iterate

After each step look at the screenshot (or ask the Figma MCP server for the node tree).
Compare with the spec. If off, send a correcting step ("Move the card 24 px down").
Do not redo whole screens; fix the delta.

## 3. Hand off

When the screen matches the spec: ask Skydive to "Select the Home frame and export it as PNG 2x to
Downloads", then generate code from the spec (or from the Figma MCP server) with your own tools.
Report the file, frames made and any spec items Skydive could not do.
