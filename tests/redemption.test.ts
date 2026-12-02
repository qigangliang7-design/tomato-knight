import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rewardRequestError,gameRequestError} from '../shared/redemption.js';
test('兑换提示覆盖零余额、负积分、临界余额和每周额度',()=>{
 assert.match(rewardRequestError(0,30)!,/还差 30/);
 assert.match(rewardRequestError(-2,30)!,/还差 32/);
 assert.equal(rewardRequestError(30,30),null);
 assert.match(gameRequestError(1799,30)!,/还不够/);
 assert.equal(gameRequestError(1800,5),null);
 assert.match(gameRequestError(1800,0)!,/下周一/);
});
