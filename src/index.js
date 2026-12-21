const MAX_CENTS = 100_000_000_000; // 1,000,000,000.00
const MAX_PEOPLE = 1000;

const ERRORS = {
	INVALID_JSON: "请求格式不正确 / Dữ liệu gửi lên không hợp lệ",
	INVALID_AMOUNT:
		"总金额必须大于 0，最多两位小数，且不超过 10 亿 / Tổng tiền phải lớn hơn 0, tối đa 2 chữ số thập phân và không quá 1 tỷ",
	INVALID_PEOPLE: `人数必须是 1 到 ${MAX_PEOPLE} 的整数 / Số người phải là số nguyên từ 1 đến ${MAX_PEOPLE}`,
	METHOD_NOT_ALLOWED: "仅支持 POST / Chỉ hỗ trợ POST",
	NOT_FOUND: "接口不存在 / Không tìm thấy API",
};

function fail(status, code, headers) {
	return Response.json({ error: { code, message: ERRORS[code] } }, { status, headers });
}

// Reads the decimal digits directly, so no floating point is involved in money.
// Accepts "100", "100.5", "100.50" and the Vietnamese style "100,50".
export function parseCents(value) {
	if (typeof value !== "string" && typeof value !== "number") return null;
	const match = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(String(value).trim());
	if (!match) return null;
	const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
	return cents > 0 && cents <= MAX_CENTS ? cents : null;
}

export function parsePeople(value) {
	if (typeof value !== "string" && typeof value !== "number") return null;
	const text = String(value).trim();
	if (!/^\d{1,4}$/.test(text)) return null;
	const people = Number(text);
	return people >= 1 && people <= MAX_PEOPLE ? people : null;
}

// The first `remainder` people pay one extra cent, so the shares always add up to the total.
export function splitCents(totalCents, people) {
	const base = Math.floor(totalCents / people);
	const remainder = totalCents % people;
	return Array.from({ length: people }, (_, i) => base + (i < remainder ? 1 : 0));
}

export function formatCents(cents) {
	return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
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

export default {
	async fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname !== "/api/split") return fail(404, "NOT_FOUND");
		if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", { Allow: "POST" });
		return handleSplit(request);
	},
};
