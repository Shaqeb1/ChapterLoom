import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { corruptArchive, payloadTooLarge } from "./errors.ts";

export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

export interface ZipLimits {
  maxArchiveBytes?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxTotalUncompressedBytes?: number;
  allowDirectories?: boolean;
}

const DEFAULT_MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 64;
export const DEFAULT_MAX_ENTRY_BYTES = 128 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_EOCD = 0x06054b50;

export function assertSafeArchiveEntryName(rawName: string): string {
  if (typeof rawName !== "string" || rawName.length === 0) {
    throw corruptArchive("Archive entry name cannot be empty.");
  }
  if (rawName.includes("\0") || /[\u0000-\u001f\u007f]/.test(rawName)) {
    throw corruptArchive("Archive entry name contains control or NUL characters.", { name: rawName });
  }
  if (rawName.includes("\\") || rawName.startsWith("/") || /^[A-Za-z]:/.test(rawName)) {
    throw corruptArchive("Archive entry contains disallowed path separators or absolute path.", { name: rawName });
  }
  const segments = rawName.split("/");
  if (segments.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
    throw corruptArchive("Archive entry contains path traversal or empty segments.", { name: rawName });
  }
  if (rawName.length > 512) {
    throw corruptArchive("Archive entry path exceeds 512 characters.");
  }
  return rawName;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

export function createZipArchive(entries: readonly ZipEntryInput[], now = new Date()): Buffer {
  const seen = new Set<string>();
  const { dosTime, dosDate } = toDosDateTime(now);

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = assertSafeArchiveEntryName(entry.name);
    if (seen.has(safeName)) {
      throw corruptArchive(`Duplicate archive entry "${safeName}".`);
    }
    seen.add(safeName);

    const nameBytes = Buffer.from(safeName, "utf8");
    const uncompressed = entry.data;
    const compressed = deflateRawSync(uncompressed);
    const useDeflate = compressed.length < uncompressed.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : uncompressed;
    const checksum = crc32(uncompressed) >>> 0;

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len
    nameBytes.copy(localHeader, 30);

    // Central Directory Header (46 bytes + filename)
    const cdHeader = Buffer.alloc(46 + nameBytes.length);
    cdHeader.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0);
    cdHeader.writeUInt16LE(0x0314, 4); // version made by: Unix 2.0
    cdHeader.writeUInt16LE(20, 6); // version needed: 2.0
    cdHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt16LE(dosTime, 12);
    cdHeader.writeUInt16LE(dosDate, 14);
    cdHeader.writeUInt32LE(checksum, 16);
    cdHeader.writeUInt32LE(payload.length, 20);
    cdHeader.writeUInt32LE(uncompressed.length, 24);
    cdHeader.writeUInt16LE(nameBytes.length, 28);
    cdHeader.writeUInt16LE(0, 30); // extra len
    cdHeader.writeUInt16LE(0, 32); // comment len
    cdHeader.writeUInt16LE(0, 34); // disk number start
    cdHeader.writeUInt16LE(0, 36); // internal attrs
    cdHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file rw-r--r--
    cdHeader.writeUInt32LE(offset, 42);
    nameBytes.copy(cdHeader, 46);

    localParts.push(localHeader, payload);
    centralParts.push(cdHeader);
    offset += localHeader.length + payload.length;
  }

  const centralDirBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4); // disk no
  eocd.writeUInt16LE(0, 6); // cd disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuffer, eocd]);
}

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - (22 + 65535));
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        return i;
      }
    }
  }
  return -1;
}

export function extractZipArchive(buffer: Buffer, limits: ZipLimits = {}): Map<string, Buffer> {
  const maxArchiveBytes = limits.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  const maxEntries = limits.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalUncompressedBytes = limits.maxTotalUncompressedBytes ?? DEFAULT_MAX_TOTAL_UNCOMPRESSED_BYTES;

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw corruptArchive("Archive payload is empty.");
  }
  if (buffer.length > maxArchiveBytes) {
    throw payloadTooLarge(maxArchiveBytes);
  }
  if (buffer.length < 22) {
    throw corruptArchive("Archive is too small to be a valid ZIP container.");
  }

  const eocdOffset = findEocdOffset(buffer);
  if (eocdOffset < 0) {
    throw corruptArchive("Archive is missing a valid ZIP end-of-central-directory record.");
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntries !== totalEntries) {
    throw corruptArchive("Multi-disk ZIP archives are not supported.");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw corruptArchive("ZIP64 archives exceed supported single-archive bounds.");
  }
  if (totalEntries > maxEntries) {
    throw corruptArchive(`Archive contains ${totalEntries} entries, exceeding the ${maxEntries}-entry limit.`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw corruptArchive("Archive central directory extends past end of directory.");
  }

  const files = new Map<string, Buffer>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw corruptArchive("Truncated central directory entry in archive.");
    }
    const sig = buffer.readUInt32LE(cursor);
    if (sig !== SIG_CENTRAL_DIR_HEADER) {
      throw corruptArchive("Invalid central directory signature in archive.");
    }

    const versionMadeBy = buffer.readUInt16LE(cursor + 4);
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const externalAttrs = buffer.readUInt32LE(cursor + 38);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw corruptArchive("Truncated archive entry metadata.");
    }

    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor = recordEnd;

    // Reject encrypted entries
    if ((flags & 0x0001) !== 0) {
      throw corruptArchive(`Encrypted archive entry "${rawName}" is not supported.`);
    }

    // Reject symlinks stored via Unix external attributes
    const madeByHost = versionMadeBy >> 8;
    const unixMode = externalAttrs >>> 16;
    if ((madeByHost === 3 || unixMode !== 0) && (unixMode & 0o170000) === 0o120000) {
      throw corruptArchive(`Symbolic link entry "${rawName}" is rejected.`);
    }
    const isDirectoryEntry = rawName.endsWith("/") || (externalAttrs & 0x10) !== 0;
    if (isDirectoryEntry) {
      if (limits.allowDirectories === false || !rawName.endsWith("/") || rawName.length <= 1) {
        throw corruptArchive(`Directory entry "${rawName}" is not permitted in flat backup archives.`);
      }
      assertSafeArchiveEntryName(rawName.slice(0, -1));
      if (uncompressedSize !== 0) {
        throw corruptArchive(`Directory entry "${rawName}" must have zero uncompressed size.`);
      }
      if (localHeaderOffset + 30 > cdOffset) {
        throw corruptArchive(`Local file header for "${rawName}" is out of bounds.`);
      }
      if (buffer.readUInt32LE(localHeaderOffset) !== SIG_LOCAL_FILE_HEADER) {
        throw corruptArchive(`Invalid local file header for "${rawName}".`);
      }
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > cdOffset) {
        throw corruptArchive(`Payload for "${rawName}" is truncated or overlaps central directory.`);
      }
      const localName = buffer.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLen).toString("utf8");
      if (localName !== rawName) {
        throw corruptArchive("Archive entry header mismatch between central directory and local header.");
      }
      if (method === 0 && compressedSize !== 0) {
        throw corruptArchive(`Directory entry "${rawName}" cannot contain stored bytes.`);
      }
      if (method === 8) {
        const data = inflateRawSync(buffer.subarray(dataStart, dataEnd), { maxOutputLength: 0 });
        if (data.length !== 0) {
          throw corruptArchive(`Directory entry "${rawName}" cannot contain data.`);
        }
      } else if (method !== 0) {
        throw corruptArchive(`Unsupported ZIP compression method ${method} for "${rawName}".`);
      }
      continue;
    }

    const safeName = assertSafeArchiveEntryName(rawName);
    if (files.has(safeName)) {
      throw corruptArchive(`Duplicate archive entry "${safeName}" rejected.`);
    }

    if (uncompressedSize > maxEntryBytes) {
      throw payloadTooLarge(maxEntryBytes);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalUncompressedBytes) {
      throw payloadTooLarge(maxTotalUncompressedBytes);
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw corruptArchive(`Local file header for "${safeName}" is out of bounds.`);
    }
    if (buffer.readUInt32LE(localHeaderOffset) !== SIG_LOCAL_FILE_HEADER) {
      throw corruptArchive(`Invalid local file header for "${safeName}".`);
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw corruptArchive(`Compressed payload for "${safeName}" is truncated or overlaps central directory.`);
    }

    const localName = buffer.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + localNameLen).toString("utf8");
    if (localName !== rawName) {
      throw corruptArchive("Archive entry header mismatch between central directory and local header.");
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) {
        throw corruptArchive(`Stored entry "${safeName}" has mismatched compressed/uncompressed sizes.`);
      }
      data = Buffer.from(compressedSlice);
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressedSlice, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        const message = err instanceof Error ? err.message : "";
        if (message.includes("buffer length") || message.includes("Cannot create a Buffer larger") || (err as { code?: string })?.code === "ERR_BUFFER_TOO_LARGE") {
          throw payloadTooLarge(maxEntryBytes);
        }
        throw corruptArchive(`Failed to decompress archive entry "${safeName}".`);
      }
    } else {
      throw corruptArchive(`Unsupported ZIP compression method ${method} for "${safeName}".`);
    }

    if (data.length !== uncompressedSize) {
      throw corruptArchive(`Decompressed size mismatch for "${safeName}".`);
    }
    const actualCrc = crc32(data) >>> 0;
    if (actualCrc !== expectedCrc) {
      throw corruptArchive(`CRC-32 mismatch for archive entry "${safeName}".`);
    }

    files.set(safeName, data);
  }

  if (cursor !== cdOffset + cdSize) {
    throw corruptArchive("Central directory length mismatch in archive.");
  }

  return files;
}
