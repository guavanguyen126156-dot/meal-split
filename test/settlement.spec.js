import { describe, expect, it } from "vitest";
import { toCsv } from "../src/csv.js";
import { computeBalances, maxPayment, suggestTransfers } from "../src/settlement.js";

const nets = (entries) => new Map(entries.map(([id, net]) => [id, { net }]));

describe("suggestTransfers", () => {
	it("settles random groups exactly, in fewer transfers than members", () => {
		let seed = 7;
		const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
		for (let round = 0; round < 300; round++) {
			const size = 2 + random(8);
			const ids = Array.from({ length: size }, (_, i) => i + 1);
			const expenses = Array.from({ length: 1 + random(6) }, () => {
				const shares = ids.filter(() => random(2)).map((userId) => ({ userId, amount: 1 + random(9999) }));
				return { payerId: 1 + random(size), amount: shares.reduce((s, x) => s + x.amount, 0), shares };
			});
			const balances = computeBalances(ids, expenses, []);
			expect([...balances.values()].reduce((s, b) => s + b.net, 0)).toBe(0);
			const transfers = suggestTransfers(balances);
			expect(transfers.length).toBeLessThan(size);
			for (const t of transfers) expect(t.amount).toBeGreaterThan(0);
			for (const b of computeBalances(ids, expenses, transfers).values()) expect(b.net).toBe(0);
		}
	});
});

describe("maxPayment", () => {
	it("is limited by the debt, by the credit, and by payments already waiting", () => {
		const b = nets([[1, 80], [2, 20], [3, -100]]);
		expect(maxPayment(b, 3, 1)).toBe(80);
		expect(maxPayment(b, 3, 2)).toBe(20);
		expect(maxPayment(b, 3, 1, [{ fromId: 3, toId: 1, amount: 30 }])).toBe(50);
		expect(maxPayment(b, 1, 2)).toBe(0);
		expect(maxPayment(b, 2, 1)).toBe(0);
	});
});

describe("toCsv", () => {
	it("quotes special characters and neutralises formulas", () => {
		expect(toCsv([['a"b', "x,y", "=1+1", "正常"]])).toBe('\uFEFF"a""b","x,y",\'=1+1,正常\r\n');
	});
});
