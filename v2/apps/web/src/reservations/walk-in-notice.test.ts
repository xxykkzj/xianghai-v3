import { expect,it } from 'vitest';
import { rememberWalkIn,takeWalkIn } from './walk-in-notice';
it('IDC-05 PPL-03 快速办理明确保留已入住与待核对人数，提示只消费一次',()=>{rememberWalkIn('reservation',4,{checkedInCount:1,pendingBlacklistCount:2});expect(takeWalkIn('reservation',4)).toEqual({checkedInCount:1,pendingBlacklistCount:2});expect(takeWalkIn('reservation',4)).toBeNull();});
it('IDC-05 换身份或不同订单不显示旧快速办理回执',()=>{rememberWalkIn('reservation',4,{checkedInCount:0,pendingBlacklistCount:1});expect(takeWalkIn('reservation',5)).toBeNull();rememberWalkIn('reservation',4,{checkedInCount:1,pendingBlacklistCount:0});expect(takeWalkIn('other',4)).toBeNull();expect(takeWalkIn('reservation',4)).toBeNull();});
