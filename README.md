# pi-inline-images

Paste clipboard images into Pi as colored, atomic `[Image #1]` blocks. The model receives the images with the prompt, not a request to read a temporary file.

## Install

```sh
pi install git:github.com/alexei-ciobanu/pi-inline-images
```

Run `/reload` in an existing session. To update later:

```sh
pi update --extension git:github.com/alexei-ciobanu/pi-inline-images
```

Tested with Pi 1.10.0. The editor integration uses internal segmentation and render state, so Pi upgrades or other editor replacements may affect it.

## Editing

Use Pi's clipboard paste shortcut (normally Ctrl+V). Arrow keys cross a block in one step. Backspace or Delete removes it and renumbers the remaining images. Spaces are never added. Typing a label or recalling one from submitted text history does not attach a file.

## Original files

With Codemode enabled, agents can look up original files for annotation or other local processing:

```js
return await tools.get_attachments({ messagesAgo: 1, image: 2 })
```

- `messagesAgo` defaults to 0 (latest user message). Count user messages only, including text-only messages, along the active branch.
- `image` is the one-based clipboard label. Omit it for all clipboard images in that message.
- Returns `{ attachments: [{ image, path, mimeType, size, width, height, exists }] }`. Size is in bytes; pixel dimensions are omitted if unknown. No image bytes are returned. No match returns an empty array.

Pi still writes clipboard images to the operating system's temporary directory. This extension neither copies nor deletes those files. The OS can remove them; check `exists` before using a path. The original may be larger than the image Pi sent to the model.

Submitted paths and metadata are saved as custom entries in the local Pi session, not added to prompt text. They can be present in shared session files. Lookup only covers clipboard images submitted with this version installed, not older messages or arbitrary file paths. Extensions rewriting prompts or dropping images before delivery can prevent a match.

## Development

Use Node.js 24+ and Bun. Run `bun install --frozen-lockfile`, `bun run check`, and `bun run test`. Tests use Pi's editor and session manager with synthetic clipboard files; no model credentials are required.
