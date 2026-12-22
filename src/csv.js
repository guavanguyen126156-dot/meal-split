function cell(value) {
	let text = String(value ?? "");
	// Stop spreadsheet apps from running user text as a formula.
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// The BOM makes Excel read Chinese and Vietnamese correctly.
export function toCsv(rows) {
	return `\uFEFF${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}
