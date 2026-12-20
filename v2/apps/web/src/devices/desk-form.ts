import { CreateDeskSchema, UpdateDeskSchema } from '@hms/contracts';
import { RequestFailure } from '../api';
export interface DeskDraft { name: string; active: boolean; buildingIds: string[]; staffIds: string[] }
export function prepareDesk(draft: DeskDraft, expectedVersion?: number) {
    const input = { name: draft.name, buildingIds: [...draft.buildingIds], staffIds: [...draft.staffIds] };
    const result = expectedVersion === undefined
        ? CreateDeskSchema.safeParse(input)
        : UpdateDeskSchema.safeParse({ ...input, active: draft.active, expectedVersion });
    if (!result.success) throw new RequestFailure('rejected', 'VALIDATION_ERROR', '请核对桌位名称、楼栋和员工；至少选择一栋楼，所选项目不能重复。尚未提交。');
    return result.data;
}
