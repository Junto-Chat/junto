/** Size limits shared by server and web (SPEC §9.5). Bytes are UTF-8 bytes. */
export const LIMITS = {
  /** Max size of a human chat message body. */
  messageBodyBytes: 32 * 1024,
  /** Max size of any stored message body (AI replies and activity logs are longer). */
  storedMessageBodyBytes: 128 * 1024,
  /** Files larger than this open as a placeholder in the editor (SPEC F5). */
  fileBytes: 1024 * 1024,
  /** Max size of a file written through the file API. */
  fileWriteBytes: 2 * 1024 * 1024,
  /** Max size of one streamed AI text chunk. */
  aiDeltaBytes: 16 * 1024,
  /** Max size of an AI activity output kept in a message (truncated beyond this). */
  aiActivityOutputBytes: 64 * 1024,
  /** Max number of paths in one fs.changed event. */
  fsChangedPaths: 500,
  /** Message history page size: default and maximum. */
  messagePageDefault: 50,
  messagePageMax: 100,
  /** Max size of one uploaded file (ADR 0031). */
  uploadBytes: 20 * 1024 * 1024,
  /** Max attachments on one message. */
  attachmentsPerMessage: 10,
} as const;

const encoder = new TextEncoder();

export function utf8Bytes(s: string): number {
  return encoder.encode(s).length;
}
