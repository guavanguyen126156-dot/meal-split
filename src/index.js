import { errorResponse } from "./errors.js";
import { formatCents, parseCents, splitCents } from "./money.js";

export { Ledger } from "./ledger.js";

// ---- Phase 1: the public calculator, unchanged ----

const MAX_PEOPLE = 1000;

const SPLIT_ERRORS = {
	INVALID_JSON: "请求格式不正确 / Dữ liệu gửi lên không hợp lệ",
	INVALID_AMOUNT:
		"总金额必须大于 0，最多两位小数，且不超过 10 亿 / Tổng tiền phải lớn hơn 0, tối đa 2 chữ số thập phân và không quá 1 tỷ",
	INVALID_PEOPLE: `人数必须是 1 到 ${MAX_PEOPLE} 的整数 / Số người phải là số nguyên từ 1 đến ${MAX_PEOPLE}`,
	METHOD_NOT_ALLOWED: "仅支持 POST / Chỉ hỗ trợ POST",
};

function fail(status, code, headers) {
	return Response.json({ error: { code, message: SPLIT_ERRORS[code] } }, { status, headers });
}

function parsePeople(value) {
	if (typeof value !== "string" && typeof value !== "number") return null;
	const text = String(value).trim();
	if (!/^\d{1,4}$/.test(text)) return null;
	const people = Number(text);
	return people >= 1 && people <= MAX_PEOPLE ? people : null;
}

async function handleSplit(request) {
	let body;
	try {
		body = await request.json();
	} catch {
		return fail(400, "INVALID_JSON");
	}
	if (body === null || typeof body !== "object" || Array.isArray(body)) {
		return fail(400, "INVALID_JSON");
	}

	const totalCents = parseCents(body.amount);
	if (totalCents === null) return fail(400, "INVALID_AMOUNT");
	const people = parsePeople(body.people);
	if (people === null) return fail(400, "INVALID_PEOPLE");

	return Response.json({
		total: formatCents(totalCents),
		people,
		shares: splitCents(totalCents, people).map(formatCents),
	});
}

// ---- Phase 2: every other /api/ route goes to the single ledger object ----

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname === "/api/split") {
			if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", { Allow: "POST" });
			return handleSplit(request);
		}
		if (!url.pathname.startsWith("/api/")) return errorResponse("NOT_FOUND");

		// Cookies are SameSite=Strict; this also stops other workers.dev-style sibling sites.
		const origin = request.headers.get("Origin");
		if (request.method !== "GET" && origin && origin !== url.origin) return errorResponse("BAD_ORIGIN");

		const id = env.LEDGER.idFromName("main");
		return env.LEDGER.get(id, { locationHint: "apac" }).fetch(request);
	},
};
