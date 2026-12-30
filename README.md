# Handwriting

Handwrite, draw, highlight, and erase directly on your notes and PDFs.

![picking a pen color, writing, highlighting, then underlining on a note in Obsidian](docs/assets/write.gif)

Open a note and write. The note stays a `.md` file.

## removing the plugin

your ink is not stored "in" the markdown. it lives in a folder at your vault root, separate from the editor's text.

disable the plugin and your notes STAY EXACTLY THE SAME - the ink just stops rendering. re-enable and it comes back.

![turning the plugin off: the ink goes away and every word stays where it was](docs/assets/plugin-off.gif)

one line is written to the invisible frontmatter of a note when you first write on it - `handwriting-page-id`.

a note you never inked on is never modified.

## what it does

Here's a demonstration of some of the features: https://youtu.be/uWcOWixkxEk

### right now you can

* handwrite, highlight; color palette, size sliders, choose your favorites
* erase; two modes, size slider
* lasso; compatible with side button; move the selection, delete it, resize and rotate it, copy/paste it across notes
* insert space tool; moves ink + text
* undo/redo ink + text
* copy/paste ink

### write on pdfs

* pdfs: annotate anywhere, export the pdf with ink; snip with lasso; copy or highlight pdf text

### features

* data yours forever
   * your ink is all stored here: your vault's `.handwriting/` folder
   * [what that folder looks like](https://github.com/ellimist-afk/handwriting#where-is-ink-stored)
* pressure sensitivity, ink prediction + smoothing
* palm rejection
* draw + pan with the mouse if you want
* movable pen toolbar with auto-hide
* custom colors + RGB swatch picker for every pen and highlighter
* true infinite canvas
* pinch to zoom (pdfs, infinite canvas notes, and regular notes if you turn it on)
* lined, grid, and dotted paper background per note or global toggle
* export/flatten ink as svg or pdf
* page guides on infinite canvas notes
* snip selections out of pdfs as pngs
* ink works in embeds
* handwriting to shape snap; resize and rotate, ten shapes
* works on slides
* attach ink to text
* Obsidian .canvas boards: write on canvas files :)
* handwriting blocks: drawings that sit between your paragraphs and move with them
* image module: put images anywhere on a note and draw on them
* automatic ink attach mode
* pen only mode (touch off)

### works on

windows · macos · linux · ipad · boox · android

### doesn't really work on

iphone

---

### ipad notes

> turn off Scribble or ios will draw its own black ink over your strokes, and its scratch-out gesture may delete ink.
>
> **iPad Settings → Apple Pencil → Scribble → Off**

### android notes

> android's side button lacks the functionality required for hold to erase - so android's side button works a little bit differently. you have to hover and click the side button to switch to eraser mode, hover and click again to toggle it off.

---

## installing

### method 1 - the community plugin directory

it's in the community plugin directory:

1) Settings
2) Community plugins
3) Browse
4) search Handwriting
5) Install and enable

### method 2 - direct link

can also just get it here:

https://community.obsidian.md/plugins/handwriting

## using it

### settings

**most of Handwriting's options live in Settings > Handwriting.** 

### toolbar

the toolbar sits top right by default. you can drag and drop the toolbar. you can also collapse it by tapping the arrow. there are nine spots to choose from. location and visibility can also be changed in Handwriting settings.

open the settings and customize the buttons in your own toolbar. vertical toolbar available.

![the Handwriting toolbar](docs/assets/toolbar.png)

![dragging the collapsed toolbar around the nine spots, then tapping it open](docs/assets/toolbar-spots.gif)

### escape

`Esc` closes most controls, then drops you back to the text in most cases.

### tools

tap a tool and use it: pen, highlighter, eraser, lasso, insert space, or pan. tap More if buttons are hidden.

tap the pen, highlighter, or eraser again while it is selected to open its controls.

![the pen's controls: size slider and colors](docs/assets/pen-menu.png)

### keyboard button

the keyboard button disables pen input so a tap can place the caret and open the on-screen keyboard. this may be useful for viewing pdfs. tap it again to get the pen back. `Handwriting: Keyboard on / off` does the same from the command palette.

![keyboard button on](docs/assets/keyboard.gif)

### pen only mode

only your pen writes. touch is blocked, so you can rest your hand on the screen. you can still scroll in the margins, or on the edge strips if Infinite canvas is on.

so far this only works on notes and .canvas files

### pen side button

you can change what the side button does. this is useful for android and S pen users but others might find it useful. android users will get a "click while hovering to toggle eraser" function while everybody else get "hold to erase OneNote style" when changing this setting. this is due to a quirk in android

### paper and infinite canvas

you can turn infinite canvas or paper backgrounds on/off individually per-note with the buttons in the top right:

![the paper and infinite canvas buttons at the top right of a note](docs/assets/note-buttons.png)

you can also change it via the three dot menu in the top right. But the buttons are easier. there is no difference between the two ways, frontend speaking

you may also find the global option in the Handwriting settings menu. `Handwriting: Paper: none / lines / grid / dots` in the command palette cycles through the paper backgrounds.

![the paper background picker: global, none, lines, grid, dots](docs/assets/paper.png)

with infinite canvas on you can zoom out and keep writing past the edge of the note. `Fit` zooms so all of your ink fits on screen.

![infinite canvas: zooming out to 20%, then Fit](docs/assets/canvas.gif)

turn on `Zoom on regular notes` in Handwriting settings to zoom on regular notes. it's off by default. if you turn it off again, your note goes back to 100% zoom.

turn on **Page guides** in Handwriting settings to see faint lines where each page ends on an infinite canvas note. these won't show up in exports. default off.

### mouse input

to write with your mouse, run `Handwriting: Mouse on / off`.

with mouse ink on, a click draws. on a pdf, Ctrl+click a link icon to open its note (Cmd+click on a Mac).

### extra commands for hotkeys

enable Extra commands for hotkeys in Handwriting settings (under Commands) to add these commands to the command palette:

* `Handwriting: Ink color: next`
* `Handwriting: Pen color: next`
* `Handwriting: Highlighter color: next`
* `Handwriting: Ink size: next`
* toggles for eraser, lasso, insert space and pan
* `Handwriting: Pen preset 1` through `4`
* `Handwriting: Highlighter preset 1` through `4`
* a save command for each preset slot

this is useful because each command can be assigned its own hotkey. for power users.

the commands are hidden by default because their sheer number makes other Handwriting commands harder to find. disabling the setting removes them from the palette but will preserve hotkey assignments.

### shape snap

hold the pen still for about a third of a second at the end of a stroke to snap it into a line, arrow, triangle, rectangle, pentagon, hexagon, octagon, star, circle or ellipse.

keep the pen down after it snaps and move it to resize and rotate the shape. lift to keep it. you can also lasso it later to resize or rotate it.

![a rough star, arrow and hexagon each snapping clean on a hold, then the star lassoed, resized and rotated](docs/assets/snap.gif)

with a mouse, pause at the end of a stroke and select Snap.

![the Snap button that shows up after a mouse stroke](docs/assets/snap-mouse.png)

### lasso and snip

you can lasso ink to move or copy and paste it anywhere in the note, or across different notes. You can also use `Handwriting: Snip the selection to an image` to save what you lassoed as a png next to the file and copy a link to it to your clipboard, so you can paste it into a note.

on a note you can also resize and rotate what you lassoed: drag a corner to resize it, or the knob above it to rotate it.

![lassoing a drawing, dragging it, and snipping it](docs/assets/lasso.gif)

### attach ink to text

if i circle a word, i want the circle to follow the word. use the lasso to attach ink, or turn on automatic ink attach mode.

with automatic ink attach mode turned on, Handwriting will attempt to attach your ink to the nearest text automatically as you write. previously you had to do this manually with the lasso.

lasso some ink next to your text, then tap the link button on the selection. the ink now moves with that text when that text moves. when you attach it initially, the hooked text will highlight itself. if your ink hooked the wrong text, drag the pin to the correct text.

tap attached ink with your finger to select it. attached ink shows a small grey link icon at its top-left. 'group attach' will work when lassoing together different attached ink groups. 

you can undo and redo attaching.

both are also commands: `Handwriting: Lasso: attach ink to text` and `Handwriting: Lasso: detach ink from text`.

![attaching ink to text](docs/assets/attach.gif)

### insert space

tap insert space, press on a line and drag down. everything below the line follows your pen, so you get room to write.

![insert space: dragging down from a line to make room, then drawing in it](docs/assets/insert-space.gif)

### images

run `Handwriting: Insert image`, or paste after drawing.

to put a picture out in space, *draw something with your pen first*, then paste right after. it will land where your mouse is or where you last touched the page with your pen. lasso all the way around it (get all four corners), or click it with a mouse, and you can drag or resize it from there. if you tap, click or type before you paste, it goes inline like normal. i did this because i still don't feel comfortable taking over native Obsidian functions. `Handwriting: Insert image` on the other hand always puts it out into space.

out in space, Handwriting takes over image handling. which means nothing is written to your note, and now you can resize pictures and drag them from one end of a note to the other without worrying about modifying your note's text.

with automatic ink attach mode on, anything you draw on the image will move with the image. with it off, you can select the image either by lasso or mouse click and tap the link button to attach any ink touching the image.

### handwriting blocks

run `Handwriting: Insert handwriting block`.

Handwriting blocks grow as you draw, shrink as you erase, and move with your text. those of you who have used Ink should be familiar with the concept.

if i draw a diagram between two paragraphs, i want the second paragraph to get out of my way. i use handwriting blocks here.

### boox and e-ink users

if you're having latency issues on a Boox device, try turning on Boox mode in Handwriting's settings under Pen. it might help a little.

every redraw costs on e-ink, so it turns off smoothing, the pen reticle and animations, and sizes prediction for e-ink delay. your old settings come back when you turn it off.

### pdfs and exporting

you can annotate pdfs. same toolbar. same tools

![writing in the margin of a pdf page, then highlighting a phrase](docs/assets/pdf.gif)

select text on a pdf and a small bar pops up with Copy and Highlight. Highlight puts a highlighter stroke over each line you selected.

* `Handwriting: Export ink as an SVG (handwriting only)` and `Handwriting: Export ink as a PDF (handwriting only)` export your handwriting by itself, cropped to the ink
* `Handwriting: Flatten ink into a copy of this PDF` draws the ink into a copy of the pdf so anyone can open it

![flattening a pdf: the copy opens in a new tab with the ink drawn in](docs/assets/pdf-flattened.gif)

you can also use the native Obsidian Export to PDF command. the page is shrunk to fit the paper export, so your ink should stay on its words. warning: text can come out a little smaller than a plain export.

![a note exported with Export to PDF: the typed text, then the ink below it](docs/assets/export-pdf.gif)

### link ink to a note

lasso some ink on a pdf, tap the link button and pick a note. a small link icon will appear at the top left of the ink. tap the icon with your finger, or click it, and the note opens.

on a note, lasso your handwriting and run `Handwriting: Lasso: link to a note`. pick the note you want to link to. Handwriting will put the link at the end of the line and attach your ink to it.

### ink works on slides too

`Handwriting: Toggle slides ink` turns it on while you present.

![ink on a slide while presenting](docs/assets/slides.png)

* `Handwriting: Presentation: undo ink` and `Presentation: redo ink`
* `Handwriting: Clear ink on this slide`
* `Handwriting: Clear all presentation ink`

### canvas boards

open the canvas file and write anywhere on it, just like a note.

draw on a card, tap the card, then tap the link button under it. now the drawing moves with the card.

### ink color

different vaults have different themes. white ink is harder to see on white themes, black ink is harder to see on dark themes. these settings help with this issue.

* **Ink color in notes and PDFs** shows black ink as white on dark backgrounds, and white ink as black on light ones, in notes and pdfs. setting this to default keeps your original colors.
* **Ink color in flattened PDFs** does the same when you flatten ink into a pdf. default is automatic.
* **Ink color in exports** does the same in exports, prints and snips. default is automatic.

### resetting a note

`Handwriting: Delete all ink on this note` and `Handwriting: Delete all ink on this PDF` are in the command palette. running these commands will still save a copy of your ink and also you can undo the action with ctrl+z

![Recover ink: Restore](docs/assets/recover.gif)

![Recover ink: New note](docs/assets/recover-new-note.gif)

---

### obsidian sync notes

> `.handwriting/` is a hidden folder. many sync services do not sync hidden folders by default, including Obsidian Sync, iCloud and Dropbox.
>
> if you use one of these services, enable **Compatibility with Obsidian Sync, iCloud and Dropbox** in Handwriting settings.
>
> Obsidian Sync also needs **Sync all other types** turned on (Settings, Sync, selective sync). ink is saved as `.json` files, and Obsidian Sync skips those by default.

---

## how it works

this is a section dedicated to anyone curious about the mechanisms

to sum up: Obsidian's live editor handles the Markdown. transparent canvas layer above it draws the ink. then logic layer decides whether or not the thing poking it is a pen, a finger, or a palm

### where is ink stored

your ink is one json file per note in /.handwriting/

(your vault)/.handwriting/

![the .handwriting folder: one json file per note](docs/assets/ink-folder.png)

sidecar is a digital photography term that refers to a small file besides a main file, that holds information about the main file. this is a useful analogy

in this case, the sidecar stores your ink as coordinates - your note is linked to your ink by a single properties line in the properties field of your note. this link + the coordinates tells Obsidian where all the ink is

![source view of a note: the handwriting-page-id line in the frontmatter](docs/assets/page-id.png)

what this means practically is that no matter what happens to the ink, the text in your note will be safe, as the note itself is not modified (besides its frontmatter).

### why the ink looks good

a typical pen reports ~200-250 dots/events a second. what other handwriting apps probably do (almost certainly) is draw straight lines between each dot - this is what causes the jaggedness or spikiness on boox or other e-ink devices, also because the pen trembles a bit naturally

what i did is smooth the curve by adding the previous dot into the calculation. this causes bad perceived lag, so i had to replace the last stretch of the curve to the pen tip with a straight line in real time

### how does it stay still

ink coordinates are stored in the sidecar. origin is at the top-left of the text column, absolute y down the document.

any transformation of the viewport, Handwriting calculates where that part of the note is on your screen and redraws the ink. then, Handwriting matches the overlay to the live editor pane.

this sounds pretty straightforward. 

however if you resize Obsidian, resize a window pane, change the font size, pinch the screen, zoom with ctrl+, ctrl-, or ctrl & scroll, use a theme that moves the text column, use a theme that moves the live editor, change the readable line length setting, or simply pan, the coordinates must transform to match

### how attached ink works

when you attach ink to text, the plugin saves that text's position in the document. i tried using line numbers first but Obsidian line numbers are so fragile instead i just used spatial position in the document again. to place the ink, Handwriting searches for the text, reads its new position, and moves the ink by the difference. 

this method is extremely cheap: each move or redrawing costs the same, bc typing doesnt rewrite the strokes. it's O(n); type above twenty drawings and the plugin updates twenty numbers.

the attach to ink feature is intended as a workaround to fix ink sync between devices; if your desktop with a large screen doesn't wrap a paragraph, and your phone with its smaller screen does, ink might end up next to different text on your different devices. on the other hand if you use the attach ink feature, attached ink will just stay with its attached text, whatever screen you are on. you still must manually lasso and attach, or turn on automatic ink attach mode.

the attachment info lives as JSON in your vault’s .handwriting folder with everything else

### how images work

i eventually want OneNote style behavior where you can place text, images, and ink anywhere you want.

writing ink anywhere was the first major step towards that goal. the image module is the second.

to put an image anywhere on the page, the position of the image must be written down somewhere.

lots of image handling plugins write it directly into the note. i consider this an effective but slightly dirty solution. imagine a string, something like `<img src="bird.png" style="left:412px; top:96px; width:300px">` placed in the middle of your note just to record the position and dimensions of a picture.

i did not want to insert strings. Handwriting promises to only write one line into your note's properties.

the solution was obvious in hindsight: Handwriting already does math that saves the position and dimensions of every ink stroke. i reuse that calculation on the corner of each picture and store the data in the ink json file. now i have coordinates and dimensions for each picture.

what this means practically is that i can now move an image on a .md note from one end to the other, without affecting any of the text.

### undo/redo

if you draw, type, then erase, ctrl+z will undo those things in the order you did them. insert space, highlighter, shape snap; almost all ink actions in Handwriting are built to be undo/redo-able.

each ink action has to be translated to be recorded in obsidian's undo history.

teaching these operations to participate in the editor's history alongside text gives seamless undo/redo for text and ink

if you have any questions i will try to answer as best i can

## reporting problems

[open an issue](https://github.com/ellimist-afk/handwriting/issues/new/choose). report what happened. remember to include which device and pen please.

EZ-MODE reporting:

run `Handwriting: Bug report: record`.

reproduce the bug.

run `Handwriting: Bug report: send`.

press `Upload` on that window and the report comes straight to me 🙂 paste the id it gives you into your issue or the reddit thread so I know where it came from.

for those of you nervous about sending bug reports: the report holds pen strokes (coordinates and timings) and a few other non-identifying info like cursor offset and the scroll position. it never holds your note's text. 

no data will leave your device unless you press the Upload button. still uncomfortable with telemetry? `Copy` and `Save to Vault` buttons are offline ways to do bug reports

once a week Handwriting reads a public file on its GitHub to see the newest version number. no data is sent. however GitHub can see your ip address, same as when you visit a website. you can turn this check off in Handwriting settings.

## coming soon

* handwriting to text (ocr)
* handwriting to math / latex
* search your handwriting
* handwriting [ [ backlinks ] ] in the document
* movable text boxes
* true OneNote import -> edit imported ink
* scribble/cross out to erase
* ruler + compass
* laser pointer

## money

Handwriting is free. i still work on it almost every night. if you want to buy me a coffee:
https://ko-fi.com/ellimistafk

thank you for using my plugin.

## license

CC BY-NC-ND 4.0

## why i built this

back in uni i remember taking biochem notes on a Surface Pro 4. drawing structures and typing labels on the same OneNote page felt like literal magic. it has been more than 10 years since those halcyon days. i'm driven to try and recreate that same magic again, but in Obsidian. i hope you find my plugin useful.

Handwriting is designed for students, educators, engineers, artists, or anyone who needs to handwrite and type in Obsidian.
