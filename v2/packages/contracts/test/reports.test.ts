import { expect, it } from 'vitest';
import { ReportValueSchema, ReportRangeQuerySchema, ReportDetailSchema, ReportExportResponseSchema } from '../src/reports.js';
import { openApiDocument } from '../src/openapi.js';
it('RPT-02 INV-J rejects unknown zero masquerading as a registered count',()=>{expect(ReportValueSchema.safeParse({value:0,knownValue:0,unknownCount:1,unknownReasons:['未登记。']}).success).toBe(false);expect(ReportValueSchema.safeParse({value:null,knownValue:4,unknownCount:1,unknownReasons:['未登记。']}).success).toBe(true);});
it('RPT-04 bounds report dates, preserves Beijing days and rejects injected extra query fields',()=>{expect(ReportRangeQuerySchema.safeParse({from:'2028-01-01',to:'2029-01-01',groupBy:'NONE'}).success).toBe(true);expect(ReportRangeQuerySchema.safeParse({from:'2026-01-01',to:'2027-01-03',groupBy:'NONE'}).success).toBe(false);expect(ReportRangeQuerySchema.safeParse({from:'2026-01-01',to:'2026-01-02',groupBy:'NONE',name:'住客'}).success).toBe(false);});
it('PPL-04 RPT-03 only exposes safe trace fields and actor-authorized local downloads',()=>{expect(Object.keys(ReportDetailSchema.shape)).not.toContain('name');expect(Object.keys(ReportDetailSchema.shape)).not.toContain('phone');expect(Object.keys(ReportDetailSchema.shape)).not.toContain('document');expect(ReportExportResponseSchema.safeParse({key:'00000000-0000-4000-8000-000000000001',kind:'USAGE',generatedAt:'2026-10-03T00:00:00Z',expiresAt:'2026-10-04T00:00:00Z',downloadUrl:'https://external.test/download'}).success).toBe(false);});
it('RPT-01 RPT-03 PPL-04 OpenAPI protects all reports and documents binary exports, safe receipts and expiry',()=>{
 const paths=openApiDocument.paths as Record<string,Record<string,{['x-capability']?:string;responses?:Record<string,unknown>}>>;
 expect(paths['/api/reports/dashboard']?.get?.['x-capability']).toBe('reports.read');
 expect(paths['/api/reports/usage']?.get?.['x-capability']).toBe('reports.read');
 expect(paths['/api/reports/exports']?.post?.['x-capability']).toBe('reports.export');
 expect(paths['/api/reports/operations/{key}']?.get?.['x-capability']).toBe('reports.export');
 expect(paths['/api/reports/exports/{key}/file']?.get?.responses).toHaveProperty('410');
});
it('RPT-01 rejects dashboard dates without space for the complete seven-day horizon',async()=>{const {ReportQuerySchema}=await import('../src/reports.js');expect(ReportQuerySchema.safeParse({date:'9999-12-31'}).success).toBe(false);});

it('RPT-01 recognizes separate current-day pending drilldown metrics',async()=>{const {ReportDashboardMetricSchema}=await import('../src/reports.js');for(const metric of ['PEOPLE_PENDING_ARRIVAL','PEOPLE_PENDING_DEPARTURE'])expect(ReportDashboardMetricSchema.safeParse(metric).success).toBe(true);});
it('RPT-01 permits a true absent room only for pending arrivals, with safe plural order links',()=>{
 const id='00000000-0000-4000-8000-000000000001';
 const row={key:'PEOPLE_PENDING_ARRIVAL:x',metric:'PEOPLE_PENDING_ARRIVAL',amount:1,unknownReason:null,businessDate:'2026-10-04',personId:id,reservationId:id,reservationReference:'SYNTHETIC',roomId:null,roomNumber:'待分房',stayIds:[],occupantIds:[],source:'TEAM',teamCategoryId:null,teamCategoryNameSnapshot:null,reservationLinks:[{id,reference:'SYNTHETIC'}]};
 expect(ReportDetailSchema.safeParse(row).success).toBe(true);
 for(const metric of ['ROOMS_TOTAL','PEOPLE_PENDING_DEPARTURE','PERSON_VISITS'])expect(ReportDetailSchema.safeParse({...row,metric}).success).toBe(false);
 expect(ReportDetailSchema.safeParse({...row,roomNumber:'假房间'}).success).toBe(false);
 expect(ReportDetailSchema.safeParse({...row,reservationLinks:[{id,reference:'SYNTHETIC',name:'不应出现'}]}).success).toBe(false);
});
