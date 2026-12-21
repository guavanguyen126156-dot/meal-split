import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

const post = (body) =>
	SELF.fetch("http://example.com/api/split", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});

const toCents = (text) => Number(text.replace(".", ""));

describe("POST /api/split", () => {
	it("splits 100 between 3 people as 33.34 + 33.33 + 33.33", async () => {
		const res = await post({ amount: "100", people: "3" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			total: "100.00",
			people: 3,
			shares: ["33.34", "33.33", "33.33"],
		});
	});

	it.each([
		[100, 3],
		["0.01", 3],
		["0.29", 7],
		["1.15", 2],
		["19,99", 6],
		["1000000000", 1000],
		["999999999.99", 999],
	])("shares of %s between %s add up to the total, at most 1 cent apart", async (amount, people) => {
		const res = await post({ amount, people });
		expect(res.status).toBe(200);
		const data = await res.json();
		const cents = data.shares.map(toCents);
		expect(cents).toHaveLength(people);
		expect(cents.reduce((a, b) => a + b, 0)).toBe(toCents(data.total));
		expect(Math.max(...cents) - Math.min(...cents)).toBeLessThanOrEqual(1);
	});

	it.each([0, "0", -1, 1.5, "abc", "", null, undefined, true, [3], 1001])(
		"rejects people = %s",
		async (people) => {
			const res = await post({ amount: 100, people });
			expect(res.status).toBe(400);
			expect((await res.json()).error.code).toBe("INVALID_PEOPLE");
		},
	);

	it.each([0, "0.00", -5, "1.234", "1,000", "abc", "", null, undefined, true, [5], 1e-7, "1000000000.01"])(
		"rejects amount = %s",
		async (amount) => {
			const res = await post({ amount, people: 3 });
			expect(res.status).toBe(400);
			expect((await res.json()).error.code).toBe("INVALID_AMOUNT");
		},
	);

	it.each(["not json", "", "null", "[]", "5"])("rejects body %j", async (body) => {
		const res = await post(body);
		expect(res.status).toBe(400);
		expect((await res.json()).error.code).toBe("INVALID_JSON");
	});
});

describe("routing", () => {
	it("answers 405 to GET /api/split", async () => {
		const res = await SELF.fetch("http://example.com/api/split");
		expect(res.status).toBe(405);
		expect(res.headers.get("Allow")).toBe("POST");
	});

	it("answers 404 to an unknown path", async () => {
		expect((await SELF.fetch("http://example.com/api/nope")).status).toBe(404);
	});
});
