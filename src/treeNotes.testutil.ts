import ownText from "./treeNotes.testutil.ts?raw";

export const treeHasNotes: boolean = /^[ \t]*\/\//m.test(ownText);
