const encoder = new TextEncoder();
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

export const sha256 = async (text) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

// 100,000 is the most PBKDF2 iterations Workers allows.
export async function hashPassword(password, salt) {
	const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
	return hex(
		await crypto.subtle.deriveBits(
			{ name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: 100_000 },
			key,
			256,
		),
	);
}

export function sameText(a, b) {
	const x = encoder.encode(a);
	const y = encoder.encode(b);
	return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}
