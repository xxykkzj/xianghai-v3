/** Columns describe returned business fields; actions and selection are separate slots. */
export interface DataTableColumn {
  key: string;
  label: string;
  width?: number | string;
  minWidth?: number | string;
  /** Mark the three business fields that remain visible on a phone. */
  mobile?: boolean;
}

export interface DataTableCell<Row extends object> {
  row: Row;
  column: DataTableColumn;
}

export type DataTableRowAttrs<Row extends object> = (row: Row) => Record<string, string>;

export function mobileColumns(columns: readonly DataTableColumn[]): DataTableColumn[] {
  return columns.filter(column => column.mobile === true);
}
