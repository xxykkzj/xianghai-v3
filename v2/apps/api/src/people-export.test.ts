import { expect,it } from 'vitest';
import ExcelJS from 'exceljs';
import { renderPersonalWorkbook } from './people-export.js';
it('PPL-04 IDC-02 personal XLSX renders frozen masked/full values as literal text and no formulas',async()=>{
 const buffer=await renderPersonalWorkbook({formatVersion:1,generatedAt:'2026-10-04T00:00:00Z',includeFullDocument:false,rows:[{id:'00000000-0000-4000-8000-000000000001',name:' =SUM(1,2)',gender:'MALE',phone:'+0000000000',documentType:'PASSPORT',documentNumber:'SYNTH1****0001',preferences:['@合成偏好'],remarks:'\t=HYPERLINK("https://invalid.example")',archived:false}]});
 const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);const sheet=workbook.getWorksheet('客档')!;expect(sheet.getCell('B2').value).toBe("' =SUM(1,2)");expect(sheet.getCell('D2').value).toBe("'+0000000000");expect(sheet.getCell('F2').value).toBe('SYNTH1****0001');expect(sheet.getCell('G2').value).toBe("'@合成偏好");expect(sheet.getCell('H2').value).toBe('\'\t=HYPERLINK("https://invalid.example")');for(const row of sheet.getRows(1,2)??[])row.eachCell(cell=>expect(cell.type).not.toBe(ExcelJS.ValueType.Formula));
});
