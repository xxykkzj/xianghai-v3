import { createHash, randomUUID } from 'node:crypto';
import { crc32, inflateSync } from 'node:zlib';
import type { Transaction } from 'kysely';
import type { Database } from '@hms/db';
import { ApiFailure } from './errors.js';
import { asJson, requireVersion, type InventoryChange } from './inventory-common.js';
import { floorDto } from './inventory-read.js';
export function decodeUpload(content: string) {
  if (content.length > 2796204 || content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(content)) throw new ApiFailure(400, 'ASSET_INVALID');
  const data = Buffer.from(content, 'base64'); if (data.length === 0 || data.length > 2 * 1024 * 1024 || data.toString('base64') !== content) throw new ApiFailure(400, 'ASSET_INVALID'); return data;
}
/** Validates all standard PNG colour/depth combinations and Adam7 passes with bounded decompression. */
export function inspectPlanPng(data: Buffer) {
  const fail = () => new ApiFailure(400, 'ASSET_INVALID');
  if (data.length > 2 * 1024 * 1024 || !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw fail();
  let offset = 8; let width = 0; let height = 0; let depth = 0; let colour = -1; let channels = 0; let interlaced = false;
  let ended = false; let paletteEntries = 0; let sawData = false; let dataEnded = false; let transparency = false;
  const compressed: Buffer[] = [];
  const retained: Buffer[] = [data.subarray(0, 8)];
  const colourChunks = new Set<string>(); let unsupportedProfile = false;
  const numericColourLengths: Readonly<Record<string, number>> = { gAMA: 4, cHRM: 32, sRGB: 1, cICP: 4, mDCV: 24, cLLI: 8 };
  while (offset < data.length) {
    if (offset + 12 > data.length || ended) throw fail();
    const length = data.readUInt32BE(offset); const end = offset + 12 + length; if (end > data.length) throw fail();
    const type = data.subarray(offset + 4, offset + 8).toString('ascii'); const bytes = data.subarray(offset + 8, offset + 8 + length);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/u.test(type) || !Buffer.from(type, 'ascii').equals(data.subarray(offset + 4, offset + 8)) || crc32(data.subarray(offset + 4, offset + 8 + length)) !== data.readUInt32BE(offset + 8 + length)) throw fail();
    if (offset === 8 && type !== 'IHDR') throw fail();
    if (sawData && type !== 'IDAT') dataEnded = true;
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw fail();
      width = bytes.readUInt32BE(0); height = bytes.readUInt32BE(4); depth = bytes[8] ?? 0; colour = bytes[9] ?? -1;
      const depths: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      const channelCounts: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }; channels = channelCounts[colour] ?? 0;
      if (!width || !height || width > 8192 || height > 8192 || width * height > 16_777_216 || !depths[colour]?.includes(depth) || bytes[10] !== 0 || bytes[11] !== 0 || ![0, 1].includes(bytes[12] ?? -1)) throw fail();
      interlaced = bytes[12] === 1;
    } else if (type === 'PLTE') {
      if (paletteEntries || transparency || sawData || colour === 0 || colour === 4 || length === 0 || length % 3 !== 0 || length > 768) throw fail();
      paletteEntries = length / 3;
      if (colour === 3 && paletteEntries > 2 ** depth) throw fail();
    } else if (type === 'tRNS') {
      if (transparency || sawData || ![0, 2, 3].includes(colour) || (colour === 0 && length !== 2) || (colour === 2 && length !== 6) || (colour === 3 && (!paletteEntries || length === 0 || length > paletteEntries))) throw fail();
      if (colour !== 3) for (let index = 0; index < length; index += 2) if (bytes.readUInt16BE(index) >= 2 ** depth) throw fail();
      transparency = true;
    } else if (Object.hasOwn(numericColourLengths, type) || type === 'sBIT') {
      if (colourChunks.has(type) || paletteEntries || sawData) throw fail();
      const required = type === 'sBIT' ? colour === 3 ? 3 : channels : numericColourLengths[type];
      if (length !== required) throw fail();
      if (type === 'gAMA' && bytes.readUInt32BE(0) === 0) throw fail();
      if (type === 'sRGB' && bytes[0]! > 3) throw fail();
      if (type === 'sBIT' && bytes.some(value => value === 0 || value > (colour === 3 ? 8 : depth))) throw fail();
      if (type === 'cICP' && (bytes[2] !== 0 || bytes[3]! > 1)) throw fail();
      if (type === 'cHRM') for (let index = 0; index < 32; index += 8) if (bytes.readUInt32BE(index) + bytes.readUInt32BE(index + 4) > 100000) throw fail();
      colourChunks.add(type);
    } else if (type === 'iCCP') {
      // A profile can carry private text and cannot be dropped without changing colour interpretation.
      // Complete the original file's integrity/resource validation before reporting unsupported colour.
      unsupportedProfile = true;
    } else if (type === 'IDAT') {
      if (dataEnded || (colour === 3 && !paletteEntries)) throw fail();
      sawData = true; compressed.push(bytes);
    } else if (type === 'IEND') { if (length !== 0 || !sawData) throw fail(); ended = true; }
    else if (['acTL', 'fcTL', 'fdAT'].includes(type) || type[0] === type[0]?.toUpperCase()) throw fail();
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type) || colourChunks.has(type)) retained.push(data.subarray(offset, end));
    offset = end;
  }
  if (!ended || !channels) throw fail();
  const passes = interlaced ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const : [[0, 0, 1, 1]] as const;
  const scanlines: { stride: number; rows: number }[] = [];
  for (const [x, y, dx, dy] of passes) {
    const columns = Math.max(0, Math.ceil((width - x) / dx)); const rows = Math.max(0, Math.ceil((height - y) / dy));
    if (columns && rows) scanlines.push({ stride: 1 + Math.ceil(columns * channels * depth / 8), rows });
  }
  const decodedBytes = scanlines.reduce((sum, pass) => sum + pass.stride * pass.rows, 0);
  if (decodedBytes <= 0 || decodedBytes > 64 * 1024 * 1024) throw fail();
  try {
    const pixels = inflateSync(Buffer.concat(compressed), { maxOutputLength: decodedBytes });
    if (pixels.length !== decodedBytes) throw fail();
    let rowOffset = 0;
    for (const pass of scanlines) for (let row = 0; row < pass.rows; row++) { if ((pixels[rowOffset] ?? 255) > 4) throw fail(); rowOffset += pass.stride; }
  } catch { throw fail(); }
  if (colourChunks.has('mDCV') && !colourChunks.has('cICP')) throw fail();
  if (unsupportedProfile) throw new ApiFailure(400, 'ASSET_COLOR_PROFILE_UNSUPPORTED');
  const sanitized = Buffer.concat(retained);
  return { width, height, data: sanitized, digest: createHash('sha256').update(sanitized).digest('hex') };
}
export async function saveFloorPlan(db: Transaction<Database>, id: string, input: { expectedVersion: number; filename: string; contentBase64: string }, actor: string): Promise<InventoryChange> {
  if (!/\.png$/iu.test(input.filename)) throw new ApiFailure(400, 'ASSET_INVALID');
  const { data, ...metadata } = inspectPlanPng(decodeUpload(input.contentBase64));
  const before = await db.selectFrom('floor').selectAll().where('id', '=', id).where('archived_at', 'is', null).forUpdate().executeTakeFirst();
  if (!before) throw new ApiFailure(404, 'NOT_FOUND'); requireVersion(before.version, input.expectedVersion);
  const assetId = randomUUID(); await db.insertInto('plan_asset').values({ id: assetId, data, ...metadata, content_type: 'image/png', created_by: actor }).execute();
  const row = await db.updateTable('floor').set({ plan_asset_id: assetId, version: before.version + 1, updated_at: new Date() }).where('id', '=', id).returningAll().executeTakeFirstOrThrow();
  const after = await floorDto(db, row);
  return { status: 200, body: asJson({ floor: after }), entityType: 'floor', entityId: id, beforeAfter: asJson({ before: { planAssetId: before.plan_asset_id }, after: { planAssetId: assetId, ...metadata } }) };
}
