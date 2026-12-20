/** Server-only providers. All tests inject synthetic wire transports; no environment reads occur here. */
import {createDingTalkHttpProviders,type DingTalkProviderConfig} from './dingtalk.js';
import {createDingTalkStream,type StreamOptions} from './stream.js';
export function createDingTalkProviders(config:DingTalkProviderConfig,options:StreamOptions={}){return {...createDingTalkHttpProviders(config,options),stream:createDingTalkStream(config,options)};}
export {createWechatProvider,createDingTalkHttpProviders} from './dingtalk.js';
export type {DingTalkProviderConfig,ProviderOptions} from './dingtalk.js';
export {createDingTalkStream} from './stream.js';
export type {StreamOptions,StreamSocket} from './stream.js';
export {ProviderFailure,ProviderHttp} from './http.js';
export type {ProviderFetch} from './http.js';
export {decodeApproval,decodeApprovalEvent} from './approval-wire.js';
