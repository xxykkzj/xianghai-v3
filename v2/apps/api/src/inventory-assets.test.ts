import { createHash } from 'node:crypto';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { decodeUpload, inspectPlanPng } from './inventory-assets.js';
function chunk(type: string, bytes: Buffer) {
  const payload = Buffer.concat([Buffer.from(type), bytes]); let checksum = 0xffffffff;
  for (const byte of payload) { checksum ^= byte; for (let i = 0; i < 8; i++) checksum = (checksum >>> 1) ^ ((checksum & 1) ? 0xedb88320 : 0); }
  const length = Buffer.alloc(4); length.writeUInt32BE(bytes.length); const crc = Buffer.alloc(4); crc.writeUInt32BE((checksum ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, payload, crc]);
}
function png(width = 1, height = 1, pixels = Buffer.from([0, 255, 255, 255])) {
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
it('INV-01: PNG upload requires valid bytes, checksums, bounded dimensions and decoded scanlines', () => {
  const valid = png(); expect(inspectPlanPng(decodeUpload(valid.toString('base64')))).toMatchObject({ width: 1, height: 1 });
  const corrupt = Buffer.from(valid); corrupt[40] = (corrupt[40] ?? 0) ^ 0xff;
  for (const bad of [Buffer.from('<svg onload="alert(1)"/>'), corrupt, valid.subarray(0, valid.length - 1), Buffer.concat([valid, Buffer.from('tail')]), png(8193), png(8192, 8192), png(1, 1, Buffer.alloc(10000)), png(1, 1, Buffer.from([5, 0, 0, 0]))]) expect(() => inspectPlanPng(bad)).toThrow('ASSET_INVALID');
});
it('INV-01: base64 decoding rejects malformed, empty and oversized uploads', () => {
  for (const value of ['', 'aGVs bG8=', 'not a file!', Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64')]) expect(() => decodeUpload(value)).toThrow('ASSET_INVALID');
});

it('INV-01: common palette and interlaced PNG floor plans are accepted with the same bounds', () => {
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 3;
  const palette = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('PLTE', Buffer.from([255, 0, 0])), chunk('IDAT', deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0))]);
  expect(inspectPlanPng(palette)).toMatchObject({ width: 1, height: 1 });
  header[9] = 2; header[12] = 1;
  const interlaced = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
  expect(inspectPlanPng(interlaced)).toMatchObject({ width: 1, height: 1 });
});

it('M1-R2: drops private ancillary payloads but retains exact image, alpha and colour bytes with a clean digest', () => {
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 3;
  const gamma = Buffer.alloc(4); gamma.writeUInt32BE(45455);
  const visual = [chunk('IHDR', header), chunk('gAMA', gamma), chunk('sRGB', Buffer.from([0])), chunk('PLTE', Buffer.from([100, 200, 250])), chunk('tRNS', Buffer.from([127])), chunk('IDAT', deflateSync(Buffer.from([0, 0])))];
  const signature = Buffer.from('89504e470d0a1a0a', 'hex'), end = chunk('IEND', Buffer.alloc(0));
  const clean = Buffer.concat([signature, ...visual, end]);
  const marker = Buffer.from('SYNTHETIC_PRIVATE_AUTHOR_LOCATION');
  const exif = Buffer.alloc(26 + marker.length + 1); exif.write('II'); exif.writeUInt16LE(42, 2); exif.writeUInt32LE(8, 4); exif.writeUInt16LE(1, 8);
  exif.writeUInt16LE(0x010e, 10); exif.writeUInt16LE(2, 12); exif.writeUInt32LE(marker.length + 1, 14); exif.writeUInt32LE(26, 18); marker.copy(exif, 26);
  const metadata = [chunk('tEXt', Buffer.concat([Buffer.from('Author\0'), marker])), chunk('iTXt', Buffer.concat([Buffer.from('Author\0\0\0\0\0'), marker])), chunk('zTXt', Buffer.concat([Buffer.from('Author\0\0'), deflateSync(marker)])), chunk('eXIf', exif), chunk('prIv', marker)];
  const uploaded = Buffer.concat([signature, visual[0]!, ...metadata, ...visual.slice(1), chunk('tIME', Buffer.from([7, 234, 10, 4, 0, 0, 0])), end]);
  expect(inspectPlanPng(uploaded)).toEqual({ width: 1, height: 1, data: clean, digest: createHash('sha256').update(clean).digest('hex') });
  expect(uploaded.includes(Buffer.from('SYNTHETIC_PRIVATE_AUTHOR_LOCATION'))).toBe(true);
});

it('M1-R2: a discarded chunk with corrupt CRC and an ancillary-split IDAT still reject before stripping', () => {
  const original = png(), metadata = chunk('tEXt', Buffer.from('Synthetic\0private')); metadata[metadata.length - 1] = metadata[metadata.length - 1]! ^ 1;
  expect(() => inspectPlanPng(Buffer.concat([original.subarray(0, 33), metadata, original.subarray(33)]))).toThrow('ASSET_INVALID');
  const compressed = deflateSync(Buffer.from([0, 1, 2, 3]));
  expect(() => inspectPlanPng(Buffer.concat([original.subarray(0, 33), chunk('IDAT', compressed.subarray(0, 2)), chunk('tEXt', Buffer.from('Synthetic\0private')), chunk('IDAT', compressed.subarray(2)), original.subarray(-12)]))).toThrow('ASSET_INVALID');
});

function chunks(data: Buffer) {
  const result: { type: string; bytes: Buffer }[] = [];
  for (let offset = 8; offset < data.length;) {
    const length = data.readUInt32BE(offset);
    expect(crc32(data.subarray(offset + 4, offset + 8 + length))).toBe(data.readUInt32BE(offset + 8 + length));
    result.push({ type: data.subarray(offset + 4, offset + 8).toString('ascii'), bytes: data.subarray(offset + 8, offset + 8 + length) }); offset += length + 12;
  }
  return result;
}
it('M1-R2: RGBA pixels, partial alpha, numeric colour interpretation and Adam7 bytes survive unchanged', () => {
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6; header[12] = 1;
  const gamma = Buffer.alloc(4); gamma.writeUInt32BE(45455);
  const chromaticity = Buffer.alloc(32); [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000].forEach((value, index) => chromaticity.writeUInt32BE(value, index * 4));
  const pixels = Buffer.from([0, 1, 2, 3, 127]);
  const data = Buffer.concat([png().subarray(0, 8), chunk('IHDR', header), chunk('cHRM', chromaticity), chunk('gAMA', gamma), chunk('sRGB', Buffer.from([0])), chunk('sBIT', Buffer.from([8, 8, 8, 8])), chunk('cICP', Buffer.from([1, 13, 0, 1])), chunk('mDCV', Buffer.alloc(24)), chunk('cLLI', Buffer.alloc(8)), chunk('tEXt', Buffer.from('Author\0synthetic')), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  const cleaned = inspectPlanPng(data), before = chunks(data), after = chunks(cleaned.data);
  expect(after).toEqual(before.filter(part => part.type !== 'tEXt'));
  expect(inflateSync(Buffer.concat(after.filter(part => part.type === 'IDAT').map(part => part.bytes)))).toEqual(pixels);
  expect(inspectPlanPng(cleaned.data)).toEqual(cleaned);
});
it('M1-R2: refuses unsupported ICC colour without silently removing the profile; corrupt originals stay invalid', () => {
  const source = png(), profile = chunk('iCCP', Buffer.concat([Buffer.from('Synthetic\0\0'), deflateSync(Buffer.from('SYNTHETIC_PROFILE'))]));
  const input = Buffer.concat([source.subarray(0, 33), profile, source.subarray(33)]);
  expect(() => inspectPlanPng(input)).toThrow('ASSET_COLOR_PROFILE_UNSUPPORTED');
  const corrupt = Buffer.from(input); corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
  expect(() => inspectPlanPng(corrupt)).toThrow('ASSET_INVALID');
});
it('M1-R2: retained colour metadata must have legal lengths, values, ordering and unique chunks', () => {
  const source = png(), prefix = source.subarray(0, 33), suffix = source.subarray(33), gamma = Buffer.alloc(4); gamma.writeUInt32BE(45455);
  for (const parts of [[chunk('gAMA', Buffer.alloc(0))], [chunk('gAMA', Buffer.alloc(4))], [chunk('sRGB', Buffer.from([4]))], [chunk('sBIT', Buffer.from([9, 8, 8]))], [chunk('cICP', Buffer.from([1, 13, 1, 1]))], [chunk('cHRM', Buffer.alloc(31))], [chunk('mDCV', Buffer.alloc(24))], [chunk('gAMA', gamma), chunk('gAMA', gamma)]]) expect(() => inspectPlanPng(Buffer.concat([prefix, ...parts, suffix]))).toThrow('ASSET_INVALID');
  expect(() => inspectPlanPng(Buffer.concat([source.subarray(0, -12), chunk('gAMA', gamma), source.subarray(-12)]))).toThrow('ASSET_INVALID');
  expect(() => inspectPlanPng(Buffer.concat([prefix, chunk('PLTE', Buffer.from([1, 2, 3])), chunk('sRGB', Buffer.from([0])), suffix]))).toThrow('ASSET_INVALID');
});
it('M1-R2: metadata stripping cannot bypass upload or inflated-pixel limits and APNG/unknown critical chunks remain refused', () => {
  const source = png();
  for (const type of ['acTL', 'fcTL', 'fdAT', 'ABCD']) expect(() => inspectPlanPng(Buffer.concat([source.subarray(0, 33), chunk(type, Buffer.alloc(4)), source.subarray(33)]))).toThrow('ASSET_INVALID');
  expect(() => inspectPlanPng(Buffer.concat([source.subarray(0, 33), chunk('tEXt', Buffer.alloc(2 * 1024 * 1024)), source.subarray(33)]))).toThrow('ASSET_INVALID');
  const header = Buffer.alloc(13); header.writeUInt32BE(4096, 0); header.writeUInt32BE(4096, 4); header[8] = 8; header[9] = 6;
  expect(() => inspectPlanPng(Buffer.concat([source.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(0))), source.subarray(-12)]))).toThrow('ASSET_INVALID');
});

it.each([[0, 1, 1], [0, 2, 1], [0, 4, 1], [0, 8, 1], [0, 16, 1], [2, 8, 3], [2, 16, 3], [3, 1, 1], [3, 2, 1], [3, 4, 1], [3, 8, 1], [4, 8, 2], [4, 16, 2], [6, 8, 4], [6, 16, 4]])('M1-R2: preserves legal colour %i depth %i with %i channels including transparency', (colour, depth, channels) => {
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = depth; header[9] = colour;
  const before = [png().subarray(0, 8), chunk('IHDR', header)];
  if (colour === 3) before.push(chunk('PLTE', Buffer.from([11, 22, 33])), chunk('tRNS', Buffer.from([127])));
  if (colour === 0 || colour === 2) before.push(chunk('tRNS', Buffer.alloc(colour === 0 ? 2 : 6)));
  const pixels = Buffer.alloc(1 + Math.ceil(channels * depth / 8));
  const after = [chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))];
  const clean = Buffer.concat([...before, ...after]), uploaded = Buffer.concat([...before, chunk('tEXt', Buffer.from('Synthetic\0author')), ...after]);
  const actual = inspectPlanPng(uploaded);
  expect(actual.data).toEqual(clean); expect(chunks(actual.data)).toEqual(chunks(clean));
  expect(inflateSync(chunks(actual.data).find(part => part.type === 'IDAT')!.bytes)).toEqual(pixels);
});
