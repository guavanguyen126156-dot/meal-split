// All amounts are integer cents.
// net > 0: the member should receive money. net < 0: the member owes money.
export function computeBalances(memberIds, approvedExpenses, confirmedPayments) {
	const balances = new Map(
		memberIds.map((id) => [id, { paid: 0, share: 0, sent: 0, received: 0, net: 0 }]),
	);
	for (const expense of approvedExpenses) {
		balances.get(expense.payerId).paid += expense.amount;
		for (const share of expense.shares) balances.get(share.userId).share += share.amount;
	}
	for (const payment of confirmedPayments) {
		balances.get(payment.fromId).sent += payment.amount;
		balances.get(payment.toId).received += payment.amount;
	}
	for (const b of balances.values()) b.net = b.paid - b.share + b.sent - b.received;
	return balances;
}

// Matches the largest debtor with the largest creditor until everyone is at zero.
export function suggestTransfers(balances) {
	const bySize = (a, b) => b.left - a.left || a.id - b.id;
	const pick = (sign) =>
		[...balances]
			.filter(([, b]) => b.net * sign > 0)
			.map(([id, b]) => ({ id, left: b.net * sign }));
	const debtors = pick(-1);
	const creditors = pick(1);
	const transfers = [];
	while (debtors.length && creditors.length) {
		const from = debtors.sort(bySize)[0];
		const to = creditors.sort(bySize)[0];
		const amount = Math.min(from.left, to.left);
		transfers.push({ fromId: from.id, toId: to.id, amount });
		from.left -= amount;
		to.left -= amount;
		if (from.left === 0) debtors.shift();
		if (to.left === 0) creditors.shift();
	}
	return transfers;
}

// Most that `fromId` can still pay `toId` without anyone going past zero.
export function maxPayment(balances, fromId, toId, otherPending = []) {
	let debt = -balances.get(fromId).net;
	let credit = balances.get(toId).net;
	for (const payment of otherPending) {
		if (payment.fromId === fromId) debt -= payment.amount;
		if (payment.toId === toId) credit -= payment.amount;
	}
	return Math.max(0, Math.min(debt, credit));
}
