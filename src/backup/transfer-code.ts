export const DEFAULT_INVALID_TRANSFER_MESSAGE =
  'This is not a valid transfer code.';

export interface TransferCodeOptions {
  readonly prefix: string;
  readonly invalidMessage?: string;
}

export interface TransferCode {
  encode(value: unknown): Promise<string>;
  decode(raw: string): Promise<unknown>;
}

export function createTransferCodec(
  options: TransferCodeOptions,
): TransferCode {
  const invalidMessage =
    options.invalidMessage ?? DEFAULT_INVALID_TRANSFER_MESSAGE;

  return {
    async encode(value) {
      const bytes = await compressText(JSON.stringify(value));
      return `${options.prefix}${bytesToBase64Url(bytes)}`;
    },

    async decode(raw) {
      const payload = raw.trim();
      if (!payload.startsWith(options.prefix)) {
        throw new Error(invalidMessage);
      }

      try {
        const json = await decompressText(
          base64UrlToBytes(payload.slice(options.prefix.length)),
        );
        return JSON.parse(json) as unknown;
      } catch {
        throw new Error(invalidMessage);
      }
    },
  };
}

async function compressText(text: string): Promise<Uint8Array> {
  try {
    const stream = new Blob([text])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return new TextEncoder().encode(text);
  }
}

async function decompressText(bytes: Uint8Array): Promise<string> {
  try {
    const stream = new Blob([bytes.buffer as ArrayBuffer])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + chunkSize),
    );
  }
  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
