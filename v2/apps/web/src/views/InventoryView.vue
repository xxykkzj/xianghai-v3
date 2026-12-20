<script setup lang="ts">
import PageHeader from '../components/ui/PageHeader.vue';
import { ElDialog } from 'element-plus';
import 'element-plus/theme-chalk/el-dialog.css';
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import {
  BuildingsResponseSchema, BuildingResponseSchema, FloorsResponseSchema, FloorResponseSchema, RoomTypesResponseSchema, RoomTypeResponseSchema,
  FloorRoomsResponseSchema, RoomResponseSchema, CreateBuildingSchema, UpdateBuildingSchema, CreateFloorSchema, UpdateFloorSchema,
  CreateRoomTypeSchema, UpdateRoomTypeSchema, CreateRoomSchema, UpdateRoomSchema, UpdateBedsSchema, UploadPlanSchema,
  type Building, type Floor, type RoomType, type RoomSummary, type RoomDetail, type GenderPolicy, type RoomKind,
} from '@hms/contracts';
import { request, RequestFailure, toFailure } from '../api';
import { useSession } from '../stores/session';
import { readMissingLockCodes, readOnlineDesk } from '../inventory/device-mode';
import { useMutation, uploadBody } from '../inventory/mutation';
import { todayInShanghai } from '../inventory/presentation';
import MutationNotice from '../components/MutationNotice.vue';
import OutcomeNotice from '../components/OutcomeNotice.vue';

const route = useRoute(); const session = useSession();
const buildings = ref<Building[]>([]); const floors = ref<Floor[]>([]); const types = ref<RoomType[]>([]); const rooms = ref<RoomSummary[]>([]);
const buildingId = ref(''); const floorId = ref(''); const typeId = ref(''); const roomId = ref('');
const roomDetail = shallowRef<RoomDetail | null>(null); const readFailure = shallowRef<RequestFailure | null>(null);
const loading = ref(false); const newBuilding = ref(''); const newFloor = ref(''); const newFloorOrder = ref(0);
const keyModeLabels: Record<Building['keyMode'], string> = { NONE: '无需房卡', MANUAL: '人工登记', DEVICE: '设备制卡（试点）' };
const newBuildingKeyMode = ref<Building['keyMode']>('MANUAL');
const buildingForm = reactive<{ name: string; keyMode: Building['keyMode'] }>({ name: '', keyMode: 'MANUAL' });
const floorForm = reactive({ name: '', sortOrder: 0 });
const typeForm = reactive({ name: '', defaultBedCount: 2, genderPolicy: 'ANY' as GenderPolicy, price: '' });
const roomForm = reactive({ number: '', roomTypeId: '', kind: 'GUEST' as RoomKind, tags: '', lockCode: '', genderPolicyOverride: '', hasPosition: false, x: 0, y: 0, width: 12, height: 18, bedCount: '' });
const beds = ref<{ id?: string; label: string }[]>([]);
const planFile = shallowRef<File | null>(null);
const archiveTarget = shallowRef<{ kind: 'building' | 'floor' | 'roomType' | 'room'; id: string; version: number; name: string } | null>(null);
const selectedBuilding = computed(() => buildings.value.find((item) => item.id === buildingId.value));
const selectedFloor = computed(() => floors.value.find((item) => item.id === floorId.value));
const selectedType = computed(() => types.value.find((item) => item.id === typeId.value));
const roomCheck = shallowRef<string[] | 'loading' | 'unavailable'>('loading');
const deskCheck = ref<boolean | 'loading' | 'unavailable'>('loading');
const checkRevision = ref(0);
const confirmModeChange = ref(false);
const deviceModeBlocked = computed(() => buildingForm.keyMode === 'DEVICE' &&
  (typeof roomCheck.value === 'string' || roomCheck.value.length > 0));
let catalogSequence = 0; let floorSequence = 0; let roomSequence = 0;
let detailController: AbortController | null = null; let floorController: AbortController | null = null;
const mutation = useMutation('catalog', {
  building: { schema: BuildingResponseSchema, path: /^\/api\/buildings(?:\/[a-f\d-]+(?:\/archive)?)?$/ },
  floor: { schema: FloorResponseSchema, path: /^\/api\/floors(?:\/[a-f\d-]+(?:\/(?:archive|plan))?)?$/ },
  roomType: { schema: RoomTypeResponseSchema, path: /^\/api\/room-types(?:\/[a-f\d-]+(?:\/archive)?)?$/ },
  room: { schema: RoomResponseSchema, path: /^\/api\/rooms(?:\/[a-f\d-]+(?:\/(?:archive|beds))?)?$/ },
}, async (operation, value) => {
  archiveTarget.value = null;
  if (operation === 'building') {
    const saved = BuildingResponseSchema.parse(value).building;
    await loadCatalog(); if (!saved.archived) buildingId.value = saved.id;
    newBuilding.value = ''; newBuildingKeyMode.value = 'MANUAL';
  } else if (operation === 'floor') {
    const saved = FloorResponseSchema.parse(value).floor;
    checkRevision.value++;
    await loadFloors(); if (!saved.archived) floorId.value = saved.id;
    newFloor.value = ''; planFile.value = null;
  } else if (operation === 'roomType') {
    const saved = RoomTypeResponseSchema.parse(value).roomType;
    types.value = (await request('/api/room-types', RoomTypesResponseSchema)).roomTypes.filter((item) => !item.archived);
    typeId.value = saved.archived ? '' : saved.id;
    fillType();
  } else {
    const saved = RoomResponseSchema.parse(value).room;
    checkRevision.value++;
    await loadRooms(); roomId.value = saved.archived ? '' : saved.id;
    if (!saved.archived) { roomDetail.value = saved; fillRoom(saved); }
  }
});

function invalid(message: string) { mutation.success.value = ''; mutation.failure.value = new RequestFailure('rejected', 'VALIDATION_ERROR', message); }
function validated<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } } }, value: unknown): T | null {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  invalid('请核对必填字段、编号和数值范围。' + result.error.issues.filter((issue) => /[\u3400-\u9fff]/.test(issue.message)).map((issue) => issue.message).join('；'));
  return null;
}
async function failRead(error: unknown) {
  readFailure.value = toFailure(error);
  if (readFailure.value.httpStatus === 401 || readFailure.value.httpStatus === 403) {
    buildings.value = []; floors.value = []; types.value = []; rooms.value = []; roomDetail.value = null; resetRoom();
    await session.refresh();
  }
}
async function loadCatalog() {
  readFailure.value = null;
  try {
    const [buildingData, typeData] = await Promise.all([request('/api/buildings', BuildingsResponseSchema), request('/api/room-types', RoomTypesResponseSchema)]);
    buildings.value = buildingData.buildings.filter((item) => !item.archived); types.value = typeData.roomTypes.filter((item) => !item.archived);
    if (!buildings.value.some((item) => item.id === buildingId.value)) buildingId.value = buildings.value.find((item) => item.id === route.query.building)?.id ?? buildings.value[0]?.id ?? '';
    fillBuilding();
  } catch (error: unknown) { await failRead(error); }
}
async function loadFloors() {
  const sequence = ++catalogSequence; ++floorSequence; floorController?.abort();
  floors.value = []; rooms.value = []; roomDetail.value = null; floorId.value = ''; roomId.value = '';
  if (!buildingId.value) return;
  try {
    const value = await request(`/api/buildings/${buildingId.value}/floors`, FloorsResponseSchema);
    if (sequence !== catalogSequence) return;
    floors.value = value.floors.filter((item) => !item.archived);
    floorId.value = floors.value.find((item) => item.id === route.query.floor)?.id ?? floors.value[0]?.id ?? '';
  } catch (error: unknown) { if (sequence === catalogSequence) await failRead(error); }
}
async function loadRooms() {
  const sequence = ++floorSequence; floorController?.abort(); floorController = new AbortController();
  ++roomSequence; detailController?.abort(); rooms.value = []; roomDetail.value = null;
  if (!floorId.value) { roomId.value = ''; return; }
  loading.value = true;
  try {
    const value = await request(`/api/floors/${floorId.value}/rooms?date=${todayInShanghai()}`, FloorRoomsResponseSchema, { signal: floorController.signal });
    if (sequence !== floorSequence) return;
    rooms.value = value.rooms.filter((item) => !item.archived);
    const nextId = rooms.value.find((item) => item.id === roomId.value)?.id ?? rooms.value.find((item) => item.id === route.query.room)?.id ?? '';
    roomId.value = nextId;
    await loadDetail();
  } catch (error: unknown) { if (sequence === floorSequence) await failRead(error); }
  finally { if (sequence === floorSequence) loading.value = false; }
}
async function loadDetail() {
  const sequence = ++roomSequence; detailController?.abort(); detailController = new AbortController(); roomDetail.value = null;
  if (!roomId.value) { resetRoom(); return; }
  try {
    const value = await request(`/api/rooms/${roomId.value}`, RoomResponseSchema, { signal: detailController.signal });
    if (sequence !== roomSequence) return;
    roomDetail.value = value.room; fillRoom(value.room);
  } catch (error: unknown) { if (sequence === roomSequence) await failRead(error); }
}
function fillBuilding() { const item = selectedBuilding.value; buildingForm.name = item?.name ?? ''; buildingForm.keyMode = item?.keyMode ?? 'MANUAL'; }
function fillFloor() { floorForm.name = selectedFloor.value?.name ?? ''; floorForm.sortOrder = selectedFloor.value?.sortOrder ?? 0; }
function fillType() { const item = selectedType.value; Object.assign(typeForm, { name: item?.name ?? '', defaultBedCount: item?.defaultBedCount ?? 2, genderPolicy: item?.genderPolicy ?? 'ANY', price: item?.referencePriceCents === null || item?.referencePriceCents === undefined ? '' : String(item.referencePriceCents / 100) }); }
function resetRoom() { Object.assign(roomForm, { number: '', roomTypeId: types.value[0]?.id ?? '', kind: 'GUEST', tags: '', lockCode: '', genderPolicyOverride: '', hasPosition: false, x: 0, y: 0, width: 12, height: 18, bedCount: '' }); beds.value = []; }
function fillRoom(room: RoomDetail) {
  Object.assign(roomForm, { number: room.number, roomTypeId: room.roomTypeId ?? '', kind: room.kind, tags: room.tags.join('、'), lockCode: room.lockCode ?? '', genderPolicyOverride: room.genderPolicyOverride ?? '', hasPosition: room.position !== null, x: (room.position?.x ?? 0) * 100, y: (room.position?.y ?? 0) * 100, width: (room.position?.width ?? 0.12) * 100, height: (room.position?.height ?? 0.18) * 100, bedCount: '' });
  beds.value = room.beds.map((bed) => ({ ...bed }));
}
async function createBuilding() {
  if (newBuildingKeyMode.value === 'DEVICE') return;
  const body = validated(CreateBuildingSchema, { name: newBuilding.value, keyMode: newBuildingKeyMode.value });
  if (body) await mutation.submit('building', '/api/buildings', body);
}
async function saveBuilding(confirmed = false) {
  const building = selectedBuilding.value;
  if (!building || deviceModeBlocked.value || mutation.blocked.value) return;
  const body = validated(UpdateBuildingSchema, { ...buildingForm, expectedVersion: building.version });
  if (!body) return;
  if (!confirmed && body.keyMode !== building.keyMode && (body.keyMode === 'DEVICE' || building.keyMode === 'DEVICE')) {
    confirmModeChange.value = true;
    return;
  }
  confirmModeChange.value = false;
  await mutation.submit('building', `/api/buildings/${building.id}`, body, 'PUT');
}
async function createFloor() { const body = validated(CreateFloorSchema, { buildingId: buildingId.value, name: newFloor.value, sortOrder: newFloorOrder.value }); if (body) await mutation.submit('floor', '/api/floors', body); }
async function saveFloor() { if (!selectedFloor.value) return; const body = validated(UpdateFloorSchema, { ...floorForm, buildingId: buildingId.value, expectedVersion: selectedFloor.value.version }); if (body) await mutation.submit('floor', `/api/floors/${floorId.value}`, body, 'PUT'); }
async function saveType() {
  const raw = { name: typeForm.name, defaultBedCount: typeForm.defaultBedCount, genderPolicy: typeForm.genderPolicy, referencePriceCents: typeForm.price.trim() === '' ? null : Math.round(Number(typeForm.price) * 100) };
  const body = selectedType.value ? validated(UpdateRoomTypeSchema, { ...raw, expectedVersion: selectedType.value.version }) : validated(CreateRoomTypeSchema, raw);
  if (body) await mutation.submit('roomType', selectedType.value ? `/api/room-types/${typeId.value}` : '/api/room-types', body, selectedType.value ? 'PUT' : 'POST');
}
async function saveRoom() {
  const raw = { buildingId: buildingId.value, floorId: floorId.value, number: roomForm.number, roomTypeId: roomForm.roomTypeId || null, kind: roomForm.kind, tags: roomForm.tags.split(/[、,，]/).map((tag) => tag.trim()).filter(Boolean), lockCode: roomForm.lockCode.trim() || null, genderPolicyOverride: roomForm.genderPolicyOverride || null, position: roomForm.hasPosition ? { x: roomForm.x / 100, y: roomForm.y / 100, width: roomForm.width / 100, height: roomForm.height / 100 } : null };
  const body = roomDetail.value ? validated(UpdateRoomSchema, { ...raw, expectedVersion: roomDetail.value.version }) : validated(CreateRoomSchema, { ...raw, ...(roomForm.kind === 'GUEST' && roomForm.bedCount !== '' ? { bedCount: Number(roomForm.bedCount) } : {}) });
  if (body) await mutation.submit('room', roomDetail.value ? `/api/rooms/${roomId.value}` : '/api/rooms', body, roomDetail.value ? 'PUT' : 'POST');
}
async function saveBeds() { if (!roomDetail.value) return; const body = validated(UpdateBedsSchema, { expectedVersion: roomDetail.value.version, beds: beds.value }); if (body) await mutation.submit('room', `/api/rooms/${roomId.value}/beds`, body, 'PUT'); }
async function savePlan() {
  if (!planFile.value || !selectedFloor.value) return;
  try {
    const body = validated(UploadPlanSchema, { ...await uploadBody(planFile.value, 2 * 1024 * 1024), expectedVersion: selectedFloor.value.version });
    if (body) await mutation.submit('floor', `/api/floors/${floorId.value}/plan`, body, 'PUT');
  } catch (error: unknown) { mutation.failure.value = toFailure(error); }
}
function choosePlan(event: Event) { const input = event.target; if (input instanceof HTMLInputElement) planFile.value = input.files?.[0] ?? null; }
async function archive() { const target = archiveTarget.value; if (!target) return; const resource = { building: 'buildings', floor: 'floors', roomType: 'room-types', room: 'rooms' }[target.kind]; await mutation.submit(target.kind, `/api/${resource}/${target.id}/archive`, { expectedVersion: target.version }); }
watch(buildingId, () => { fillBuilding(); void loadFloors(); });
watch([() => selectedBuilding.value?.id, () => buildingForm.keyMode, checkRevision], ([id, mode], _, onCleanup) => {
  confirmModeChange.value = false;
  roomCheck.value = 'loading';
  deskCheck.value = 'loading';
  if (!id || mode !== 'DEVICE') return;
  const controller = new AbortController();
  const { signal } = controller;
  onCleanup(() => controller.abort());
  void readMissingLockCodes(id, signal).then(
    missing => { if (!signal.aborted) roomCheck.value = missing; },
    () => { if (!signal.aborted) roomCheck.value = 'unavailable'; },
  );
  void readOnlineDesk(id, signal).then(
    online => { if (!signal.aborted) deskCheck.value = online; },
    () => { if (!signal.aborted) deskCheck.value = 'unavailable'; },
  );
}, { immediate: true });
watch(floorId, () => { fillFloor(); void loadRooms(); });
watch(typeId, fillType); watch(roomId, loadDetail);
onMounted(loadCatalog);
onBeforeUnmount(() => { ++catalogSequence; ++floorSequence; ++roomSequence; floorController?.abort(); detailController?.abort(); });
</script>
<template>
  <section>
    <PageHeader title="房源维护" description="按楼栋维护楼层、房型与逐床编号，归档保留历史。" help="按楼栋维护楼层、房型与逐床编号。归档保留历史；存在有效关联时会说明原因并拒绝。归档后的名称或房号可用于新建，新建对象有独立编号，不继承旧床位与历史。"><template #actions><RouterLink to="/inventory/import" class="text-link">Excel 批量导入</RouterLink></template></PageHeader>

    <MutationNotice :mutation="mutation" /><OutcomeNotice v-if="readFailure" :failure="readFailure" />
    <p v-if="loading" class="muted" role="status">正在读取房源…</p>
    <div v-if="archiveTarget" class="confirm-panel"><p>确认归档「{{ archiveTarget.name }}」？归档后不再用于新安排，历史保留。同名或同号新建会生成新的对象编号，不继承旧床位与历史。</p><el-button :disabled="mutation.blocked.value" type="primary" @click="archive">确认归档</el-button><el-button @click="archiveTarget = null">暂不归档</el-button></div>
    <div v-if="session.has('inventory.manage')" class="inventory-panels">
      <section class="inventory-panel"><h2>楼栋与楼层</h2>
        <form class="inventory-form inline-form" @submit.prevent="createBuilding">
          <fieldset :disabled="mutation.blocked.value">
            <label>新楼栋名称<input v-model="newBuilding" required maxlength="100" aria-label="新楼栋名称" /></label>
            <label>新楼栋房卡模式
              <select v-model="newBuildingKeyMode" aria-label="新楼栋房卡模式" aria-describedby="new-building-device-hint">
                <option value="NONE">{{ keyModeLabels.NONE }}</option>
                <option value="MANUAL">{{ keyModeLabels.MANUAL }}</option>
                <option value="DEVICE" disabled>{{ keyModeLabels.DEVICE }}</option>
              </select>
            </label>
            <small id="new-building-device-hint">先建楼栋、填门锁代号，再切换</small>
            <el-button native-type="submit">新增楼栋</el-button>
          </fieldset>
        </form>
        <label>管理楼栋<select v-model="buildingId" aria-label="管理楼栋"><option v-if="!buildings.length" value="">暂无楼栋</option><option v-for="building in buildings" :key="building.id" :value="building.id">{{ building.name }}</option></select></label>
        <form v-if="selectedBuilding" class="inventory-form" @submit.prevent="saveBuilding()">
          <fieldset :disabled="mutation.blocked.value">
            <label>楼栋名称<input v-model="buildingForm.name" required maxlength="100" /></label>
            <label>房卡模式
              <select v-model="buildingForm.keyMode" aria-label="房卡模式">
                <option v-for="(label, mode) in keyModeLabels" :key="mode" :value="mode">{{ label }}</option>
              </select>
            </label>
            <div v-if="buildingForm.keyMode === 'DEVICE'">
              <div role="status">
                <p v-if="roomCheck === 'loading'">正在核对本楼栋的客房门锁代号…</p>
                <p v-else-if="roomCheck === 'unavailable'">无法核对客房门锁代号，请重新核对后保存。</p>
                <p v-else>未填门锁代号的客房 {{ roomCheck.length }} 间<span v-if="roomCheck.length">（{{ roomCheck.slice(0, 5).join('、') }}{{ roomCheck.length > 5 ? '等' : '' }}），请补齐后保存。</span></p>
                <p v-if="deskCheck === 'loading'" class="muted">正在核对桌位在线状态…</p>
                <p v-else-if="deskCheck === 'unavailable'" class="muted">暂时无法核对桌位在线状态。</p>
                <p v-else-if="deskCheck" class="muted">已有启用且在线的桌位覆盖本楼栋。</p>
                <p v-else class="muted">暂无启用且在线的桌位覆盖本楼栋。</p>
              </div>
              <el-button v-if="roomCheck === 'unavailable' || deskCheck === 'unavailable' || deskCheck === false" @click="checkRevision++">重新核对</el-button>
            </div>
            <div class="form-actions"><el-button native-type="submit" :disabled="deviceModeBlocked">保存楼栋</el-button><el-button @click="archiveTarget = { kind: 'building', ...selectedBuilding }">归档楼栋</el-button></div>
          </fieldset>
        </form>
        <template v-if="selectedBuilding"><hr /><form class="inventory-form" @submit.prevent="createFloor"><fieldset :disabled="mutation.blocked.value"><label>新楼层名称<input v-model="newFloor" required maxlength="100" /></label><label>新楼层顺序<input v-model.number="newFloorOrder" type="number" min="-1000" max="1000" /></label><el-button native-type="submit">新增楼层</el-button></fieldset></form>
          <label>管理楼层<select v-model="floorId" aria-label="管理楼层"><option v-if="!floors.length" value="">暂无楼层</option><option v-for="floor in floors" :key="floor.id" :value="floor.id">{{ floor.name }}</option></select></label>
          <form v-if="selectedFloor" class="inventory-form" @submit.prevent="saveFloor"><fieldset :disabled="mutation.blocked.value"><label>楼层名称<input v-model="floorForm.name" required maxlength="100" /></label><label>楼层顺序<input v-model.number="floorForm.sortOrder" type="number" min="-1000" max="1000" /></label><div class="form-actions"><el-button native-type="submit">保存楼层</el-button><el-button @click="archiveTarget = { kind: 'floor', ...selectedFloor }">归档楼层</el-button></div></fieldset></form>
          <form v-if="selectedFloor" class="inventory-form" @submit.prevent="savePlan"><fieldset :disabled="mutation.blocked.value"><label>楼层平面图<input type="file" accept="image/png,.png" aria-label="楼层平面图" @change="choosePlan" /><small>PNG，最大 2 MB；在房间资料中维护图上位置。</small></label><img v-if="selectedFloor.planAsset" class="plan-thumbnail" :src="`/api/plan-assets/${selectedFloor.planAsset.id}`" :alt="`${selectedFloor.name}当前平面图`" /><el-button native-type="submit" :disabled="!planFile">上传平面图</el-button></fieldset></form>
        </template>
      </section>
      <section class="inventory-panel"><h2>房型</h2><label>管理房型<select v-model="typeId" aria-label="管理房型"><option value="">新增房型</option><option v-for="item in types" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <form class="inventory-form" @submit.prevent="saveType"><fieldset :disabled="mutation.blocked.value"><label>房型名称<input v-model="typeForm.name" required maxlength="100" /></label><label>默认床数<input v-model.number="typeForm.defaultBedCount" type="number" min="1" max="100" required /></label><label>房型住宿性别<select v-model="typeForm.genderPolicy"><option value="MALE">男众</option><option value="FEMALE">女众</option><option value="ANY">不限（同房须同性别）</option></select></label><label>参考价格（元）<input v-model="typeForm.price" type="number" min="0" max="21474836.47" step="0.01" placeholder="可不填" /></label><p class="muted">默认床数用于新房间。已有房间的床位单独维护。</p><div class="form-actions"><el-button native-type="submit">{{ selectedType ? '保存房型' : '新增房型' }}</el-button><el-button v-if="selectedType" @click="archiveTarget = { kind: 'roomType', ...selectedType }">归档房型</el-button></div></fieldset></form>
      </section>
      <section class="inventory-panel room-editor"><h2>房间与床位</h2><p class="muted">当前楼层：{{ selectedBuilding?.name || '未选楼栋' }} · {{ selectedFloor?.name || '未选楼层' }}</p>
        <label>管理房间<select v-model="roomId" aria-label="管理房间"><option value="">新增房间</option><option v-for="room in rooms" :key="room.id" :value="room.id">{{ room.number }}</option></select></label>
        <form class="inventory-form" @submit.prevent="saveRoom"><fieldset :disabled="mutation.blocked.value || !selectedFloor || (!!roomId && !roomDetail)"><label>房号<input v-model="roomForm.number" required maxlength="40" /></label><label>房间用途<select v-model="roomForm.kind"><option value="GUEST">客房</option><option value="UTILITY">非客房（布草等辅助用途）</option></select></label><label>房间房型<select v-model="roomForm.roomTypeId" :required="roomForm.kind === 'GUEST'"><option value="">无房型</option><option v-for="item in types" :key="item.id" :value="item.id">{{ item.name }} · {{ item.defaultBedCount }} 张床</option></select></label><label v-if="!roomDetail && roomForm.kind === 'GUEST'">独立床数<input v-model="roomForm.bedCount" type="number" min="1" max="100" placeholder="留空沿用房型默认床数" /></label><label>房间住宿性别<select v-model="roomForm.genderPolicyOverride"><option value="">沿用房型</option><option value="MALE">男众</option><option value="FEMALE">女众</option><option value="ANY">不限（同房须同性别）</option></select></label><label>标签<input v-model="roomForm.tags" placeholder="以顿号分隔" maxlength="600" /></label><label>门锁编码<input v-model="roomForm.lockCode" maxlength="100" /></label>
          <label class="checkbox-label"><input v-model="roomForm.hasPosition" type="checkbox" />标注平面图位置</label>
          <div v-if="roomForm.hasPosition" class="position-fields"><label>左侧（%）<input v-model.number="roomForm.x" type="number" min="0" max="100" step="0.1" /></label><label>顶部（%）<input v-model.number="roomForm.y" type="number" min="0" max="100" step="0.1" /></label><label>宽度（%）<input v-model.number="roomForm.width" type="number" min="0.1" max="100" step="0.1" /></label><label>高度（%）<input v-model.number="roomForm.height" type="number" min="0.1" max="100" step="0.1" /></label></div>
          <div class="form-actions"><el-button native-type="submit">{{ roomDetail ? '保存房间' : '新增房间' }}</el-button><el-button v-if="roomDetail" @click="archiveTarget = { kind: 'room', id: roomDetail.id, version: roomDetail.version, name: roomDetail.number }">归档房间</el-button></div>
        </fieldset></form>
        <form v-if="roomDetail?.kind === 'GUEST'" class="inventory-form beds-form" @submit.prevent="saveBeds"><fieldset :disabled="mutation.blocked.value"><legend>逐床维护 · {{ beds.length }} 张床</legend><p class="muted">床号改名保留原床位。删除仍被占用的床位会被服务器拒绝。</p><div v-for="(bed, index) in beds" :key="bed.id ?? `new-${index}`" class="bed-row"><label>床位编号<input v-model="bed.label" required maxlength="100" aria-label="床位编号" /></label><el-button :aria-label="`移除第 ${index + 1} 张床`" @click="beds.splice(index, 1)">移除</el-button></div><div class="form-actions"><el-button :disabled="beds.length >= 100" @click="beds.push({ label: `${beds.length + 1}` })">添加床位</el-button><el-button native-type="submit" type="primary">保存床位</el-button></div></fieldset></form>
      </section>
    </div>
    <ElDialog v-model="confirmModeChange" title="确认切换房卡模式" width="min(440px, 94vw)">
      <p>将「{{ selectedBuilding?.name }}」的房卡模式切换为{{ keyModeLabels[buildingForm.keyMode] }}？</p>
      <p v-if="buildingForm.keyMode === 'DEVICE'">切回人工登记时，系统会取消未领取的设备命令。</p>
      <p v-else>切换后，系统会取消未领取的设备命令。</p>
      <template #footer>
        <el-button @click="confirmModeChange = false">取消</el-button>
        <el-button type="primary" :disabled="deviceModeBlocked || mutation.blocked.value" @click="saveBuilding(true)">确认切换</el-button>
      </template>
    </ElDialog>
  </section>
</template>
