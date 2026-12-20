const labels: Record<string, string> = { name: '姓名', gender: '性别', phone: '电话', 'document.number': '证件号码', 'document.type': '证件类型', document: '证件', contact: '联系人', 'contact.name': '联系人姓名', 'contact.phone': '联系电话', 'during.from': '计划到达', 'during.to': '计划离开', during: '住宿日期', referrer: '推荐人', remarks: '备注', members: '访客名单', expectedVersion: '资料版本', placements: '分房方案' };
export function fieldLabel(path: string): string {
  const normalized = path.replace(/^payload\./, '');
  const member = /^members\.(\d+)(?:\.(.*))?$/.exec(normalized);
  if (member) return `第 ${Number(member[1]) + 1} 位访客${member[2] ? ` · ${labels[member[2]] ?? '资料'}` : ''}`;
  return labels[normalized] ?? '填写资料';
}
export function validationFields(details?: Record<string, unknown>): { field: string; message: string }[] {
  const fields = details?.['fields'];
  if (!Array.isArray(fields)) return [];
  return fields.slice(0, 500).flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null || !('field' in item) || !('message' in item) || typeof item.field !== 'string' || typeof item.message !== 'string') return [];
    return [{ field: fieldLabel(item.field), message: item.message }];
  });
}
