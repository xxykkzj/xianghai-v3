import ExcelJS from 'exceljs';
export async function createSyntheticTeamRosterWorkbook(rows:readonly (readonly unknown[])[]):Promise<Uint8Array>{
 const book=new ExcelJS.Workbook();const sheet=book.addWorksheet('名单');sheet.addRow(['姓名','性别','身份证号','联系电话']);
 for(const row of rows)sheet.addRow([...row]);
 return new Uint8Array(await book.xlsx.writeBuffer());
}
