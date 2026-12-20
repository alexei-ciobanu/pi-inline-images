import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import extension from "../src/index.ts";

const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
	"base64",
);
function setup(t, sessionManager = SessionManager.inMemory()) {
	const handlers = {};
	let editor, tool, submitted;
	extension({
		on(name, fn) {
			handlers[name] = fn;
		},
		registerTool(def) {
			tool = def;
		},
		appendEntry: (kind, data) => sessionManager.appendCustomEntry(kind, data),
	});
	const ctx = {
		sessionManager,
		hasUI: true,
		ui: {
			theme: { fg: (_, s) => `\x1b[36m${s}\x1b[39m` },
			getEditorComponent: () => undefined,
			setEditorComponent(factory) {
				editor = factory(
					{ terminal: { rows: 30 }, requestRender() {} },
					{ borderColor: (s) => s },
					{ matches: () => false },
				);
			},
		},
	};
	handlers.session_start({}, ctx);
	editor.onSubmit = (text) => {
		submitted = handlers.input({ source: "interactive", text }, ctx);
	};
	const key = (k) => editor.handleInput(k);
	const paste = () => {
		const path = join(tmpdir(), `pi-clipboard-${crypto.randomUUID()}.png`);
		writeFileSync(path, png);
		t.after(() => rmSync(path, { force: true }));
		editor.insertTextAtCursor(path);
		return path;
	};
	const submit = async () => {
		const text = editor.getText();
		key("\r");
		const result = await submitted;
		const message = {
			role: "user",
			content: result
				? [{ type: "text", text: result.text }, ...result.images]
				: text,
			timestamp: Date.now(),
		};
		handlers.message_end({ message }, ctx);
		sessionManager.appendMessage(message);
		return result;
	};
	assert.equal(tool.exposure, "codemode");
	const get = async (args = {}) =>
		(await tool.execute("id", args, null, null, ctx)).structuredContent
			.attachments;
	return { editor, paste, key, submit, get, sessionManager };
}

test("atomic deletion and literal labels do not attach files", async (t) => {
	const { editor, paste, key, submit, get } = setup(t);
	paste();
	assert(editor.render(40).join("").includes("\x1b[36m[Image #1]"));
	key("\x7f");
	assert.equal(editor.getText(), "");
	editor.insertTextAtCursor("[Image 1] [Image #1]");
	assert.equal(await submit(), undefined);
	assert.deepEqual(await get(), []);
});
test("cursor movement, renumbering, exact whitespace and file order", async (t) => {
	const { editor, paste, key, submit, get } = setup(t);
	const first = paste();
	paste();
	const last = paste();
	key("\x1b[D");
	key("\x7f");
	assert.equal(editor.getCursor().col, 10);
	key("\x1b[C");
	editor.insertTextAtCursor("there ");
	paste();
	editor.insertTextAtCursor(" see");
	const expected = "[Image #1][Image #2]there [Image #3] see";
	assert(
		editor
			.render(100)
			.join("")
			.replaceAll("\x1b[36m", "")
			.replaceAll("\x1b[39m", "")
			.includes(expected),
	);
	assert.equal((await submit()).text, expected);
	const files = await get();
	assert.equal(files.length, 3);
	assert.deepEqual(files[0], {
		path: first,
		image: 1,
		mimeType: "image/png",
		exists: true,
		size: png.length,
		width: 1,
		height: 1,
	});
	assert.equal(files[1].path, last);
});
test("metadata survives reload, counts user messages only and respects branches and missing files", async (t) => {
	const { editor, submit, paste, sessionManager } = setup(t);
	editor.insertTextAtCursor("root");
	await submit();
	const root = sessionManager.getLeafId();
	paste();
	const path = paste();
	await submit();
	sessionManager.appendCustomEntry("other", {});
	editor.insertTextAtCursor("follow-up");
	await submit();
	const { get } = setup(t, sessionManager);
	assert.deepEqual(await get(), []);
	rmSync(path);
	const previous = await get({ messagesAgo: 1, image: 2 });
	assert.equal(previous.length, 1);
	assert.equal(previous[0].path, path);
	assert.equal(previous[0].exists, false);
	sessionManager.branch(root);
	assert.deepEqual(await get(), []);
	assert.deepEqual(await get({ messagesAgo: 1 }), []);
});
test("double digit labels wrap without changing draft or attachment count", async (t) => {
	const { editor, paste, key, submit } = setup(t);
	for (let i = 0; i < 10; i++) paste();
	const draft = editor.getText();
	assert(editor.render(40).join("").includes("[Image #10]"));
	assert.equal(editor.getText(), draft);
	key("\x1b[D");
	key("\x1b[3~");
	assert.equal((await submit()).images.length, 9);
});
