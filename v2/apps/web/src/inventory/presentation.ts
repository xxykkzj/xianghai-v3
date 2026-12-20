export const stateLabels: Record<string, string> = {
  CLOSED: '已停用', IN_HOUSE: '已入住', NEEDS_CLEANING: '待清扫', HELD: '已预留', AVAILABLE: '可入住', NON_GUEST: '非客房',
};
export const genderLabels: Record<string, string> = { MALE: '男众', FEMALE: '女众', ANY: '不限（同房须同性别）' };
export const keyModeLabels: Record<string, string> = { NONE: '无需房卡', MANUAL: '人工登记', DEVICE: '设备制卡' };
export function todayInShanghai(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
