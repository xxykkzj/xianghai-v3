import { z } from 'zod';
import { BusinessDateSchema, IdSchema } from './inventory.js';
import { ReservationSourceSchema } from './reservations.js';

const CountSchema=z.number().int().nonnegative();
export const ReportValueSchema=z.strictObject({value:CountSchema.nullable(),knownValue:CountSchema,unknownCount:CountSchema,unknownReasons:z.array(z.string().min(1).max(300)).max(20)})
 .refine(value=>value.unknownCount===0?value.value===value.knownValue&&value.unknownReasons.length===0:value.value===null&&value.unknownReasons.length>0,'未登记必须返回 null、范围数及原因；已知值须与小计一致。');
export const REPORT_DASHBOARD_METRICS=['ROOMS_TOTAL','ROOMS_IN_HOUSE','ROOMS_AVAILABLE','ROOMS_HELD','ROOMS_NEEDS_CLEANING','ROOMS_CLOSED','ROOMS_MAINTENANCE','ROOMS_NEEDS_VERIFICATION','BEDS_TOTAL','BEDS_AVAILABLE','BEDS_OCCUPIED','PEOPLE_CURRENT','PEOPLE_ARRIVING','PEOPLE_PENDING_ARRIVAL','PEOPLE_DEPARTING','PEOPLE_PENDING_DEPARTURE','PEOPLE_TONIGHT','PEOPLE_OVERDUE','PEOPLE_FUTURE'] as const;
export const REPORT_USAGE_METRICS=['PERSON_VISITS','PERSON_NIGHTS','ROOM_NIGHTS'] as const;
export const ReportDashboardMetricSchema=z.enum(REPORT_DASHBOARD_METRICS);
export const ReportUsageMetricSchema=z.enum(REPORT_USAGE_METRICS);
export const ReportMetricSchema=z.enum([...REPORT_DASHBOARD_METRICS,...REPORT_USAGE_METRICS]);
export const ReportQuerySchema=z.strictObject({date:BusinessDateSchema.refine(date=>date<='9999-12-23','请选取可以完整查询未来七天的日期。'),buildingId:IdSchema.optional()});
export const ReportGroupBySchema=z.enum(['NONE','SOURCE','TEAM_CATEGORY']);
export const ReportRangeQuerySchema=z.strictObject({from:BusinessDateSchema,to:BusinessDateSchema,groupBy:ReportGroupBySchema,buildingId:IdSchema.optional(),source:ReservationSourceSchema.optional(),teamCategoryId:IdSchema.optional()})
 .refine(q=>q.from<q.to&&(Date.parse(`${q.to}T00:00:00Z`)-Date.parse(`${q.from}T00:00:00Z`))/86400000<=366,{message:'请选择不超过366天的非空日期区间。',path:['to']});
export const ReportDetailSchema=z.strictObject({key:z.string().min(1).max(300),metric:ReportMetricSchema,amount:CountSchema.nullable(),unknownReason:z.string().min(1).max(300).nullable(),businessDate:BusinessDateSchema.nullable(),personId:IdSchema.nullable(),reservationId:IdSchema.nullable(),reservationReference:z.string().max(100).nullable(),roomId:IdSchema.nullable(),roomNumber:z.string().max(40),stayIds:z.array(IdSchema),occupantIds:z.array(IdSchema),source:ReservationSourceSchema.nullable(),teamCategoryId:IdSchema.nullable(),teamCategoryNameSnapshot:z.string().max(100).nullable(),reservationLinks:z.array(z.strictObject({id:IdSchema,reference:z.string().max(100)})).max(20000).optional()})
 .refine(row=>(row.amount===null)===(row.unknownReason!==null),'未登记明细必须保留原因。')
 .refine(row=>row.roomId!==null||(row.metric==='PEOPLE_PENDING_ARRIVAL'&&row.roomNumber==='待分房'&&row.businessDate!==null),'仅待到明细可没有已分配的房间。');
const DetailsSchema=z.array(ReportDetailSchema).max(200000);
export const DashboardReportResponseSchema=z.strictObject({query:ReportQuerySchema,generatedAt:z.iso.datetime({offset:true}),temporalBasis:z.enum(['ACTUAL_NOW','ACTUAL_DAY_END','PLANNED']),metrics:z.record(ReportDashboardMetricSchema,ReportValueSchema),unallocatedPendingArrivals:ReportValueSchema.optional(),roomOccupancy:z.strictObject({occupiedRooms:CountSchema,totalRooms:CountSchema,ratio:z.number().min(0).max(1).nullable(),detailKeys:z.array(z.string().max(300))}),future:z.array(z.strictObject({date:BusinessDateSchema,people:ReportValueSchema,details:DetailsSchema})).length(7),details:DetailsSchema});
const UsageMetricsSchema=z.record(ReportUsageMetricSchema,ReportValueSchema);
export const UsageReportResponseSchema=z.strictObject({query:ReportRangeQuerySchema,generatedAt:z.iso.datetime({offset:true}),actualThrough:BusinessDateSchema,metrics:UsageMetricsSchema,groups:z.array(z.strictObject({key:z.string().max(300),label:z.string().max(150),metrics:UsageMetricsSchema,detailKeys:z.array(z.string().max(300))})),details:DetailsSchema});
export const ReportExportInputSchema=z.discriminatedUnion('kind',[
 z.strictObject({kind:z.literal('DASHBOARD'),query:ReportQuerySchema}),z.strictObject({kind:z.literal('USAGE'),query:ReportRangeQuerySchema}),
]);
export const ReportExportResponseSchema=z.strictObject({key:IdSchema,kind:z.enum(['DASHBOARD','USAGE']),generatedAt:z.iso.datetime({offset:true}),expiresAt:z.iso.datetime({offset:true}),downloadUrl:z.string().regex(/^\/api\/reports\/exports\/[0-9a-f-]{36}\/file$/)});
export const ReportOperationReceiptSchema=z.discriminatedUnion('state',[z.strictObject({state:z.literal('NOT_FOUND')}),z.strictObject({state:z.literal('COMPLETED'),status:z.number().int().min(200).max(299),body:ReportExportResponseSchema})]);
export type ReportValue=z.infer<typeof ReportValueSchema>;
export type ReportQuery=z.infer<typeof ReportQuerySchema>;
export type ReportRangeQuery=z.infer<typeof ReportRangeQuerySchema>;
export type ReportDetail=z.infer<typeof ReportDetailSchema>;
export type ReportMetric=z.infer<typeof ReportMetricSchema>;
export type DashboardReportResponse=z.infer<typeof DashboardReportResponseSchema>;
export type UsageReportResponse=z.infer<typeof UsageReportResponseSchema>;
export type ReportExportInput=z.infer<typeof ReportExportInputSchema>;

export type ReportDashboardMetric=z.infer<typeof ReportDashboardMetricSchema>;
export type ReportUsageMetric=z.infer<typeof ReportUsageMetricSchema>;
export type ReportGroupBy=z.infer<typeof ReportGroupBySchema>;
export type ReportExportResponse=z.infer<typeof ReportExportResponseSchema>;
export type ReportOperationReceipt=z.infer<typeof ReportOperationReceiptSchema>;
