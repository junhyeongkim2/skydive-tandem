---
name: skydive-paint
description: Draw a picture in a drawing app (Freeform, Paintbrush, Preview markup, Excalidraw in a browser, any canvas app) by planning the drawing as strokes and shapes and letting Skydive draw them step by step, checking screenshots between steps. Use when the user wants Skydive to paint or sketch something.
---

# Painting in tandem

Skydive's mouse is fast; your plan keeps the drawing coherent.

1. **Pick the canvas.** Excalidraw in a browser needs no account (`open -a Safari https://excalidraw.com`, app
   `com.apple.Safari`). Freeform ships with macOS (`com.apple.freeform`); its first launch shows Apple's data notice,
   which the user has to accept. Maximize the window.
2. **Plan the drawing as layers**, back to front, in canvas-relative terms the model can see:
   "sky: fill the whole canvas light blue", "sun: yellow circle in the top right, about 1/6 of
   the width", "house: brown square centered at the bottom third", "roof: red triangle on the
   square", "text 'Hello, Seoul' under the house".
3. **One or two shapes per `skydive_run`** with `screenshot: true` and `timeout_seconds` around 90. Long color work is
   what makes Skydive stall, so in Excalidraw:
   - tools by key: R rectangle, D diamond, O ellipse, L line, P pencil, T text;
   - colors only from the small swatches already visible in the left panel (stroke: black, red, green, blue, orange;
     background: none, pink, green, blue, yellow) and the solid fill icon. No color picker, no hex codes;
   - color and fill stay for the next shape, so say them once per color;
   - give start and end points of each drag as fractions of the canvas, and stay right of the left panel (x > 0.15);
   - a diamond half hidden behind a square makes a roof.
   Example:
   "In Freeform, draw a yellow filled circle in the top right corner, about one sixth of the
   board width. Use the shape tool. Then stop."
   If a call times out, look at the screenshot first: the shape is often there and only the connection was slow.
4. **Look at each screenshot** and correct with small steps ("Move the sun a little left").
5. **Finish**: "Select all and export the board as PNG to the Desktop", then tell the user where it is.

Good viral demo: let the user name a subject, show the plan, then let Skydive paint while you
narrate each step in chat. Keep it under 10 steps.
