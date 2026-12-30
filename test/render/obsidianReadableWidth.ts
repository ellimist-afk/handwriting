const REAL_OBSIDIAN_CSS = `
body { --file-line-width: 700px; --font-text: monospace; --line-height-normal: 1.5; --caret-color: #000; }
.markdown-source-view.mod-cm6.is-readable-line-width .cm-sizer {
  max-width: var(--file-line-width);
  margin-left: auto;
  margin-right: auto;
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-content {
  max-width: var(--file-line-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-line {
  max-width: var(--file-line-width);
}
.markdown-source-view.mod-cm6.is-readable-line-width .cm-line.HyperMD-table-row {
  max-width: 100%;
}
.markdown-source-view.mod-cm6 .cm-editor {
  flex: 1 1;
  min-height: 0;
}
.markdown-source-view.mod-cm6 .cm-scroller {
  font-family: var(--font-text);
  line-height: var(--line-height-normal);
  scrollbar-gutter: stable;
}
.markdown-source-view.mod-cm6 .cm-sizer {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  width: 100%;
  min-height: 100%;
}
.markdown-source-view.mod-cm6 .cm-contentContainer {
  flex: 1 1 auto;
  display: flex;
  align-items: stretch;
  overflow-x: visible;
}
.markdown-source-view.mod-cm6 .cm-content {
  flex-basis: unset !important;
  width: 0;
  caret-color: var(--caret-color);
  min-height: unset;
  padding: 0;
}
.markdown-source-view.mod-cm6 .cm-content > * {
  margin: 0 !important;
  display: block;
}
`;

export default REAL_OBSIDIAN_CSS;
