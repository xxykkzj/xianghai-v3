import { expectSignedIn } from './session.js';
import { expect, type Page } from '@playwright/test';
import { expectTableHeaderContrast } from './contrast.js';
import {
    BuildingResponseSchema,
    FloorResponseSchema,
    RoomTypeResponseSchema,
    RoomResponseSchema,
    TeamCategoryResponseSchema,
    DraftResponseSchema,
    ReservationResponseSchema,
    StayOperationResponseSchema,
    SessionResponseSchema,
} from '@hms/contracts';
export async function reportLogin(page: Page, name = '合成管理员') {
    await page.goto('/login');
    await page.getByLabel('合成身份').selectOption({ label: name });
    await page.getByRole('button', { name: '使用合成身份进入', exact: true }).click();
    await expectSignedIn(page);
}
export async function reportWrite(page: Page, path: string, data: object, method: 'POST' | 'PUT' = 'POST') {
    const session = SessionResponseSchema.parse(await (await page.request.get('/api/session')).json());
    const response = await page.request.fetch(`/api${path}`, {
        method,
        data,
        headers: {
            origin: 'http://127.0.0.1:5173',
            'x-csrf-token': session.csrfToken,
            'idempotency-key': crypto.randomUUID(),
        },
    });
    const body: unknown = await response.json();
    const error = body && typeof body === 'object' && 'code' in body ? String(body.code) : '';
    expect(response.ok(), `${path}: ${response.status()} ${error}`).toBe(true);
    return body;
}
export async function reportScenario(page: Page) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const building = BuildingResponseSchema.parse(
        await reportWrite(page, '/buildings', { name: `合成统计楼${suffix}`, keyMode: 'NONE' }),
    ).building;
    const emptyBuilding = BuildingResponseSchema.parse(
        await reportWrite(page, '/buildings', { name: `合成零客房楼${suffix}`, keyMode: 'NONE' }),
    ).building;
    const floor = FloorResponseSchema.parse(
        await reportWrite(page, '/floors', { buildingId: building.id, name: '合成统计层', sortOrder: 1 }),
    ).floor;
    const type = RoomTypeResponseSchema.parse(
        await reportWrite(page, '/room-types', {
            name: `合成统计型${suffix}`,
            defaultBedCount: 1,
            genderPolicy: 'ANY',
            referencePriceCents: null,
        }),
    ).roomType;
    const category = TeamCategoryResponseSchema.parse(
        await reportWrite(page, '/team-categories', { name: `合成统计类别${suffix}` }),
    ).category;
    const rooms: ReturnType<typeof RoomResponseSchema.parse>['room'][] = [];
    for (const [index, bedCount] of [3, 4, 2, 1, 1, 2, 2, 0].entries()) {
        rooms.push(
            RoomResponseSchema.parse(
                await reportWrite(page, '/rooms', {
                    buildingId: building.id,
                    floorId: floor.id,
                    roomTypeId: bedCount ? type.id : null,
                    kind: bedCount ? 'GUEST' : 'UTILITY',
                    number: index === 0 ? '=SUM(1,2)' : `统计${index + 1}`,
                    ...(bedCount ? { bedCount } : {}),
                    genderPolicyOverride: null,
                    lockCode: null,
                    tags: [],
                    position: null,
                }),
            ).room,
        );
    }
    const pairBuilding = BuildingResponseSchema.parse(
        await reportWrite(page, '/buildings', { name: `合成同房两人楼${suffix}`, keyMode: 'NONE' }),
    ).building;
    const pairFloor = FloorResponseSchema.parse(
        await reportWrite(page, '/floors', { buildingId: pairBuilding.id, name: '合成两人层', sortOrder: 1 }),
    ).floor;
    rooms.push(
        RoomResponseSchema.parse(
            await reportWrite(page, '/rooms', {
                buildingId: pairBuilding.id,
                floorId: pairFloor.id,
                roomTypeId: type.id,
                kind: 'GUEST',
                number: '合成两人一房',
                bedCount: 2,
                genderPolicyOverride: null,
                lockCode: null,
                tags: [],
                position: null,
            }),
        ).room,
    );
    const during = { from: '2025-01-02', to: '2025-01-05' };
    async function order(
        index: number,
        count: number,
        mode: 'PERSON' | 'ROOM_BLOCK',
        source: 'FRONT_DESK' | 'TEAM' = 'FRONT_DESK',
        period = during,
    ) {
        const draftId = crypto.randomUUID();
        const draft = DraftResponseSchema.parse(
            await reportWrite(
                page,
                `/reservation-drafts/${draftId}`,
                {
                    expectedVersion: 0,
                    payload: {
                        source,
                        mode,
                        during: period,
                        contact: null,
                        referrer: null,
                        remarks: '',
                        ...(source === 'TEAM' ? { team: { name: '合成统计团队', categoryId: category.id } } : {}),
                        members: Array.from({ length: count }, () => ({
                            id: crypto.randomUUID(),
                            personId: null,
                            name: '合成同名统计客',
                            gender: 'MALE',
                            phone: null,
                            document: { action: 'CLEAR' },
                        })),
                    },
                },
                'PUT',
            ),
        ).draft;
        const reservation = ReservationResponseSchema.parse(
            await reportWrite(page, '/reservations', { draftId, draftVersion: draft.version }),
        ).reservation;
        const room = rooms[index]!;
        return ReservationResponseSchema.parse(
            await reportWrite(page, `/reservations/${reservation.id}/allocation/commit`, {
                expectedVersion: reservation.version,
                placements: [
                    {
                        clientId: crypto.randomUUID(),
                        mode,
                        roomId: room.id,
                        roomVersion: room.version,
                        during: period,
                        allocationMode: mode === 'ROOM_BLOCK' ? 'EXCLUSIVE' : 'SHARED',
                        ...(mode === 'ROOM_BLOCK'
                            ? { gender: 'MALE' }
                            : { memberIds: reservation.members.map((member) => member.id) }),
                    },
                ],
            }),
        ).reservation;
    }
    async function action(
        reservation: ReturnType<typeof ReservationResponseSchema.parse>['reservation'],
        name: 'check-in' | 'check-out',
        occurredAt: string,
    ) {
        const stay = reservation.stays[0]!;
        return StayOperationResponseSchema.parse(
            await reportWrite(page, `/reservations/${reservation.id}/stays/${name}`, {
                expectedVersion: reservation.version,
                selections: [
                    {
                        scope: 'ROOM',
                        stayId: stay.id,
                        expectedStayVersion: stay.version,
                        ...(name === 'check-out' ? { returnCardIds: [], capacityDisposition: 'RELEASE' } : {}),
                    },
                ],
                occurrence: { kind: 'BACKFILL', occurredAt, reason: '合成统计历史核验' },
            }),
        ).reservation;
    }
    const known = await action(await order(0, 2, 'PERSON'), 'check-in', '2025-01-02T02:00:00Z');
    const unknown = await action(await order(1, 24, 'ROOM_BLOCK', 'TEAM'), 'check-in', '2025-01-02T03:00:00Z');
    await order(2, 1, 'PERSON', 'FRONT_DESK', { from: '2025-01-04', to: '2025-01-06' });
    const unused = await action(
        await action(await order(3, 1, 'PERSON'), 'check-in', '2025-01-02T02:00:00Z'),
        'check-out',
        '2025-01-03T02:00:00Z',
    );
    await reportWrite(page, `/reservations/${unused.id}/stays/${unused.stays[0]!.id}/unused`, {
        expectedVersion: unused.version,
        expectedStayVersion: unused.stays[0]!.version,
        reason: '合成未实际使用更正',
        occurrence: { kind: 'BACKFILL', occurredAt: '2025-01-03T03:00:00Z', reason: '合成统计历史核验' },
    });
    const zero = await action(
        await action(await order(4, 1, 'PERSON'), 'check-in', '2025-01-03T01:00:00Z'),
        'check-out',
        '2025-01-03T02:00:00Z',
    );
    await reportWrite(page, `/rooms/${rooms[5]!.id}/closures`, {
        expectedVersion: rooms[5]!.version,
        during: { from: '2025-01-01', to: '2025-01-06' },
        type: 'MAINTENANCE',
        reason: '合成历史维修停用',
    });
    const pair = await action(await order(8, 2, 'PERSON'), 'check-in', '2025-01-02T02:00:00Z');
    return { building, pairBuilding, pair, emptyBuilding, category, rooms, known, unknown, unused, zero };
}
export async function dashboard(page: Page, buildingId: string, date = '2025-01-03') {
    await page.goto('/reports');
    await expect(page.getByRole('tab', { name: '当日概况', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.getByLabel('统计日期', { exact: true }).fill(date);
    await page.getByLabel('统计楼栋', { exact: true }).selectOption(buildingId);
    await page.getByRole('button', { name: '查询工作台统计', exact: true }).click();
    await expect(page.getByTestId('report-basis')).toContainText(date);
    await expect(page.getByTestId('report-basis')).toContainText('选定楼栋');
    await expectDashboardDetailsFit(page);
}
export async function usage(page: Page, buildingId: string, groupBy = 'NONE') {
    await page.goto('/reports');
    await page.getByRole('tab', { name: '区间统计', exact: true }).click();
    await page.getByLabel('统计开始日期', { exact: true }).fill('2025-01-01');
    await page.getByLabel('统计结束日期（不含）', { exact: true }).fill('2025-01-04');
    await page.getByLabel('统计楼栋', { exact: true }).selectOption(buildingId);
    await page.getByLabel('分组方式', { exact: true }).selectOption(groupBy);
    await page.getByRole('button', { name: '查询区间统计', exact: true }).click();
    await expect(page.getByTestId('usage-basis')).toContainText('2025-01-01 至 2025-01-04');
}
export function dashboardMetric(page: Page, key: string) {
    return page.getByTestId(`metric-${key}`).locator('xpath=ancestor::tr');
}
export async function expectDashboardDetailsFit(page: Page) {
    const buttons = page.getByTestId('dashboard-report').locator('button[data-testid^="metric-"]');
    await expect(buttons.first()).toBeVisible();
    await expect.poll(() => buttons.evaluateAll(elements => elements.flatMap(button => {
        const cell = button.closest('.cell');
        if (!cell) return [{ metric: button.getAttribute('data-testid'), reason: 'Missing table cell' }];
        const buttonBox = button.getBoundingClientRect(), cellBox = cell.getBoundingClientRect();
        return buttonBox.width <= 0 || buttonBox.left < cellBox.left - 0.5 || buttonBox.right > cellBox.right + 0.5
            ? [{ metric: button.getAttribute('data-testid'), reason: 'Detail button extends beyond its cell' }] : [];
    }))).toEqual([]);
    const tables = page.getByTestId('dashboard-report').locator('.el-table');
    for (let index = 0; index < await tables.count(); index++)
        await expectTableHeaderContrast(tables.nth(index));
}
export async function openReportHelp(page: Page, title: string) {
    const trigger = page.getByRole('button', { name: title, exact: true });
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
}
export async function closeReportHelp(page: Page, title: string) {
    const trigger = page.getByRole('button', { name: title, exact: true });
    await trigger.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}
