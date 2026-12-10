// Spec 415 — Harness Web composer attachments (images + files).
// Pure/browser-only helpers: magic-byte image sniffing, size/count caps,
// File → base64 staging, and `lane.send` wire serialization. No Tauri imports.

export const MAX_WEB_IMAGES = 4;
export const MAX_WEB_FILES = 4;
export const MAX_WEB_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_WEB_TOTAL_BYTES = 24 * 1024 * 1024;

export type WebImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export type WebStagedAttachment =
  | {
      readonly id: string;
      readonly kind: 'image';
      readonly name: string;
      readonly mimeType: WebImageMime;
      readonly bytes: number;
      readonly data: string;
      readonly previewUrl: string;
    }
  | {
      readonly id: string;
      readonly kind: 'file';
      readonly name: string;
      readonly mimeType: string;
      readonly bytes: number;
      readonly data: string;
    };

/** Magic-byte sniff matching Rust `sniff_image_magic` and desktop `sniffImageMime`.
 *  PNG/JPEG/GIF/WebP only — SVG and spoofed extensions stay non-image files. */
export function sniffImageBytes(head: Uint8Array): WebImageMime | null {
  if (head.length >= 4 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    return 'image/png';
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return 'image/jpeg';
  }
  if (head.length >= 4 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) {
    return 'image/gif';
  }
  if (
    head.length >= 12
    && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
    && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Short upper-case badge for a non-image file tile (`LOG`, `PDF`, `TS`, `FILE`). */
export function fileBadgeText(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
    if (ext) return ext;
  }
  return 'FILE';
}

function defaultImageName(mime: WebImageMime): string {
  const ext = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length);
  return `pasted.${ext}`;
}

let fallbackIdSeq = 0;
function nextAttachmentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackIdSeq += 1;
  return `att-${fallbackIdSeq}`;
}

async function readFileBytes(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      if (reader.result instanceof ArrayBuffer) resolve(new Uint8Array(reader.result));
      else reject(new Error('failed to read file'));
    };
    reader.onerror = (): void => reject(reader.error ?? new Error('failed to read file'));
    reader.readAsArrayBuffer(file);
  });
}

export interface StageFilesResult {
  readonly next: readonly WebStagedAttachment[];
  readonly warnings: readonly string[];
}

/** Validate and read browser `File` objects onto an existing lane staging list. */
export async function stageBrowserFiles(
  existing: readonly WebStagedAttachment[],
  incoming: readonly File[],
): Promise<StageFilesResult> {
  const next = existing.slice();
  const warnings: string[] = [];
  let imageCount = next.filter((item) => item.kind === 'image').length;
  let fileCount = next.filter((item) => item.kind === 'file').length;
  let totalBytes = next.reduce((sum, item) => sum + item.bytes, 0);

  for (const file of incoming) {
    const rawName = file.name?.trim() || '';
    if (file.size > MAX_WEB_ATTACHMENT_BYTES) {
      warnings.push(`${rawName || 'Attachment'} is too large (max 5 MB)`);
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readFileBytes(file);
    } catch {
      warnings.push(`Could not read ${rawName || 'dropped item'} (folders are not supported)`);
      continue;
    }
    if (bytes.length > MAX_WEB_ATTACHMENT_BYTES) {
      warnings.push(`${rawName || 'Attachment'} is too large (max 5 MB)`);
      continue;
    }
    if (totalBytes + bytes.length > MAX_WEB_TOTAL_BYTES) {
      warnings.push('Total attachments exceed 24 MB');
      continue;
    }
    const imageMime = sniffImageBytes(bytes);
    if (imageMime !== null) {
      if (imageCount >= MAX_WEB_IMAGES) {
        warnings.push(`Max ${MAX_WEB_IMAGES} images per message`);
        continue;
      }
      const data = bytesToBase64(bytes);
      next.push({
        id: nextAttachmentId(),
        kind: 'image',
        name: rawName || defaultImageName(imageMime),
        mimeType: imageMime,
        bytes: bytes.length,
        data,
        previewUrl: `data:${imageMime};base64,${data}`,
      });
      imageCount += 1;
      totalBytes += bytes.length;
    } else {
      if (fileCount >= MAX_WEB_FILES) {
        warnings.push(`Max ${MAX_WEB_FILES} files per message`);
        continue;
      }
      const data = bytesToBase64(bytes);
      next.push({
        id: nextAttachmentId(),
        kind: 'file',
        name: rawName || 'attachment.bin',
        mimeType: file.type || 'application/octet-stream',
        bytes: bytes.length,
        data,
      });
      fileCount += 1;
      totalBytes += bytes.length;
    }
  }
  return { next, warnings };
}

/** Extract files from a clipboard paste event without consuming plain-text pastes. */
export function clipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const out: File[] = [];
  if (data.items && data.items.length > 0) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) out.push(file);
      }
    }
  }
  if (out.length === 0 && data.files && data.files.length > 0) {
    out.push(...Array.from(data.files));
  }
  return out;
}

/** Serialize staged attachments into `lane.send` params (`images` / `files`). */
export function attachmentsToSendParams(
  list: readonly WebStagedAttachment[],
): {
  images?: { data: string; mimeType: WebImageMime; name: string }[];
  files?: { data: string; mimeType: string; name: string }[];
} {
  const images = list
    .filter((item): item is Extract<WebStagedAttachment, { kind: 'image' }> => item.kind === 'image')
    .map((item) => ({ data: item.data, mimeType: item.mimeType, name: item.name }));
  const files = list
    .filter((item): item is Extract<WebStagedAttachment, { kind: 'file' }> => item.kind === 'file')
    .map((item) => ({ data: item.data, mimeType: item.mimeType, name: item.name }));
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}
