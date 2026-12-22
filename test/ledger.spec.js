import { SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

const BASE = "http://example.com/api/";
const PASSWORD = "a-long-test-password";

// A signed-in browser: keeps its own session cookie.
function client() {
	let cookie = "";
	const call = async (method, path, body, headers = {}) => {
		const res = await SELF.fetch(BASE + path, {
			method,
			headers: { Cookie: cookie, ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const set = res.headers.get("Set-Cookie");
		if (set) cookie = set.split(";")[0];
		const isJson = res.headers.get("Content-Type")?.includes("json");
		return { status: res.status, data: isJson ? await res.json() : await res.text(), headers: res.headers };
	};
	return {
		get: (path) => call("GET", path),
		post: (path, body = {}, headers) => call("POST", path, body, headers),
		put: (path, body) => call("PUT", path, body),
		del: (path) => call("DELETE", path),
		cookie: () => cookie,
	};
}

const admin = client();
let counter = 0;

async function newMember(name) {
	const username = `user${++counter}`;
	const created = await admin.post("users", { username, name });
	const c = client();
	const accepted = await c.post("invite/accept", { token: created.data.invite, password: PASSWORD });
	expect(accepted.status).toBe(200);
	return Object.assign(c, { id: created.data.user.id, username, name });
}

async function newActivity(...members) {
	const { data } = await admin.post("activities", { name: `Activity ${++counter}` });
	for (const m of members) await admin.post(`activities/${data.id}/members`, { userId: m.id });
	return data.id;
}

const expense = (over = {}) => ({
	date: "2026-12-20",
	category: "meal",
	purpose: "Dinner",
	amount: "120",
	splitMode: "equal",
	...over,
});
const everyone = (...members) => members.map((m) => ({ userId: m.id }));
const approve = (e) => admin.post(`expenses/${e.id}/approve`, { version: e.version });
const net = (detail, m) => detail.balances.find((b) => b.userId === m.id).net;

let A, B, C, D;

beforeAll(async () => {
	expect((await admin.get("state")).data).toEqual({ setupNeeded: true, user: null });
	const setup = { username: "admin", name: "Admin", password: PASSWORD };
	expect((await admin.post("setup", { ...setup, code: "wrong" })).status).toBe(403);
	expect((await admin.post("setup", { ...setup, code: "test-setup-code" })).status).toBe(200);
	expect((await client().post("setup", { ...setup, username: "x2", code: "test-setup-code" })).status).toBe(409);
	[A, B, C, D] = [await newMember("A"), await newMember("B"), await newMember("C"), await newMember("D")];
});

describe("acceptance walk-through", () => {
	let id, taxi;
	const detail = async (who = admin) => (await who.get(`activities/${id}`)).data;

	it("1: rejected expense is left out, then counted after resubmit and approval", async () => {
		id = await newActivity(A, B, C);
		const meal = await A.post(`activities/${id}/expenses`, expense({ shares: everyone(A, B, C) }));
		expect(meal.status).toBe(201);
		expect(meal.data.shares.map((s) => s.amount)).toEqual(["40.00", "40.00", "40.00"]);
		expect((await detail()).total).toBe("0.00");
		expect((await approve(meal.data)).status).toBe(200);

		const taxiInput = expense({
			category: "transport",
			purpose: "Taxi",
			amount: "60",
			splitMode: "custom",
			shares: [
				{ userId: B.id, amount: "20" },
				{ userId: C.id, amount: "40" },
			],
		});
		taxi = (await B.post(`activities/${id}/expenses`, taxiInput)).data;
		expect((await admin.post(`expenses/${taxi.id}/reject`, { version: 1, reason: " " })).status).toBe(400);
		expect((await admin.post(`expenses/${taxi.id}/reject`, { version: 1, reason: "Missing receipt" })).status).toBe(200);
		expect((await detail()).total).toBe("120.00");

		const again = await B.put(`expenses/${taxi.id}`, { ...taxiInput, purpose: "Taxi, receipt attached" });
		expect(again.data).toMatchObject({ status: "pending", version: 2, rejectReason: null });
		expect((await admin.post(`expenses/${taxi.id}/approve`, { version: 1 })).status).toBe(409);
		expect((await approve(again.data)).status).toBe(200);

		const d = await detail();
		expect(d.total).toBe("180.00");
		expect([net(d, A), net(d, B), net(d, C)]).toEqual(["80.00", "0.00", "-80.00"]);
		expect(d.transfers).toEqual([{ fromId: C.id, toId: A.id, amount: "80.00" }]);
	});

	it("2: a repayment counts only once confirmed, once only, and never above the debt", async () => {
		const pay = (amount) => C.post(`activities/${id}/payments`, { toId: A.id, amount });
		expect((await pay("80.01")).data.error.code).toBe("OVERPAYMENT");
		const first = await pay("30");
		expect(first.status).toBe(201);
		expect(net(await detail(C), C)).toBe("-80.00");
		expect((await pay("50.01")).status).toBe(409); // 30 is already waiting

		const confirm = `payments/${first.data.id}/confirm`;
		for (const other of [C, B, admin, D]) expect((await other.post(confirm)).status).toBe(403);
		const both = await Promise.all([A.post(confirm), A.post(confirm)]);
		expect(both.map((r) => r.status)).toEqual([200, 200]);
		expect((await A.post(confirm)).status).toBe(200);
		expect(net(await detail(C), C)).toBe("-50.00");
		expect(net(await detail(A), A)).toBe("50.00");
		expect((await detail()).events.filter((e) => e.action === "payment_confirmed")).toHaveLength(1);

		expect((await pay("50.01")).status).toBe(409);
		const rest = await pay("50");
		await A.post(`payments/${rest.data.id}/confirm`);
		const d = await detail();
		expect(d.balances.map((b) => b.net)).toEqual(["0.00", "0.00", "0.00"]);
		expect(d.transfers).toEqual([]);
		expect((await pay("0.01")).status).toBe(409);
	});

	it("2: 100 split between 3 still adds up to 100", async () => {
		const other = await newActivity(A, B, C);
		const e = await A.post(`activities/${other}/expenses`, expense({ amount: "100", shares: everyone(C, A, B) }));
		expect(e.data.shares.map((s) => s.amount)).toEqual(["33.34", "33.33", "33.33"]);
		await approve(e.data);
		const d = (await admin.get(`activities/${other}`)).data;
		expect(d.total).toBe("100.00");
		expect([net(d, A), net(d, B), net(d, C)]).toEqual(["66.66", "-33.33", "-33.33"]);
	});

	it("3: members cannot approve; outsiders cannot view or export", async () => {
		const mine = (await A.post(`activities/${id}/expenses`, expense({ shares: everyone(A) }))).data;
		for (const who of [A, B, D]) {
			expect((await who.post(`expenses/${mine.id}/approve`, { version: 1 })).status).toBe(403);
			expect((await who.post(`expenses/${mine.id}/reject`, { version: 1, reason: "no" })).status).toBe(403);
		}
		await admin.post(`expenses/${mine.id}/reject`, { version: 1, reason: "test" });

		for (const path of [`activities/${id}`, `expenses/${taxi.id}`, `expenses?activity=${id}`, `expenses.csv?activity=${id}`]) {
			expect((await D.get(path)).status).toBe(403);
			expect((await client().get(path)).status).toBe(401);
			expect((await B.get(path)).status).toBe(200);
		}
		expect((await D.get("activities")).data.activities).toEqual([]);
		expect((await D.get("expenses")).data.expenses).toEqual([]);
		expect((await D.get("expenses.csv")).data.trim().split("\r\n")).toHaveLength(1);
		expect((await D.post(`activities/${id}/expenses`, expense({ shares: everyone(A) }))).status).toBe(403);
		expect((await D.get("activities/999999")).status).toBe(403);
	});

	it("3: transport filter gives one 60 expense on the page and in the CSV, with its history", async () => {
		const query = `?activity=${id}&category=transport&from=2026-12-01&to=2026-12-31`;
		const page = (await B.get(`expenses${query}`)).data;
		expect(page.expenses).toHaveLength(1);
		expect(page).toMatchObject({ approvedTotal: "60.00", expenses: [{ amount: "60.00" }] });
		const csv = await B.get(`expenses.csv${query}`);
		const lines = csv.data.trim().split("\r\n");
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain(",60.00,B: 20.00; C: 40.00,");
		expect((await B.get(`expenses${query.replace("12-31", "12-19")}`)).data.expenses).toEqual([]);

		const { history } = (await B.get(`expenses/${taxi.id}`)).data;
		expect(history.map((h) => h.action)).toEqual(["submitted", "rejected", "resubmitted", "approved"]);
		expect(history[0].data.purpose).toBe("Taxi");
		expect(history[1].data.reason).toBe("Missing receipt");
		expect(history[2].data.purpose).toBe("Taxi, receipt attached");
	});

	it("filters by status on the page and in the CSV", async () => {
		const query = `?activity=${id}&status=rejected`;
		const page = (await B.get(`expenses${query}`)).data;
		expect(page.expenses.map((e) => e.status)).toEqual(["rejected"]);
		expect(page.approvedTotal).toBe("0.00");
		expect((await B.get(`expenses.csv${query}`)).data.trim().split("\r\n")).toHaveLength(2);
		expect((await B.get("expenses?status=nope")).data.error.code).toBe("INVALID_STATUS");
	});

	it("4: data and permissions are the same after signing out and in again", async () => {
		const before = await detail(B);
		const oldCookie = B.cookie();
		await B.post("logout");
		expect((await B.get(`activities/${id}`)).status).toBe(401);
		const stale = await SELF.fetch(`${BASE}activities/${id}`, { headers: { Cookie: oldCookie } });
		expect(stale.status).toBe(401);
		expect((await B.post("login", { username: B.username, password: PASSWORD })).status).toBe(200);
		expect(await detail(B)).toEqual(before);
		expect((await B.post(`expenses/${taxi.id}/approve`, { version: 2 })).status).toBe(403);
	});
});

describe("expense rules", () => {
	let id;
	beforeAll(async () => {
		id = await newActivity(A, B);
	});

	it.each([
		["zero amount", { amount: "0" }, "INVALID_AMOUNT"],
		["negative amount", { amount: "-5" }, "INVALID_AMOUNT"],
		["three decimals", { amount: "1.005" }, "INVALID_AMOUNT"],
		["nobody to share", { shares: [] }, "NO_PARTICIPANTS"],
		["missing shares", { shares: undefined }, "NO_PARTICIPANTS"],
		["impossible date", { date: "2026-02-30" }, "INVALID_DATE"],
		["unknown category", { category: "constructor" }, "INVALID_CATEGORY"],
		["blank purpose", { purpose: "  " }, "INVALID_PURPOSE"],
	])("rejects %s", async (_name, over, code) => {
		const res = await A.post(`activities/${id}/expenses`, expense({ shares: everyone(A, B), ...over }));
		expect(res.status).toBe(400);
		expect(res.data.error.code).toBe(code);
	});

	it("rejects custom shares that are off by one cent, not positive, repeated or outside the activity", async () => {
		const send = (...shares) =>
			A.post(`activities/${id}/expenses`, expense({ amount: "10", splitMode: "custom", shares }));
		const s = (m, amount) => ({ userId: m.id, amount });
		expect((await send(s(A, "5"), s(B, "4.99"))).data.error.code).toBe("SHARES_MISMATCH");
		expect((await send(s(A, "10"), s(B, "0"))).data.error.code).toBe("INVALID_SHARE");
		expect((await send(s(A, "15"), s(B, "-5"))).data.error.code).toBe("INVALID_SHARE");
		expect((await send(s(A, "5"), s(A, "5"))).data.error.code).toBe("INVALID_PARTICIPANT");
		expect((await send(s(A, "5"), s(D, "5"))).data.error.code).toBe("INVALID_PARTICIPANT");
		expect((await admin.get(`expenses?activity=${id}`)).data.expenses).toEqual([]);
	});

	it("always records the signed-in member as payer, and only the payer can edit, only after a rejection", async () => {
		const input = expense({ shares: everyone(A, B) });
		const e = (await A.post(`activities/${id}/expenses`, { ...input, payerId: B.id })).data;
		expect(e.payerId).toBe(A.id);
		expect((await admin.post(`activities/${id}/expenses`, input)).status).toBe(403);
		expect((await A.put(`expenses/${e.id}`, input)).data.error.code).toBe("NOT_EDITABLE");
		await admin.post(`expenses/${e.id}/reject`, { version: 1, reason: "x" });
		expect((await B.put(`expenses/${e.id}`, input)).status).toBe(403);
		const again = await A.put(`expenses/${e.id}`, input);
		await approve(again.data);
		expect((await A.put(`expenses/${e.id}`, { ...input, amount: "999" })).data.error.code).toBe("NOT_EDITABLE");
		expect((await approve(again.data)).status).toBe(409);
		expect((await admin.get(`expenses/${e.id}`)).data.amount).toBe("120.00");
	});
});

describe("activities and repayments", () => {
	it("keeps activities separate and protects members who are in the books", async () => {
		const one = await newActivity(A, B);
		const two = await newActivity(A, B);
		await approve((await A.post(`activities/${one}/expenses`, expense({ shares: everyone(B) }))).data);
		expect((await admin.get(`activities/${two}`)).data.total).toBe("0.00");
		expect((await B.post(`activities/${two}/payments`, { toId: A.id, amount: "1" })).status).toBe(409);
		expect((await admin.del(`activities/${one}/members/${B.id}`)).data.error.code).toBe("MEMBER_IN_USE");
		expect((await admin.del(`activities/${two}/members/${B.id}`)).status).toBe(200);
		expect((await B.get(`activities/${two}`)).status).toBe(403);
		expect((await A.post(`activities/${one}/members`, { userId: D.id })).status).toBe(403);
		expect((await A.post("activities", { name: "x" })).status).toBe(403);
		expect((await A.get("users")).status).toBe(403);
	});

	it("releases the amount when a repayment is declined or cancelled", async () => {
		const id = await newActivity(A, B);
		await approve((await A.post(`activities/${id}/expenses`, expense({ shares: everyone(B) }))).data);
		const pay = async () => (await B.post(`activities/${id}/payments`, { toId: A.id, amount: "120" })).data.id;
		const first = await pay();
		expect((await B.post(`payments/${first}/decline`)).status).toBe(403);
		expect((await A.post(`payments/${first}/cancel`)).status).toBe(403);
		await A.post(`payments/${first}/decline`);
		expect((await A.post(`payments/${first}/confirm`)).data.error.code).toBe("PAYMENT_CLOSED");
		const second = await pay();
		await B.post(`payments/${second}/cancel`);
		const third = await pay();
		// A new expense paid by B lowers the debt, so confirming the full amount would now go past zero.
		await approve((await B.post(`activities/${id}/expenses`, expense({ amount: "20", shares: everyone(A) }))).data);
		expect((await A.post(`payments/${third}/confirm`)).data.error.code).toBe("OVERPAYMENT");
	});
});

describe("accounts", () => {
	it("invites work once, and a reset ends the old password and sessions", async () => {
		const m = await newMember("Reset");
		const { invite } = (await admin.post(`users/${m.id}/invite`)).data;
		expect((await m.get("activities")).status).toBe(401);
		expect((await client().post("login", { username: m.username, password: PASSWORD })).status).toBe(401);
		const accept = (password) => client().post("invite/accept", { token: invite, password });
		expect((await accept("short")).data.error.code).toBe("INVALID_PASSWORD");
		expect((await accept("another-long-password")).status).toBe(200);
		expect((await accept("another-long-password")).status).toBe(410);
		expect((await m.post(`users/${m.id}/invite`)).status).toBe(401);
	});

	it("changing the password signs out other devices", async () => {
		const m = await newMember("Change");
		const phone = client();
		await phone.post("login", { username: m.username, password: PASSWORD });
		expect((await m.post("password", { current: "wrong", next: "brand-new-password" })).status).toBe(403);
		expect((await m.post("password", { current: PASSWORD, next: "brand-new-password" })).status).toBe(200);
		expect((await phone.get("activities")).status).toBe(401);
		expect((await m.get("activities")).status).toBe(200);
	});

	it("blocks password guessing, bad JSON and other origins", async () => {
		const guess = () => client().post("login", { username: "nobody", password: "x" });
		const codes = [];
		for (let i = 0; i < 9; i++) codes.push((await guess()).status);
		expect(codes).toEqual([...Array(8).fill(401), 429]);
		expect((await admin.post("activities", { name: "x" }, { Origin: "https://evil.example" })).status).toBe(403);
		const bad = await SELF.fetch(`${BASE}login`, { method: "POST", body: "{" });
		expect(bad.status).toBe(400);
	});
});
