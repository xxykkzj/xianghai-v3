import { crc32, deflateSync } from 'node:zlib';

/** Independent valid 1x1 indexed-color PNG, 8-bit palette index, one white palette entry (82 bytes). */
export function indexedPngFixture(): Buffer {
  const chunk = (name: string, data: Buffer): Buffer => {
    const payload = Buffer.concat([Buffer.from(name), data]);
    const length = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, checksum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('PLTE', Buffer.from([255, 255, 255])),
    chunk('IDAT', deflateSync(Buffer.from([0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
