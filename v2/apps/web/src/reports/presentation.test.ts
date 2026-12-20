import { expect, it } from 'vitest';
import { metricText, occupancyText, selectDetails, exportPath } from './presentation';
import type { ReportDetail } from '@hms/contracts';

it('RPT-02 INV-J 未登记保持未知，并保留可独立展示的已知小计；真实零显示0', () => {
    expect(
        metricText({ value: null, knownValue: 7, unknownCount: 2, unknownReasons: ['按房住宿未登记实际人数'] }),
    ).toBe('未登记');
    expect(metricText({ value: 0, knownValue: 0, unknownCount: 0, unknownReasons: [] })).toBe('0');
    expect(occupancyText(null)).toBe('不适用');
    expect(occupancyText(0)).toBe('0%');
    expect(occupancyText(0.375)).toBe('37.5%');
});

it('RPT-01 RPT-04 分组钻取只采用服务端给出的明细键，不混入另一类别或另一指标', () => {
    const row: ReportDetail = {
        key: 'same-person-night',
        metric: 'PERSON_NIGHTS',
        amount: 1,
        unknownReason: null,
        businessDate: '2026-09-01',
        personId: '00000000-0000-4000-8000-000000000001',
        reservationId: '00000000-0000-4000-8000-000000000002',
        reservationReference: '合成预订',
        roomId: '00000000-0000-4000-8000-000000000003',
        roomNumber: '合成101',
        stayIds: [],
        occupantIds: [],
        source: 'FRONT_DESK',
        teamCategoryId: null,
        teamCategoryNameSnapshot: null,
    };
    const rows = [row, { ...row, key: 'other-category' }, { ...row, metric: 'ROOM_NIGHTS' as const }];
    expect(selectDetails(rows, 'PERSON_NIGHTS', ['same-person-night'])).toEqual([row]);
    expect(selectDetails(rows, 'PERSON_NIGHTS', [])).toEqual([]);
    expect(rows).toHaveLength(3);
});

it('RPT-03 安全导出只接受该回执自己的相对文件路径，拒绝外部地址及另一快照', () => {
    const key = '00000000-0000-4000-8000-000000000001';
    expect(exportPath({ key, downloadUrl: `/api/reports/exports/${key}/file` })).toBe(
        `/api/reports/exports/${key}/file`,
    );
    expect(() => exportPath({ key, downloadUrl: 'https://outside.invalid/report.xlsx' })).toThrow();
    expect(() =>
        exportPath({ key, downloadUrl: '/api/reports/exports/00000000-0000-4000-8000-000000000002/file' }),
    ).toThrow();
});


it('RPT-01 current-day work includes separately clickable pending metrics while other dates retain their basis',async()=>{
    const { dashboardPeopleMetrics, reportMetricLabels }=await import('./presentation');
    expect(dashboardPeopleMetrics('ACTUAL_NOW')).toEqual(['PEOPLE_CURRENT','PEOPLE_ARRIVING','PEOPLE_PENDING_ARRIVAL','PEOPLE_DEPARTING','PEOPLE_PENDING_DEPARTURE','PEOPLE_OVERDUE']);
    expect(reportMetricLabels.PEOPLE_PENDING_ARRIVAL).toBe('待到人数');expect(reportMetricLabels.PEOPLE_PENDING_DEPARTURE).toBe('应离未离人数');
    for(const basis of ['ACTUAL_DAY_END','PLANNED'] as const)expect(dashboardPeopleMetrics(basis)).toEqual(['PEOPLE_CURRENT','PEOPLE_ARRIVING','PEOPLE_DEPARTING','PEOPLE_OVERDUE']);
});
