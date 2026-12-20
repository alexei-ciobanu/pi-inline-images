import { stat } from "node:fs/promises";
import type {
	ExtensionAPI,
	SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

const kind = "pi-inline-images:attachments:v1";
const original = Type.Object({
	image: Type.Integer(),
	path: Type.String(),
	mimeType: Type.String(),
	size: Type.Integer(),
	width: Type.Optional(Type.Integer()),
	height: Type.Optional(Type.Integer()),
});
export type Original = Static<typeof original>;
type RecordData = { timestamp: number; originals: Original[] };
type Submission = { text: string; count: number; originals: Original[] };

// Pi emits message_end immediately before persisting the user message. The
// metadata is an ancestor of that entry, including after a fork at the message.
function lookup(branch: SessionEntry[], ago: number): Original[] {
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (entry.type !== "message" || entry.message.role !== "user") continue;
		if (ago-- > 0) continue;
		for (let j = i - 1; j >= 0; j--) {
			const parent = branch[j];
			if (parent.type === "message") break;
			if (parent.type !== "custom" || parent.customType !== kind) continue;
			const record = parent.data as RecordData;
			if (record.timestamp === entry.message.timestamp) return record.originals;
		}
		break;
	}
	return [];
}

export function registerAttachments(pi: ExtensionAPI) {
	// Queued inputs can be delivered later or cancelled. Don't persist paths
	// until Pi actually delivers a user message with the expected images.
	const pending: Submission[] = [];
	pi.on("message_end", ({ message }) => {
		if (
			!pending.length ||
			message.role !== "user" ||
			typeof message.content === "string"
		)
			return;
		const count = message.content.filter(
			(part) => part.type === "image",
		).length;
		const text =
			message.content.find((part) => part.type === "text")?.text ?? "";
		const index = pending.findIndex(
			(item) =>
				item.count === count &&
				(item.text === text || text.startsWith(`${item.text}\n\n`)),
		);
		if (index < 0) return;
		const [item] = pending.splice(index, 1);
		pi.appendEntry<RecordData>(kind, {
			timestamp: message.timestamp,
			originals: item.originals,
		});
	});
	pi.on("agent_end", () => {
		pending.length = 0;
	});
	pi.registerTool({
		name: "get_attachments",
		label: "Clipboard attachments",
		exposure: "codemode",
		description:
			"Get original local clipboard image paths and metadata for a user message on the active branch. No image bytes. Empty if not recorded.",
		annotations: { readOnlyHint: true },
		parameters: Type.Object({
			image: Type.Optional(
				Type.Integer({
					minimum: 1,
					description: "One-based [Image #N] label. Omit for all.",
				}),
			),
			messagesAgo: Type.Optional(
				Type.Integer({
					minimum: 0,
					description:
						"0 (default) = latest user message. Count only user messages, including those without images.",
				}),
			),
		}),
		outputSchema: Type.Object({
			attachments: Type.Array(
				Type.Object({ ...original.properties, exists: Type.Boolean() }),
			),
		}),
		async execute(_id, { image, messagesAgo = 0 }, _signal, _update, ctx) {
			const selected = lookup(
				ctx.sessionManager.getBranch(),
				messagesAgo,
			).filter((item) => image === undefined || item.image === image);
			const attachments = await Promise.all(
				selected.map(async (item) => ({
					...item,
					exists: await stat(item.path).then(
						(s) => s.isFile(),
						() => false,
					),
				})),
			);
			const result = { attachments };
			return {
				content: [{ type: "text", text: JSON.stringify(result) }],
				details: result,
				structuredContent: result,
			};
		},
	});
	return (item: Submission) => {
		pending.push(item);
	};
}
