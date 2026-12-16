---
name: skydive-paint
description: Draw a picture in a drawing app (Freeform, Paintbrush, Preview markup, Excalidraw in a browser, any canvas app) by planning the drawing as strokes and shapes and letting Skydive draw them step by step, checking screenshots between steps. Use when the user wants Skydive to paint or sketch something.
---

# Painting in tandem

Skydive's mouse is fast; your plan keeps the drawing coherent.

1. **Pick the canvas.** Freeform ships with macOS (`open -a Freeform`, app `com.apple.freeform`).
   Paintbrush or a browser canvas (Excalidraw, tldraw) also work. Maximize the window.
2. **Plan the drawing as layers**, back to front, in canvas-relative terms the model can see:
   "sky: fill the whole canvas light blue", "sun: yellow circle in the top right, about 1/6 of
   the width", "house: brown square centered at the bottom third", "roof: red triangle on the
   square", "text 'Hello, Seoul' under the house".
3. **One layer per `skydive_run`** with `screenshot: true`:
   "In Freeform, draw a yellow filled circle in the top right corner, about one sixth of the
   board width. Use the shape tool. Then stop."
4. **Look at each screenshot** and correct with small steps ("Move the sun a little left").
5. **Finish**: "Select all and export the board as PNG to the Desktop", then tell the user where it is.

Good viral demo: let the user name a subject, show the plan, then let Skydive paint while you
narrate each step in chat. Keep it under 10 steps.
