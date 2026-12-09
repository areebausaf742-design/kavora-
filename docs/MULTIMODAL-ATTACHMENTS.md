# Multimodal attachments

Kavora’s attachment foundation accepts up to 12 files per turn, with a 3,000,000-byte raw limit per file and combined. Base64 upload and attachment-bearing chat JSON bodies are capped at 4 MiB so they stay below Vercel’s 4.5 MB serverless request limit. Supported inputs include common photos, PDF, Word, Excel, PowerPoint, ZIP, text, structured data and source code.

## Architecture

- `src/features/attachments/contracts.ts` is the shared allowlist, raw-file boundary, 4 MiB request cap and metadata contract.
- `src/features/attachments/client.ts` reads files without recompressing images and removes binary data from public metadata.
- `AttachmentTray` provides multi-select, paste-image, drag/drop and accessible removal controls. It stays visually quiet until files are present.
- `POST /api/attachments` validates same-origin requests, rate-limits processing and returns normalized ephemeral results with SHA-256 integrity hashes.
- `src/server/attachments/process.ts` decodes and validates data only on the server. File contents must never be logged.

## Security and privacy

Attachment binaries are request-scoped and are not persisted by default. Validation checks extension, MIME, decoded length, per-file and combined limits. Filenames are stripped of paths and control characters. Text content is explicitly marked as untrusted before being supplied to an AI model. ZIP consumers must use `isSafeZipEntry` and enforce entry-count, expanded-byte and nesting limits before extraction.

## Visual accuracy contract

Visual answers must inspect the whole frame, separate visible evidence from inference, avoid invented unreadable details, and identify uncertainty. Original bytes are retained without lossy client recompression.

## Integration contract

A chat turn carries `attachments` separately from message text. Image data is converted to provider-native image parts by the server; extracted document text is wrapped in an untrusted attachment boundary with filename and page, slide or sheet provenance. Workspace persistence stores metadata only. Text-only chat remains unchanged when `attachments` is absent.

## Verification

Run `npm run check`. Tests cover the 3 MB raw-file and combined boundary, 4 MiB request-body rejection, pre-Base64 client validation, oversize feedback, accepted formats, spoofing, traversal-safe archive paths, malformed payloads, integrity hashes, provenance and the evidence-first visual policy.
