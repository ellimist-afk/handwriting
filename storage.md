# How Handwriting stores ink

Written against the code in `src/persistence/PageStore.ts`,
`src/inline/InlineInkStore.ts`, `src/model/PageData.ts`,
`src/model/MarkdownPage.ts`, `src/pdf/PdfIdentity.ts` and
`src/pdf/PdfInkStore.ts`. Where this document and the code disagree, the code
is right.

## the split

Your words stay in the Markdown file. Handwriting never puts ink in it.

Ink and layout live in a sidecar: one main JSON file per note, under
`.handwriting/` at the vault root, named by the note's page id. A note's
handwriting blocks and its slides each have a file of their own beside it
(`<id>.block1.json`, `<id>.slides.json`), and each picture placed on a note
is a `.hwi` file there too.

```
<vault>/
  Some note.md                     your text, plus one frontmatter property
  .handwriting/
    3f2a....json                   the ink for that note
    3f2a...+save-<device>.json.tmp only while a save is in flight
    trash/
      3f2a...-1755881041234.json   a copy kept from a delete
```

## identity

The link between a note and its sidecar is one frontmatter property:

```yaml
---
handwriting-page-id: 3f2a91c8-....
---
```

Handwriting writes it on the first stroke and never again. A note you never
ink on is never modified. The property is hidden from the Properties panel,
which is also what keeps the first stroke from making the note jump.

The sidecar is keyed by that id rather than the filename, so renaming or
moving a note keeps its ink. Move the note to another vault without `.handwriting/`
and the ink does not follow; the id stays in the frontmatter, so putting the
sidecar back later reconnects it.

A note's own paper background and Infinite Canvas choice are kept in its
sidecar, not in its properties. Choosing one on a note you have never inked
on writes the page id, the same one line the first stroke writes. Notes from
earlier versions may still carry `handwriting-paper` or `handwriting-canvas`
lines; they are still read, and each is removed the next time you change that
choice on that note.

Two other frontmatter keys exist and Handwriting does not add either on its
own. `handwriting: page` marked a note for the canvas page view, which the
plugin no longer has; a note carrying it opens as ordinary Markdown, and the
key is left alone rather than stripped. `handwriting-version` appears only on
notes that carry the same older block markers.

## pdfs

PDF ink is stored exactly like note ink: one JSON file per PDF, under
`.handwriting/`, through the same writes, the same conflict checks and the
same trash.

What differs is identity. A note carries its page id in its frontmatter. A
PDF cannot: there is nowhere to put one, and writing into the PDF is the one
thing this feature promises never to do. So the id comes from the file's
content instead, and looks like this:

```
pdf-4c1f9a2b7e0d5836a1c4e9f20b7d8a63
```

That is a SHA-256 over the first 64 KiB of the file plus its exact byte
length, kept to 32 hex characters. The head rather than the whole file
because a hundred-megabyte scan should not be read end to end every time it
opens. The length is in there so truncation cannot forge an identity: two
documents sharing a 64 KiB prefix, like a template and a filled-in copy of
it, differ in length, and that difference reaches the hash.

Three things follow from keying on content:

- Renaming or moving a PDF costs nothing. The ink follows the bytes.
- Two machines syncing the same file agree on the family id by construction,
  with no coordination. This is why ink drawn on a tablet appears on a
  desktop.
- Two copies of the same PDF in one vault are separate INSTANCES: each vault
  file gets its own sidecar, so a fresh copy of a document you already
  annotated starts blank. Export the same source twice and the second file
  is its own clean page, whatever its bytes.

Instances work by path claims. The content hash names a FAMILY; the first
file opened in a family keeps the bare `pdf-<hash>` id (which is exactly the
pre-instance id, so existing sidecars carry straight over), and each further
copy gets `pdf-<hash>-2` and up. Every sidecar records the vault paths it
belongs to, in the sidecar itself - so synced devices agree by reading the
same files, with no coordination.

That is also what keeps renames working: a renamed or moved PDF turns up
with no sidecar claiming its path, but one sidecar's claimed path has just
vanished from the vault - the ink follows. A sidecar with no recorded paths
is older data; the first file to open it adopts it.

The ink is never inside the PDF. It is an overlay from the sidecar, exactly
as on notes. Open the file in any other reader and it is clean; disable the
plugin and it is clean. The file itself is never touched.

**Re-exporting a PDF deliberately does not carry the ink over.** A file that
has been through another editor is a different document, its pages may have
reflowed, and old ink positions would be lies. The sidecar is orphaned rather
than misapplied. The file is kept, nothing is overwritten, and you are told
once.

Stored PDF ink carries `surface: "pdf"`. That marks a separate coordinate
world - page-local CSS pixels at scale 1, measured from the corner of the
page it was drawn on - which must never be read as note-surface geometry.

## the sidecar format

JSON, one object. This build writes version 1
and reads up to version 2.

Stable fields, safe to depend on:

- `schemaVersion` (number)
- `pageId` (string, matches the note's `handwriting-page-id`)
- `surface` (`"inline"` for editor ink, `"pdf"` for ink on a PDF, `"block"`,
  `"slides"` and `"canvas-board"` for those; absent in sidecars written by
  the canvas page view, which the plugin no longer has)
- `strokes` (array; each has `id`, `tool`, `color`, `width`, `createdAt`, and
  points)
- `images` (`id`, position, size, `z`): the pictures placed on a note. Each
  picture's own bytes are a file beside the sidecar, named
  `<page id>+<image id>.hwi`
- `textBoxes` (`id`, position, size, `z`) - written only by the canvas page
  view, which the plugin no longer has. The format still reads and writes
  the key
- `noteCanvas` (boolean, optional) and `notePaper` (`"none"`, `"lines"`,
  `"grid"` or `"dots"`, optional): the note's own Infinite Canvas and paper
  background choices. Absent means the note follows the global setting. A
  value this build does not recognise is kept and written back as found

Internal, and subject to change without a schema bump:

- how stroke points are packed inside a stroke
- rounding of stored coordinates
- the exact spelling of tool and color values
- the naming of conflict, damaged and trash files

**Unknown fields survive.** Anything Handwriting does not recognise, at the
top level or on an individual stroke or box, is preserved verbatim through a
load and save. This is deliberate: an older Handwriting must not delete a
newer Handwriting's data, and in a synced vault both versions are live at
once. A sidecar written by a newer build that still declares a `schemaVersion`
this build can read — 1 or 2 today — opens normally. A sidecar declaring 3
or higher is never written to at all; the note opens read-only for ink so the
newer build's data cannot be overwritten.

Coordinates are note-space CSS pixels at zoom 1. Zoom is a view transform.
No stroke is ever rewritten or rescaled when you zoom.

## when saves happen

A save runs **700 ms after the most recent change**, so a burst of strokes
becomes one write and each pause of that length commits what came before it.

A run of changes with no pause cannot defer a save forever. The first change
of a batch starts a **five-second** clock that later changes do not reset.
Whichever expires first writes the current state. A save that comes due
while the pen is down waits for the pen to lift, and for at most five more
seconds.

Nothing is written on the pen path. The eraser, which fires at input rate,
persists once per gesture at pen-up.

The first stroke on a note that has never been inked is a special case: the
page id must be written into the Markdown before any sidecar keyed to it can
exist, so that write is awaited, and the first sidecar write follows
immediately rather than waiting another 700 ms.

On desktop, closing Obsidian waits up to three seconds for unsaved ink to be
written. A quit that still beats a pending write loses what that write was
carrying. Handwriting also flushes on unload, but Obsidian does not wait for
that flush, so treat it as best effort. Ink that comes in from another device just as you quit Obsidian or
switch to another app can be written over too, if a leftover safety file of
this device can't be moved away and the file that comes in is exactly as big.

## how a write happens

Every save writes the whole page to a temporary file,
`<id>+save-<device>.json.tmp`, and renames it into place as `<id>.json`. A
rename is atomic on the filesystems Obsidian runs on, so an interrupted save
leaves a complete file on disk, never a half-written one.

Writes for one page are serialized, so two saves cannot interleave their
rename dance. A failed write keeps its state queued and retries up to three
times, 1.5 seconds apart, before telling you once.

## recovery

**Interrupted save.** If `<id>.json` is missing but a save's temporary file
is there, the temporary file is loaded and you are told it was recovered.

**Corrupt main file with a good temporary file.** If `<id>.json` cannot be
parsed and its own `.tmp` is a complete, readable-schema page (version 1 or 2) for the same id,
the corrupt bytes are moved to `.handwriting/<id>.damaged-<mtime>.json`, the
temporary file is promoted, and you are told what happened and where the
damaged bytes went. Every condition is re-checked immediately before either
file moves, so a file that changed while the recovery was queued is left
alone. If the temporary file is missing, corrupt, for another page, or a
newer schema, nothing moves and the read-only behaviour below applies.

When it opens a note, Handwriting does not choose between two readable files.

**Corrupt sidecar with nothing to recover from.** The note opens read-only
for ink. The file is not overwritten, so a backup or sync copy can still
repair it. Fix the file and reopen the note, and saving resumes.

**Changed by something else.** Before each write Handwriting checks whether
the file on disk is still the one it last read or wrote, by modification time
and then by a content stamp, because sync tools routinely preserve
timestamps. If it changed, the other version is moved to
`.handwriting/<id>.conflict-<mtime>.json`, your session's ink is written, and
you are told, after the write lands rather than before.

## duplicate notes

A page id must belong to exactly one note. Copying a note copies its
frontmatter, so both copies would read and write the same sidecar.

Handwriting checks for that once Obsidian's metadata index is complete after
startup, and again whenever a note's frontmatter changes. The copy gets a
fresh id and its own copy of the ink; the original is never written. If the
original's ink file cannot be read, the copy gets the fresh id without the
ink, and you are told. A copy that a sync tool made of a note counts as a
copy too. On a copied note, ink you pasted can be gone after a sync, if
another device erased a part out of the middle of the line you copied it from
and moved one of the two pieces.

If Handwriting cannot tell which note is the original, it stops saving on
both and tells you how to resolve it: delete the `handwriting-page-id` line
from the copy, and its next stroke mints a new one.

## deletion and trash

When Obsidian reports that a note was deleted while Handwriting is loaded,
its sidecar is **moved** into `.handwriting/trash/` rather than deleted.
The move comes about ten seconds later, once Handwriting has checked that
the note is really gone: a sync can show a rename as a delete followed by a
create. Ink that another note still carries stays where it is.
That covers deletion inside Obsidian and deletions Obsidian notices on disk
while running. A file removed while Obsidian was closed is never reported, so
nothing moves and the sidecar stays in `.handwriting/`, unreferenced.

`Delete all ink on this note` copies the ink into the trash first, and
refuses to wipe if that copy cannot be written.

Trash files are named `<id>-<timestamp>.json`, with a counter appended if two
land in the same millisecond. The copy `Delete all ink on this note` makes is
named `<id>-<timestamp>-wipe.json`. Nothing in `.handwriting/trash/` is ever
overwritten, so repeated deletions keep every generation. A sidecar that is
provably empty is deleted rather than adding a useless generation.

**Handwriting never empties that folder.** A file leaves it only when its
ink is put back on its note. You can clear out
that folder to get the space back. However, delete those files and your ink
will be gone. So don't do it unless you know what you're doing.

## what to back up

`.handwriting/` and your Markdown files. Both.

`.handwriting/` is hidden, and not every sync or backup tool includes hidden
folders by default. Check yours. If it skips them, the backup is missing
every sidecar.

try using Compatibility with Obsidian Sync, iCloud and Dropbox in the settings and hit Turn on. this will move ink into a visible handwriting/ folder so sync services will pick it up. you can Turn off to move it back to being hidden.

if you use a plugin that cleans up unused attachments and your ink is in the visible `handwriting/` folder, tell it to skip that folder. nothing in your notes links to those files, so it could think they are unused.

Plugin settings live in `.obsidian/plugins/handwriting/data.json`: per-note
camera positions, the selected nib size and color, and the page-id ownership
map used for duplicate detection. Losing it does not touch any ink.

The atomic-write scheme covers an interrupted save. A failing disk still
needs an ordinary backup.
