import { fromBufferPromise } from 'yauzl';
import { SaxesParser } from 'saxes';
import { crc32 } from 'node:zlib';
import type { ImportRowError } from '@hms/contracts';
export interface WorkbookSafetyLimits { compressedBytes:number;totalBytes:number;entryBytes:number;entries:number;rows:number;xmlNodes:number;headers:readonly string[]; mergedTitle?: boolean }
export class WorkbookError extends Error {
  constructor(readonly code: string, message: string, readonly rowNumber = 0, readonly column = '文件') { super(message); }
  detail(): ImportRowError { return { rowNumber: this.rowNumber, column: this.column, code: this.code, message: this.message }; }
}
function invalid(): never { throw new WorkbookError('WORKBOOK_INVALID', '文件不是可导入的有效 XLSX，请使用系统模板。'); }
function limit(): never { throw new WorkbookError('WORKBOOK_LIMIT', '文件超过安全解析上限，请使用系统模板并减少内容或拆分批次。'); }

/** Canonical base64 only. Validate length before Buffer allocates decoded content. */
export function decodeBoundedBase64Upload(value: string, maxBytes = 2 * 1024 * 1024): Uint8Array {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024
    || value.length === 0 || value.length > 4 * Math.ceil(maxBytes / 3)
    || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) invalid();
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== value) invalid();
  return bytes;
}

function checkCellReference(reference: string, limits: WorkbookSafetyLimits): void {
  const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(reference);
  if (!match) invalid();
  const letters = match[1] ?? '';
  let column = 0;
  for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
  if (column > limits.headers.length || Number(match[2]) > limits.rows + 1) limit();
}
/** Saxes has no entity resolver. DTDs are rejected explicitly; limits are checked before ExcelJS builds its object graph. */
function validateXml(bytes: Buffer, partName: string, limits: WorkbookSafetyLimits): void {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) invalid();
  const parser = new SaxesParser();
  let depth = 0; let nodes = 0; let cellReference = ''; let sharedStrings = 0;
  parser.on('doctype', () => invalid());
  parser.on('error', () => invalid());
  const boundedText = (value: string) => { if (value.length > 5000) limit(); };
  parser.on('text', boundedText); parser.on('cdata', boundedText);
  parser.on('opentag', (node) => {
    depth++; nodes++;
    if (depth > 64 || nodes > limits.xmlNodes) limit();
    const name = node.name.split(':').at(-1);
    if (name === 'si' && ++sharedStrings > (limits.rows + 1) * limits.headers.length) limit();
    if (name === 'Relationship') {
      if (node.attributes['TargetMode']?.toLowerCase() === 'external' || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(node.attributes['Target'] ?? '')) {
        throw new WorkbookError('EXTERNAL_LINK', '导入文件不能包含外部链接。');
      }
    }
    if (partName.startsWith('xl/worksheets/')) {
      if (name === 'row' && Number(node.attributes['r']) > limits.rows + 1) limit();
      if (['dataValidations', 'conditionalFormatting', 'tableParts', 'oleObjects', 'controls', 'extLst'].includes(name ?? '')) throw new WorkbookError('WORKBOOK_FEATURE_UNSUPPORTED', '导入表不接受数据验证、条件格式、表格、控件或扩展内容，请粘贴到系统模板。');
      if (name === 'col' && Number(node.attributes['max']) > limits.headers.length) limit();
      if (name === 'c') { cellReference = node.attributes['r'] ?? ''; checkCellReference(cellReference, limits); }
      if (name === 'dimension') for (const reference of (node.attributes['ref'] ?? '').split(':')) checkCellReference(reference, limits);
      if (name === 'f') {
        const rowNumber = Number(cellReference.replace(/^[A-Z]+/, '')) || 0;
        const letters = cellReference.replace(/[0-9]+$/, '');
        const columnNumber = [...letters].reduce((number, letter) => number * 26 + letter.charCodeAt(0) - 64, 0);
        const column = limits.headers[columnNumber - 1] ?? '文件';
        throw new WorkbookError('FORMULA_NOT_ALLOWED', '公式不能导入，请粘贴为纯文本或数字。', rowNumber, column || '文件');
      }
      if (name === 'hyperlink') throw new WorkbookError('EXTERNAL_LINK', '导入单元格不能包含链接。');
      if (name === 'mergeCell') {
        const ref = node.attributes['ref'] ?? '';
        if (!limits.mergedTitle || !/^[A-Z]+1:[A-Z]+1$/u.test(ref)) throw new WorkbookError('MERGED_CELL', '导入数据不能合并单元格。');
        for (const cell of ref.split(':')) checkCellReference(cell, limits);
      }
    }
    if (name === 'comment' && node.attributes['ref']) checkCellReference(node.attributes['ref'], limits);
    for (const value of Object.values(node.attributes)) if (value.length > 5000) limit();
  });
  parser.on('closetag', () => { depth--; });
  parser.write(text).close();
}

export async function validateWorkbookArchive(bytes: Uint8Array, limits: WorkbookSafetyLimits): Promise<void> {
  if (bytes.byteLength === 0 || bytes.byteLength > limits.compressedBytes) limit();
  const zip = await fromBufferPromise(Buffer.from(bytes), { validateEntrySizes: true, strictFileNames: true });
  let total = 0; const names = new Set<string>();
  try {
    if (zip.entryCount > limits.entries) limit();
    for await (const entry of zip.eachEntry()) {
      if (names.has(entry.fileName)) invalid();
      names.add(entry.fileName);
      const local = await zip.readLocalFileHeaderPromise(entry);
      if (!local.fileName.equals(entry.fileNameRaw) || local.fileName.toString('utf8') !== entry.fileName
        || local.compressionMethod !== entry.compressionMethod || local.generalPurposeBitFlag !== entry.generalPurposeBitFlag) invalid();
      if ((entry.generalPurposeBitFlag & 8) === 0 && (local.compressedSize !== entry.compressedSize
        || local.uncompressedSize !== entry.uncompressedSize || local.crc32 !== entry.crc32)) invalid();
      if (entry.isEncrypted() || ![0, 8].includes(entry.compressionMethod) || /(?:externalLinks|embeddings|activeX|vbaProject|media)\//i.test(entry.fileName)) invalid();
      if (entry.fileName.endsWith('/')) { if (entry.uncompressedSize !== 0) invalid(); continue; }
      if (!/\.(?:xml|rels|vml)$/.test(entry.fileName)) invalid();
      if (entry.uncompressedSize > limits.entryBytes || entry.uncompressedSize > Math.max(1024 * 1024, entry.compressedSize * 200)) limit();
      total += entry.uncompressedSize;
      if (total > limits.totalBytes) limit();
      const stream = await zip.openReadStreamPromise(entry); const chunks: Buffer[] = [];
      let actual = 0; let checksum = 0;
      for await (const chunk of stream as AsyncIterable<Uint8Array>) {
        actual += chunk.byteLength;
        if (actual > entry.uncompressedSize || actual > limits.entryBytes) { stream.destroy(); limit(); }
        const buffer = Buffer.from(chunk); checksum = crc32(buffer, checksum); chunks.push(buffer);
      }
      if (actual !== entry.uncompressedSize || checksum !== entry.crc32) invalid();
      validateXml(Buffer.concat(chunks, actual), entry.fileName, limits);
    }
    if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) invalid();
  } finally { zip.close(); }
}

