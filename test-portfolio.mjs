import assert from "assert";
import {
  attachTriggersToPositions,
  orderIsStop,
  orderIsTakeProfit,
  computeAccountValue,
} from "./portfolio-api.mjs";

assert.equal(orderIsStop({ isTrigger: true, orderType: "Stop Market", triggerPx: "90" }), true);
assert.equal(orderIsTakeProfit({ isTrigger: true, orderType: "Take Profit Market", triggerPx: "120" }), true);
assert.equal(orderIsStop({ isTrigger: true, orderType: "Take Profit Market" }), false);

const positions = [
  { coin: "ETH", side: "long", size: 1, entry: 3000, mark: 3100 },
  { coin: "xyz:NVDA", side: "long", size: 2, entry: 100, mark: 105 },
];
attachTriggersToPositions(positions, [
  { coin: "ETH", isTrigger: true, orderType: "Stop Market", triggerPx: "2900" },
  { coin: "ETH", isTrigger: true, orderType: "Take Profit Market", triggerPx: "3500" },
]);
assert.equal(positions[0].hasStop, true);
assert.equal(positions[0].stop, 2900);
assert.equal(positions[0].takeProfit, 3500);
assert.equal(positions[1].hasStop, false);

const av = computeAccountValue(
  { marginSummary: { accountValue: "1000" } },
  { marginSummary: { accountValue: "500" } },
  { balances: [{ coin: "USDC", total: "20000" }] },
  true,
);
assert.equal(av.accountValue, 20000);
assert.equal(av.method, "unified_spot");

console.log("ok — portfolio tests passed");