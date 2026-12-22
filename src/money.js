export const MAX_CENTS = 100_000_000_000; // 1,000,000,000.00

// Reads the decimal digits directly, so no floating point is involved in money.
// Accepts "100", "100.5", "100.50" and the Vietnamese style "100,50".
export function parseCents(value) {
	if (typeof value !== "string" && typeof value !== "number") return null;
	const match = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(String(value).trim());
	if (!match) return null;
	const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
	return cents > 0 && cents <= MAX_CENTS ? cents : null;
}

// The first `remainder` people pay one extra cent, so the shares always add up to the total.
export function splitCents(totalCents, people) {
	const base = Math.floor(totalCents / people);
	const remainder = totalCents % people;
	return Array.from({ length: people }, (_, i) => base + (i < remainder ? 1 : 0));
}

export function formatCents(cents) {
	const abs = Math.abs(cents);
	return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
