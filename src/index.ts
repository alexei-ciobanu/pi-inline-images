import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import {
	CustomEditor,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

import { getImageDimensions } from "@earendil-works/pi-tui";
import { type Original, registerAttachments } from "./attachments.ts";

const mime = {
	png: "image/png",
	jpg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
};
// Ten cells match [Image #1]. Extra digits use render-only cells before the terminator.
const tokens = /\ue000[\ue100-\uefff]{8}\ue002*\ue001/g;
function token() {
	const bytes = randomBytes(16);
	let id = "\ue000";
	for (let i = 0; i < bytes.length; i += 2)
		id += String.fromCharCode(0xe100 + (bytes.readUInt16LE(i) % 0xf00));
	return `${id}\ue001`;
}
function draftLabels(text: string) {
	const names = new Map<string, string>();
	for (const id of new Set(text.match(tokens)))
		names.set(id, `[Image #${names.size + 1}]`);
	return names;
}
function labels(text: string) {
	const names = draftLabels(text);
	return text.replace(tokens, (id) => names.get(id) ?? id);
}

type Segment = {
	segment: string;
	index: number;
	input: string;
	isWordLike?: boolean;
};
type Segmenter = (text: string, mode: "word" | "grapheme") => Iterable<Segment>;

export default function inlineImages(pi: ExtensionAPI) {
	const track = registerAttachments(pi);
	const files = new Map<string, { path: string; mimeType: string }>();
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		const previous = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keys) => {
			const editor =
				previous?.(tui, theme, keys) ??
				new CustomEditor(tui, theme, keys, { embedWorkingStatus: true });
			// Pi 1.10 uses this internal hook for movement, wrapping, cursor painting,
			// Backspace and Delete. Leave Pi's own large-paste segments intact.
			const core = editor as unknown as {
				segment?: Segmenter;
				state: { lines: string[]; cursorLine: number; cursorCol: number };
			};
			const segment = core.segment?.bind(editor);
			const insert = editor.insertTextAtCursor?.bind(editor);
			if (!segment || !insert) return editor;
			core.segment = function* (text, mode) {
				let offset = 0;
				for (const match of text.matchAll(tokens)) {
					for (const s of segment(text.slice(offset, match.index), mode)) {
						yield { ...s, index: offset + s.index, input: text };
					}
					yield {
						segment: match[0],
						index: match.index,
						input: text,
						isWordLike: true,
					};
					offset = match.index + match[0].length;
				}
				if (!offset) return yield* segment(text, mode);
				for (const s of segment(text.slice(offset), mode)) {
					yield { ...s, index: offset + s.index, input: text };
				}
			};
			const render = editor.render.bind(editor);
			editor.render = (width) => {
				// Count the whole draft, including rows scrolled out of view.
				const names = draftLabels(editor.getText());
				const original = core.state;
				try {
					// Let Pi wrap and position the cursor using the actual label widths.
					// Never store these extra cells in the draft, undo stack or prompt.
					if (names.size >= 10) {
						const widen = (line: string) =>
							line.replace(
								tokens,
								(id) =>
									id
										.slice(0, -1)
										.padEnd((names.get(id) ?? id).length - 1, "\ue002") +
									"\ue001",
							);
						const before = original.lines[original.cursorLine].slice(
							0,
							original.cursorCol,
						);
						core.state = {
							...original,
							lines: original.lines.map(widen),
							cursorCol: widen(before).length,
						};
					}
					return render(width).map((line) =>
						line.replace(tokens, (raw) => {
							const id = raw.replaceAll("\ue002", "");
							const label = names.get(id) ?? "[Image]";
							return files.has(id) ? ctx.ui.theme.fg("accent", label) : label;
						}),
					);
				} finally {
					core.state = original;
				}
			};
			const history = editor.addToHistory?.bind(editor);
			if (history) editor.addToHistory = (value) => history(labels(value));

			// Pi writes the screenshot before calling insertTextAtCursor.
			editor.insertTextAtCursor = (path) => {
				const match = /^pi-clipboard-[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.exec(
					basename(path),
				);
				if (!match || dirname(path) !== tmpdir()) return insert(path);
				const id = token();
				files.set(id, { path, mimeType: mime[match[1] as keyof typeof mime] });
				insert(id);
			};
			return editor;
		});
	});

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive") return;
		const names = draftLabels(event.text);
		if (!names.size) return;
		const originals: Original[] = [];
		const images = [...(event.images ?? [])];
		for (const [id, name] of names) {
			const file = files.get(id);
			if (!file) {
				ctx.ui.notify(`Missing ${name}. Paste the image again.`, "error");
				ctx.ui.setEditorText(labels(event.text));
				return { action: "handled" };
			}
			try {
				const data = await readFile(file.path, "base64");
				const dimensions = getImageDimensions(data, file.mimeType);
				originals.push({
					...file,
					image: originals.length + 1,
					size: Buffer.byteLength(data, "base64"),
					...(dimensions && {
						width: dimensions.widthPx,
						height: dimensions.heightPx,
					}),
				});
				images.push({ type: "image", data, mimeType: file.mimeType });
			} catch {
				ctx.ui.notify(
					`Could not load ${name}. Paste the image again.`,
					"error",
				);
				ctx.ui.setEditorText(event.text);
				return { action: "handled" };
			}
		}
		for (const id of names.keys()) files.delete(id);
		const text = labels(event.text);
		track({ text, count: images.length, originals });
		return { action: "transform", text, images };
	});
}
