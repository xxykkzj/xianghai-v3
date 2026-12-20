import { expect, it } from 'vitest';
import { prepareDesk, type DeskDraft } from './desk-form';
const building = '00000000-0000-4000-8000-000000000001';
const staff = '00000000-0000-4000-8000-000000000002';
const draft: DeskDraft = { name: '合成前台桌位', active: true, buildingIds: [building], staffIds: [staff] };
it('DEV-02 DEV-05 创建桌位不发送版本或启停字段；编辑沿用读取版本并复制所选范围', () => {
    expect(prepareDesk(draft)).toEqual({ name: draft.name, buildingIds: [building], staffIds: [staff] });
    const changed = prepareDesk({ ...draft, active: false }, 7);
    expect(changed).toEqual({ ...draft, expectedVersion: 7, active: false });
    expect(changed.buildingIds).not.toBe(draft.buildingIds);
});
it('DEV-05 桌位必须指定楼栋且不能重复，员工可以暂不分配；无效表单给出中文拒绝', () => {
    expect(prepareDesk({ ...draft, staffIds: [] }).staffIds).toEqual([]);
    for (const value of [{ ...draft, buildingIds: [] }, { ...draft, buildingIds: [building, building] }, { ...draft, name: '' }])
        expect(() => prepareDesk(value)).toThrow(/桌位名称、楼栋和员工/);
});
