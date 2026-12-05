/**
 * [omp-windows patch] The prompt composer, as dictation uses it.
 *
 * OMP 19 removed replaceable editor components (`setEditorComponent`,
 * `CustomEditor`). The composer is reached through `ctx.ui` instead, which
 * can insert at the caret and read the draft, but cannot read or move the
 * caret. So the open phrase is no longer drawn dim inside the draft: it shows
 * in a widget above the composer, and only finished phrases are inserted.
 * Inserting (not rewriting the draft) keeps the caret, attachments and undo
 * history the user's.
 */

/** The part of `ctx.ui` dictation needs. */
export type ComposerUi = {
	getEditorText(): string;
	setEditorText(text: string): void;
	pasteToEditor(text: string): void;
	setWidget(key: string, content: string[] | undefined): void;
};

const PREVIEW_WIDGET = "dictation-preview";
const DIM_ON = "\x1b[2m";
const DIM_OFF = "\x1b[22m";

export class DictationEditor {
	constructor(private readonly ui: ComposerUi) {}

	/** Show the phrase still being spoken; an empty string removes it. */
	preview(text: string): void {
		this.ui.setWidget(PREVIEW_WIDGET, text.length > 0 ? [`${DIM_ON}${text}${DIM_OFF}`] : undefined);
	}

	/** Insert a finished phrase at the caret. */
	insert(text: string): void {
		// The caret is not readable; the draft's end stands in for it when
		// deciding whether the phrase needs a space in front.
		const draft = this.ui.getEditorText();
		const lead = draft.length > 0 && !/\s$/.test(draft) ? " " : "";
		this.ui.pasteToEditor(lead + text);
	}

	/** Empty the composer and return what it held (voice-only mode sends it). */
	takeDraft(): string {
		const draft = this.ui.getEditorText();
		if (draft.length > 0) this.ui.setEditorText("");
		return draft;
	}
}
