import { z } from 'zod';
import { IdSchema } from './inventory.js';
import { sessionSchema } from './session.js';
export const DINGTALK_REAUTHENTICATE_MESSAGE='请重新发起钉钉登录。';
export const DingTalkFlowSchema=z.enum(['H5_SILENT','PC_OAUTH']);
export const DingTalkConfigSchema=z.strictObject({configured:z.boolean(),environment:z.enum(['UNCONFIGURED','SYNTHETIC','CONFIGURED']),flows:z.array(DingTalkFlowSchema).max(2),corpId:z.string().max(200).nullable(),clientId:z.string().max(200).nullable(),redirectUri:z.url().max(2000).nullable()});
export const DingTalkChallengeInputSchema=z.strictObject({flow:DingTalkFlowSchema});
export const DingTalkChallengeResponseSchema=z.strictObject({challenge:z.strictObject({id:IdSchema,flow:DingTalkFlowSchema,state:z.string().min(32).max(256),expiresAt:z.iso.datetime({offset:true}),authorizationUrl:z.url().max(4000).nullable()})});
export const DingTalkExchangeInputSchema=z.strictObject({challengeId:IdSchema,state:z.string().min(32).max(256),code:z.string().min(1).max(4096)});
export const DingTalkExchangeResponseSchema=z.discriminatedUnion('state',[z.strictObject({state:z.literal('AUTHENTICATED'),session:sessionSchema}),z.strictObject({state:z.literal('REAUTHENTICATE'),message:z.literal(DINGTALK_REAUTHENTICATE_MESSAGE)})]);

export type DingTalkFlow=z.infer<typeof DingTalkFlowSchema>;
export type DingTalkConfig=z.infer<typeof DingTalkConfigSchema>;
export type DingTalkChallengeInput=z.infer<typeof DingTalkChallengeInputSchema>;
export type DingTalkChallengeResponse=z.infer<typeof DingTalkChallengeResponseSchema>;
export type DingTalkExchangeInput=z.infer<typeof DingTalkExchangeInputSchema>;
export type DingTalkExchangeResponse=z.infer<typeof DingTalkExchangeResponseSchema>;
