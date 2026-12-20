import ExcelJS from 'exceljs';
import type { InventoryImportRow } from '@hms/contracts';
import { INVENTORY_HEADERS } from '../../src/server/inventory-workbook.js';

export async function createSyntheticInventoryWorkbook(rows: readonly Omit<InventoryImportRow, 'rowNumber'>[]): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('房间');
  sheet.addRow([...INVENTORY_HEADERS]);
  for (const row of rows) sheet.addRow([
    row.buildingName, row.floorName, row.roomTypeName, row.number, row.kind === 'GUEST' ? '客房' : '辅助房', row.bedCount,
    row.genderPolicyOverride === 'MALE' ? '男众' : row.genderPolicyOverride === 'FEMALE' ? '女众' : row.genderPolicyOverride === 'ANY' ? '不限' : null,
    row.lockCode, row.tags.join(','), row.position?.x ?? null, row.position?.y ?? null, row.position?.width ?? null, row.position?.height ?? null,
  ]);
  return new Uint8Array(await book.xlsx.writeBuffer());
}
