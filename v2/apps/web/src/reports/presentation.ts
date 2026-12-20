import type { DashboardReportResponse, ReportDashboardMetric, ReportDetail, ReportMetric, ReportValue } from '@hms/contracts';
export function metricText(value: ReportValue): string {
    return value.value === null ? '未登记' : String(value.value);
}
export function occupancyText(ratio: number | null): string {
    return ratio === null
        ? '不适用'
        : new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 }).format(ratio);
}
export function selectDetails(
    rows: readonly ReportDetail[],
    metric: ReportMetric,
    keys?: readonly string[],
): ReportDetail[] {
    const selected = keys === undefined ? null : new Set(keys);
    return rows.filter((row) => row.metric === metric && (!selected || selected.has(row.key)));
}
export function exportPath(value: { key: string; downloadUrl: string }): string {
    const expected = `/api/reports/exports/${value.key}/file`;
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.key) || value.downloadUrl !== expected)
        throw new Error('导出文件地址未通过核对');
    return expected;
}
export const reportMetricLabels: Record<ReportMetric, string> = {
    ROOMS_TOTAL: '客房总数',
    ROOMS_IN_HOUSE: '在住房间',
    ROOMS_AVAILABLE: '可用房间',
    ROOMS_HELD: '预留房间',
    ROOMS_NEEDS_CLEANING: '待清扫房间',
    ROOMS_CLOSED: '停用房间',
    ROOMS_MAINTENANCE: '维修房间',
    ROOMS_NEEDS_VERIFICATION: '待核对房间',
    BEDS_TOTAL: '床位总数',
    BEDS_AVAILABLE: '可用床位',
    BEDS_OCCUPIED: '实际占用床位',
    PEOPLE_CURRENT: '当前在住人数',
    PEOPLE_ARRIVING: '当日已到店人数',
    PEOPLE_PENDING_ARRIVAL: '待到人数',
    PEOPLE_DEPARTING: '当日已离店人数',
    PEOPLE_PENDING_DEPARTURE: '应离未离人数',
    PEOPLE_TONIGHT: '当晚计划住宿人数',
    PEOPLE_OVERDUE: '逾期人数',
    PEOPLE_FUTURE: '后七天计划住宿人数（去重）',
    PERSON_VISITS: '人次',
    PERSON_NIGHTS: '人晚',
    ROOM_NIGHTS: '房晚',
};
export const reportSourceLabels = { DINGTALK: '钉钉审批', FRONT_DESK: '前台预约', WALK_IN: '现场入住', TEAM: '团队' };
export const reportTemporalLabels = {
    ACTUAL_NOW: '当前实际状态',
    ACTUAL_DAY_END: '历史日终实际状态',
    PLANNED: '计划预测，尚非实际入住',
};
export function beijingToday(): string {
    return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
}
export function nextBusinessDate(date: string): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
}
export function reportTime(time: string): string {
    return new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        dateStyle: 'medium',
        timeStyle: 'medium',
        hour12: false,
    }).format(new Date(time));
}

export function reportQueryString(query: Readonly<Record<string, string | undefined>>): string {
    const values = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) values.set(key, value);
    return values.toString();
}

export function dashboardPeopleMetrics(basis: DashboardReportResponse['temporalBasis']): ReportDashboardMetric[] {
    return basis === 'ACTUAL_NOW'
        ? ['PEOPLE_CURRENT', 'PEOPLE_ARRIVING', 'PEOPLE_PENDING_ARRIVAL', 'PEOPLE_DEPARTING', 'PEOPLE_PENDING_DEPARTURE', 'PEOPLE_OVERDUE']
        : ['PEOPLE_CURRENT', 'PEOPLE_ARRIVING', 'PEOPLE_DEPARTING', 'PEOPLE_OVERDUE'];
}
