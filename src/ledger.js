import { DurableObject } from "cloudflare:workers";
import { hashPassword, randomToken, sameText, sha256 } from "./auth.js";
import { toCsv } from "./csv.js";
import { ApiError, errorResponse } from "./errors.js";
import { formatCents, parseCents, splitCents } from "./money.js";
import { computeBalances, maxPayment, suggestTransfers } from "./settlement.js";

const HOUR = 3_600_000;
const SESSION_MS = 7 * 24 * HOUR;
const INVITE_MS = 7 * 24 * HOUR;
const ATTEMPT_WINDOW_MS = HOUR / 4;
const MAX_ATTEMPTS = 8;
const MAX_BODY = 100_000;

const CATEGORIES = {
	meal: "餐费 / Ăn uống",
	transport: "车费 / Đi lại",
	lodging: "住宿 / Chỗ ở",
	ticket: "门票 / Vé",
	supplies: "物资 / Vật dụng",
	other: "其他 / Khác",
};
const STATUSES = {
	pending: "待审批 / Chờ duyệt",
	approved: "已批准 / Đã duyệt",
	rejected: "已驳回 / Bị từ chối",
};

// Each entry runs once, in order. Never edit an entry that has been deployed: add a new one.
const MIGRATIONS = [
	`CREATE TABLE users (
		id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
		role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
		salt TEXT, password_hash TEXT, created_at INTEGER NOT NULL);
	CREATE TABLE invites (
		token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES users(id), expires_at INTEGER NOT NULL);
	CREATE TABLE sessions (
		token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
	CREATE TABLE attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);
	CREATE TABLE activities (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
	CREATE TABLE members (
		activity_id INTEGER NOT NULL REFERENCES activities(id), user_id INTEGER NOT NULL REFERENCES users(id),
		PRIMARY KEY (activity_id, user_id));
	CREATE TABLE expenses (
		id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL REFERENCES activities(id),
		payer_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL, category TEXT NOT NULL,
		purpose TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0),
		split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'custom')),
		status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
		reject_reason TEXT, version INTEGER NOT NULL, created_at INTEGER NOT NULL);
	CREATE INDEX expenses_by_activity ON expenses(activity_id);
	CREATE TABLE shares (
		expense_id INTEGER NOT NULL REFERENCES expenses(id), user_id INTEGER NOT NULL REFERENCES users(id),
		amount INTEGER NOT NULL CHECK (amount >= 0), PRIMARY KEY (expense_id, user_id));
	CREATE TABLE payments (
		id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL REFERENCES activities(id),
		from_id INTEGER NOT NULL REFERENCES users(id), to_id INTEGER NOT NULL REFERENCES users(id),
		amount INTEGER NOT NULL CHECK (amount > 0),
		status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'declined', 'cancelled')),
		created_at INTEGER NOT NULL);
	CREATE INDEX payments_by_activity ON payments(activity_id);
	CREATE TABLE events (
		id INTEGER PRIMARY KEY, activity_id INTEGER NOT NULL REFERENCES activities(id),
		expense_id INTEGER REFERENCES expenses(id), payment_id INTEGER REFERENCES payments(id),
		actor_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL,
		data TEXT NOT NULL, created_at INTEGER NOT NULL);
	CREATE INDEX events_by_activity ON events(activity_id);
	CREATE INDEX events_by_expense ON events(expense_id);`,
];

function text(value, max, code) {
	const clean = typeof value === "string" ? value.trim() : "";
	if (!clean || clean.length > max) throw new ApiError(code);
	return clean;
}

function username(value) {
	if (typeof value !== "string" || !/^[A-Za-z0-9._-]{2,32}$/.test(value)) throw new ApiError("INVALID_USERNAME");
	return value;
}

function password(value) {
	if (typeof value !== "string" || value.length < 10 || value.length > 200) throw new ApiError("INVALID_PASSWORD");
	return value;
}

function date(value) {
	const ok = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
	const parsed = ok ? new Date(`${value}T00:00:00Z`) : null;
	// Rejects days such as 2026-02-30, which Date would roll over to March.
	if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
		throw new ApiError("INVALID_DATE");
	}
	return value;
}

const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role });

export class Ledger extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => this.migrate());
	}

	migrate() {
		this.ctx.storage.transactionSync(() => {
			this.run("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
			const done = this.one("SELECT max(version) AS v FROM schema_version").v ?? 0;
			for (let v = done; v < MIGRATIONS.length; v++) {
				this.run(MIGRATIONS[v]);
				this.run("INSERT INTO schema_version VALUES (?)", v + 1);
			}
		});
	}

	run(sql, ...args) {
		return this.ctx.storage.sql.exec(sql, ...args);
	}
	all(sql, ...args) {
		return this.run(sql, ...args).toArray();
	}
	one(sql, ...args) {
		return this.all(sql, ...args)[0];
	}
	insert(sql, ...args) {
		return this.one(`${sql} RETURNING id`, ...args).id;
	}

	async fetch(request) {
		try {
			return await this.route(request);
		} catch (error) {
			if (error instanceof ApiError) return errorResponse(error.code);
			throw error;
		}
	}

	async route(request) {
		const url = new URL(request.url);
		const { method } = request;
		const path = url.pathname.slice("/api/".length).split("/");
		let body = {};
		if (method !== "GET") {
			const raw = await request.text();
			if (raw.length > MAX_BODY) throw new ApiError("INVALID_JSON");
			try {
				body = raw ? JSON.parse(raw) : {};
			} catch {
				throw new ApiError("INVALID_JSON");
			}
			if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ApiError("INVALID_JSON");
		}

		const token = /(?:^|;\s*)session=([0-9a-f]{64})/.exec(request.headers.get("Cookie") ?? "")?.[1];
		const session = token ? await sha256(token) : null;
		const secure = url.protocol === "https:";
		const ip = request.headers.get("CF-Connecting-IP") ?? "local";

		// Account routes hash passwords, so they are async and manage their own writes.
		switch (`${method} ${url.pathname.slice("/api/".length)}`) {
			case "GET state":
				return this.state(session);
			case "POST setup":
				return this.setup(body, ip, secure);
			case "POST login":
				return this.login(body, ip, secure);
			case "POST logout":
				if (session) this.run("DELETE FROM sessions WHERE token_hash = ?", session);
				return this.withCookie({ ok: true }, "", 0, secure);
			case "POST invite/check":
				return Response.json(publicUser(await this.invitedUser(body.token)));
			case "POST invite/accept":
				return this.acceptInvite(body, secure);
			case "POST password":
				return this.changePassword(this.currentUser(session), body, ip, secure);
			case "POST users":
				return this.createUser(this.admin(session), body);
		}
		if (method === "POST" && path[0] === "users" && path[2] === "invite" && path.length === 3) {
			this.admin(session);
			return this.reinvite(Number(path[1]));
		}

		// Everything below is synchronous: it runs start to finish with no other request in between,
		// and the transaction undoes every write if anything throws.
		return this.ctx.storage.transactionSync(() =>
			this.ledgerRoute(this.currentUser(session), method, path, body, url.searchParams),
		);
	}

	ledgerRoute(user, method, path, body, query) {
		const [resource, rawId, action, rawSub] = path;
		const id = Number(rawId);
		const shape = [method, resource, rawId && ":id", action, rawSub && ":sub"].filter(Boolean).join(" ");
		switch (shape) {
			case "GET users":
				return this.listUsers(user);
			case "GET activities":
				return this.listActivities(user);
			case "POST activities":
				return this.createActivity(user, body);
			case "GET activities :id":
				return Response.json(this.activityDetail(user, id));
			case "POST activities :id members":
				return this.addMember(user, id, body);
			case "DELETE activities :id members :sub":
				return this.removeMember(user, id, Number(rawSub));
			case "POST activities :id expenses":
				return this.submitExpense(user, id, body);
			case "POST activities :id payments":
				return this.registerPayment(user, id, body);
			case "GET expenses":
				return this.listExpenses(user, query);
			case "GET expenses.csv":
				return this.exportCsv(user, query);
			case "GET expenses :id":
				return this.expenseDetail(user, id);
			case "PUT expenses :id":
				return this.resubmitExpense(user, id, body);
			case "POST expenses :id approve":
				return this.reviewExpense(user, id, body, "approved");
			case "POST expenses :id reject":
				return this.reviewExpense(user, id, body, "rejected");
			case "POST payments :id confirm":
				return this.resolvePayment(user, id, "confirmed");
			case "POST payments :id decline":
				return this.resolvePayment(user, id, "declined");
			case "POST payments :id cancel":
				return this.resolvePayment(user, id, "cancelled");
			default:
				throw new ApiError("NOT_FOUND");
		}
	}

	// ---- Accounts ----

	findUser(session) {
		return session
			? this.one(
					"SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
					session,
					Date.now(),
				)
			: undefined;
	}

	currentUser(session) {
		const user = this.findUser(session);
		if (!user) throw new ApiError("UNAUTHENTICATED");
		return user;
	}

	admin(session) {
		return this.requireAdmin(this.currentUser(session));
	}

	requireAdmin(user) {
		if (user.role !== "admin") throw new ApiError("FORBIDDEN");
		return user;
	}

	hasAdmin() {
		return Boolean(this.one("SELECT 1 FROM users WHERE role = 'admin'"));
	}

	state(session) {
		const user = this.findUser(session);
		return Response.json({ setupNeeded: !this.hasAdmin(), user: user ? publicUser(user) : null });
	}

	withCookie(data, token, maxAgeMs, secure) {
		const cookie = `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeMs / 1000}${secure ? "; Secure" : ""}`;
		return Response.json(data, { headers: { "Set-Cookie": cookie } });
	}

	async startSession(user, secure) {
		const token = randomToken();
		const hash = await sha256(token);
		this.run("DELETE FROM sessions WHERE expires_at <= ?", Date.now());
		this.run("INSERT INTO sessions VALUES (?, ?, ?)", hash, user.id, Date.now() + SESSION_MS);
		return this.withCookie({ user: publicUser(user) }, token, SESSION_MS, secure);
	}

	// Counted before the slow hash, so parallel guesses cannot slip through.
	countAttempt(key) {
		const now = Date.now();
		this.run("DELETE FROM attempts WHERE reset_at <= ?", now);
		const { count } = this.one(
			"INSERT INTO attempts VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = count + 1 RETURNING count",
			key,
			now + ATTEMPT_WINDOW_MS,
		);
		if (count > MAX_ATTEMPTS) throw new ApiError("TOO_MANY_ATTEMPTS");
	}

	clearAttempts(key) {
		this.run("DELETE FROM attempts WHERE key = ?", key);
	}

	async setup(body, ip, secure) {
		if (this.hasAdmin()) throw new ApiError("SETUP_DONE");
		if (!this.env.SETUP_CODE) throw new ApiError("SETUP_UNAVAILABLE");
		this.countAttempt(`setup|${ip}`);
		if (typeof body.code !== "string" || !sameText(body.code.trim(), this.env.SETUP_CODE)) {
			throw new ApiError("BAD_SETUP_CODE");
		}
		const login = username(body.username);
		const name = text(body.name, 60, "INVALID_NAME");
		const salt = randomToken();
		const hash = await hashPassword(password(body.password), salt);
		if (this.hasAdmin()) throw new ApiError("SETUP_DONE");
		const id = this.insert(
			"INSERT INTO users (username, name, role, salt, password_hash, created_at) VALUES (?, ?, 'admin', ?, ?, ?)",
			login,
			name,
			salt,
			hash,
			Date.now(),
		);
		this.clearAttempts(`setup|${ip}`);
		return this.startSession({ id, username: login, name, role: "admin" }, secure);
	}

	async login(body, ip, secure) {
		const login = typeof body.username === "string" ? body.username.trim().slice(0, 64) : "";
		const secret = typeof body.password === "string" ? body.password.slice(0, 200) : "";
		const key = `login|${login.toLowerCase()}|${ip}`;
		this.countAttempt(key);
		const user = this.one("SELECT * FROM users WHERE username = ?", login);
		// Hash even when the account is missing, so timing does not reveal which usernames exist.
		const hash = await hashPassword(secret, user?.salt ?? "none");
		const current = user && this.one("SELECT password_hash FROM users WHERE id = ?", user.id).password_hash;
		if (!current || !sameText(hash, current)) throw new ApiError("BAD_LOGIN");
		this.clearAttempts(key);
		return this.startSession(user, secure);
	}

	async setPassword(userId, secret) {
		const salt = randomToken();
		const hash = await hashPassword(secret, salt);
		return () => {
			this.run("UPDATE users SET salt = ?, password_hash = ? WHERE id = ?", salt, hash, userId);
			this.run("DELETE FROM sessions WHERE user_id = ?", userId);
		};
	}

	async changePassword(user, body, ip, secure) {
		const next = password(body.next);
		const key = `password|${user.id}|${ip}`;
		this.countAttempt(key);
		const current = await hashPassword(String(body.current ?? "").slice(0, 200), user.salt);
		if (!sameText(current, user.password_hash)) throw new ApiError("WRONG_PASSWORD");
		this.clearAttempts(key);
		(await this.setPassword(user.id, next))();
		return this.startSession(user, secure);
	}

	async invitedUser(token) {
		const hash = await sha256(String(token ?? ""));
		const user = this.one(
			"SELECT u.* FROM invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ? AND i.expires_at > ?",
			hash,
			Date.now(),
		);
		if (!user) throw new ApiError("BAD_INVITE");
		return user;
	}

	async acceptInvite(body, secure) {
		const user = await this.invitedUser(body.token);
		const save = await this.setPassword(user.id, password(body.password));
		await this.invitedUser(body.token); // still unused after the slow hash
		this.run("DELETE FROM invites WHERE user_id = ?", user.id);
		save();
		return this.startSession(user, secure);
	}

	async createInvite(userId) {
		const token = randomToken();
		const hash = await sha256(token);
		this.run("DELETE FROM invites WHERE user_id = ?", userId);
		this.run("INSERT INTO invites VALUES (?, ?, ?)", hash, userId, Date.now() + INVITE_MS);
		return token;
	}

	async createUser(_admin, body) {
		const login = username(body.username);
		const name = text(body.name, 60, "INVALID_NAME");
		if (this.one("SELECT 1 FROM users WHERE username = ?", login)) throw new ApiError("USERNAME_TAKEN");
		const id = this.insert(
			"INSERT INTO users (username, name, role, created_at) VALUES (?, ?, 'member', ?)",
			login,
			name,
			Date.now(),
		);
		return Response.json({ user: { id, username: login, name, role: "member" }, invite: await this.createInvite(id) });
	}

	// Also the "forgot password" path: the old password and sessions stop working at once.
	async reinvite(userId) {
		const user = this.one("SELECT * FROM users WHERE id = ? AND role = 'member'", userId);
		if (!user) throw new ApiError("INVALID_MEMBER");
		this.run("UPDATE users SET salt = NULL, password_hash = NULL WHERE id = ?", userId);
		this.run("DELETE FROM sessions WHERE user_id = ?", userId);
		return Response.json({ user: publicUser(user), invite: await this.createInvite(userId) });
	}

	listUsers(user) {
		this.requireAdmin(user);
		const users = this.all("SELECT * FROM users ORDER BY id");
		return Response.json({ users: users.map((u) => ({ ...publicUser(u), active: Boolean(u.password_hash) })) });
	}

	// ---- Activities ----

	isMember(activityId, userId) {
		return Boolean(this.one("SELECT 1 FROM members WHERE activity_id = ? AND user_id = ?", activityId, userId));
	}

	// Same answer for "does not exist" and "not yours", so ids cannot be probed.
	openActivity(user, id) {
		const activity = Number.isSafeInteger(id) && this.one("SELECT * FROM activities WHERE id = ?", id);
		if (!activity || (user.role !== "admin" && !this.isMember(id, user.id))) throw new ApiError("FORBIDDEN");
		return activity;
	}

	requireMember(user, activityId) {
		this.openActivity(user, activityId);
		if (!this.isMember(activityId, user.id)) throw new ApiError("FORBIDDEN");
	}

	listActivities(user) {
		const activities = this.all(
			`SELECT a.id, a.name,
				(SELECT count(*) FROM members m WHERE m.activity_id = a.id) AS members,
				(SELECT count(*) FROM expenses e WHERE e.activity_id = a.id AND e.status = 'pending') AS pending,
				(SELECT coalesce(sum(amount), 0) FROM expenses e WHERE e.activity_id = a.id AND e.status = 'approved') AS total
			FROM activities a
			WHERE ? = 'admin' OR EXISTS (SELECT 1 FROM members m WHERE m.activity_id = a.id AND m.user_id = ?)
			ORDER BY a.id DESC`,
			user.role,
			user.id,
		);
		return Response.json({ activities: activities.map((a) => ({ ...a, total: formatCents(a.total) })) });
	}

	createActivity(user, body) {
		this.requireAdmin(user);
		const name = text(body.name, 60, "INVALID_NAME");
		const id = this.insert("INSERT INTO activities (name, created_at) VALUES (?, ?)", name, Date.now());
		this.log(user, id, "activity_created", { name });
		return Response.json({ id, name }, { status: 201 });
	}

	addMember(user, activityId, body) {
		this.requireAdmin(user);
		this.openActivity(user, activityId);
		const member =
			Number.isSafeInteger(body.userId) &&
			this.one("SELECT * FROM users WHERE id = ? AND role = 'member'", body.userId);
		if (!member) throw new ApiError("INVALID_MEMBER");
		if (!this.isMember(activityId, member.id)) {
			this.run("INSERT INTO members VALUES (?, ?)", activityId, member.id);
			this.log(user, activityId, "member_added", { name: member.name });
		}
		return Response.json(this.activityDetail(user, activityId));
	}

	removeMember(user, activityId, userId) {
		this.requireAdmin(user);
		this.openActivity(user, activityId);
		if (!this.isMember(activityId, userId)) throw new ApiError("INVALID_MEMBER");
		const used = this.one(
			`SELECT 1 FROM expenses e LEFT JOIN shares s ON s.expense_id = e.id
				WHERE e.activity_id = ?1 AND (e.payer_id = ?2 OR s.user_id = ?2)
			UNION SELECT 1 FROM payments WHERE activity_id = ?1 AND (from_id = ?2 OR to_id = ?2)`,
			activityId,
			userId,
		);
		if (used) throw new ApiError("MEMBER_IN_USE");
		const { name } = this.one("SELECT name FROM users WHERE id = ?", userId);
		this.run("DELETE FROM members WHERE activity_id = ? AND user_id = ?", activityId, userId);
		this.log(user, activityId, "member_removed", { name });
		return Response.json(this.activityDetail(user, activityId));
	}

	memberList(activityId) {
		return this.all(
			"SELECT u.id, u.name FROM members m JOIN users u ON u.id = m.user_id WHERE m.activity_id = ? ORDER BY u.id",
			activityId,
		);
	}

	balances(activityId) {
		const expenses = this.all(
			"SELECT id, payer_id AS payerId, amount FROM expenses WHERE activity_id = ? AND status = 'approved'",
			activityId,
		).map((e) => ({ ...e, shares: this.sharesOf(e.id) }));
		return computeBalances(
			this.memberList(activityId).map((m) => m.id),
			expenses,
			this.paymentsOf(activityId, "confirmed"),
		);
	}

	paymentsOf(activityId, status) {
		return this.all(
			"SELECT id, from_id AS fromId, to_id AS toId, amount FROM payments WHERE activity_id = ? AND status = ?",
			activityId,
			status,
		);
	}

	activityDetail(user, id) {
		const activity = this.openActivity(user, id);
		const members = this.memberList(id);
		const balances = this.balances(id);
		const pending = this.paymentsOf(id, "pending");
		const mine = balances.get(user.id);
		return {
			id,
			name: activity.name,
			members,
			total: formatCents([...balances.values()].reduce((sum, b) => sum + b.paid, 0)),
			balances: members.map((m) => {
				const b = balances.get(m.id);
				return {
					userId: m.id,
					paid: formatCents(b.paid),
					share: formatCents(b.share),
					sent: formatCents(b.sent),
					received: formatCents(b.received),
					net: formatCents(b.net),
				};
			}),
			transfers: suggestTransfers(balances).map((t) => ({ ...t, amount: formatCents(t.amount) })),
			// Who the signed-in member can pay now, and at most how much.
			payable: mine
				? members
						.map((m) => ({ userId: m.id, max: maxPayment(balances, user.id, m.id, pending) }))
						.filter((p) => p.max > 0)
						.map((p) => ({ ...p, max: formatCents(p.max) }))
				: [],
			payments: this.all(
				"SELECT id, from_id AS fromId, to_id AS toId, amount, status, created_at AS createdAt FROM payments WHERE activity_id = ? ORDER BY id DESC",
				id,
			).map((p) => ({ ...p, amount: formatCents(p.amount) })),
			events: this.eventList("e.activity_id = ?", id).reverse(),
		};
	}

	// ---- History ----

	log(actor, activityId, action, data, { expenseId = null, paymentId = null } = {}) {
		this.run(
			"INSERT INTO events (activity_id, expense_id, payment_id, actor_id, action, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			activityId,
			expenseId,
			paymentId,
			actor.id,
			action,
			JSON.stringify(data),
			Date.now(),
		);
	}

	eventList(where, ...args) {
		return this.all(
			`SELECT e.id, e.expense_id AS expenseId, e.payment_id AS paymentId, u.name AS actor, e.action, e.data,
				e.created_at AS createdAt
			FROM events e JOIN users u ON u.id = e.actor_id WHERE ${where} ORDER BY e.id`,
			...args,
		).map((e) => ({ ...e, data: JSON.parse(e.data) }));
	}

	// ---- Expenses ----

	sharesOf(expenseId) {
		return this.all(
			"SELECT s.user_id AS userId, u.name, s.amount FROM shares s JOIN users u ON u.id = s.user_id WHERE s.expense_id = ? ORDER BY s.user_id",
			expenseId,
		);
	}

	parseExpense(activityId, body) {
		if (!Object.hasOwn(CATEGORIES, String(body.category))) throw new ApiError("INVALID_CATEGORY");
		const input = {
			date: date(body.date),
			category: body.category,
			purpose: text(body.purpose, 200, "INVALID_PURPOSE"),
			amount: parseCents(body.amount),
			splitMode: body.splitMode === "custom" ? "custom" : "equal",
		};
		if (input.amount === null) throw new ApiError("INVALID_AMOUNT");
		if (!Array.isArray(body.shares) || body.shares.length === 0) throw new ApiError("NO_PARTICIPANTS");

		const ids = body.shares.map((s) => s?.userId);
		const members = new Set(this.memberList(activityId).map((m) => m.id));
		if (new Set(ids).size !== ids.length || ids.some((id) => !members.has(id))) {
			throw new ApiError("INVALID_PARTICIPANT");
		}
		if (input.splitMode === "equal") {
			const parts = splitCents(input.amount, ids.length);
			input.shares = ids.sort((a, b) => a - b).map((userId, i) => ({ userId, amount: parts[i] }));
		} else {
			input.shares = body.shares.map((s) => ({ userId: s.userId, amount: parseCents(s.amount) }));
			if (input.shares.some((s) => s.amount === null)) throw new ApiError("INVALID_SHARE");
			if (input.shares.reduce((sum, s) => sum + s.amount, 0) !== input.amount) throw new ApiError("SHARES_MISMATCH");
		}
		return input;
	}

	saveShares(expenseId, shares) {
		this.run("DELETE FROM shares WHERE expense_id = ?", expenseId);
		for (const s of shares) this.run("INSERT INTO shares VALUES (?, ?, ?)", expenseId, s.userId, s.amount);
	}

	// What was submitted each time stays readable even after the expense is edited.
	snapshot(expenseId, input) {
		return {
			date: input.date,
			category: input.category,
			purpose: input.purpose,
			amount: formatCents(input.amount),
			shares: this.sharesOf(expenseId).map((s) => ({ name: s.name, amount: formatCents(s.amount) })),
		};
	}

	submitExpense(user, activityId, body) {
		this.requireMember(user, activityId);
		const input = this.parseExpense(activityId, body);
		const expenseId = this.insert(
			`INSERT INTO expenses (activity_id, payer_id, date, category, purpose, amount, split_mode, status, version, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?)`,
			activityId,
			user.id, // always the signed-in member: nobody can claim for someone else
			input.date,
			input.category,
			input.purpose,
			input.amount,
			input.splitMode,
			Date.now(),
		);
		this.saveShares(expenseId, input.shares);
		this.log(user, activityId, "submitted", this.snapshot(expenseId, input), { expenseId });
		return this.expenseDetail(user, expenseId, 201);
	}

	openExpense(user, id) {
		const expense = Number.isSafeInteger(id) && this.one("SELECT * FROM expenses WHERE id = ?", id);
		if (!expense) throw new ApiError("FORBIDDEN");
		this.openActivity(user, expense.activity_id);
		return expense;
	}

	resubmitExpense(user, id, body) {
		const expense = this.openExpense(user, id);
		if (expense.payer_id !== user.id) throw new ApiError("FORBIDDEN");
		if (expense.status !== "rejected") throw new ApiError("NOT_EDITABLE");
		const input = this.parseExpense(expense.activity_id, body);
		this.run(
			`UPDATE expenses SET date = ?, category = ?, purpose = ?, amount = ?, split_mode = ?, status = 'pending',
				reject_reason = NULL, version = version + 1 WHERE id = ?`,
			input.date,
			input.category,
			input.purpose,
			input.amount,
			input.splitMode,
			id,
		);
		this.saveShares(id, input.shares);
		this.log(user, expense.activity_id, "resubmitted", this.snapshot(id, input), { expenseId: id });
		return this.expenseDetail(user, id);
	}

	reviewExpense(user, id, body, status) {
		this.requireAdmin(user);
		const expense = this.openExpense(user, id);
		// The version stops an admin from approving something other than what was on their screen.
		if (expense.status !== "pending" || expense.version !== body.version) throw new ApiError("NOT_PENDING");
		const reason = status === "rejected" ? text(body.reason, 500, "INVALID_REASON") : null;
		this.run("UPDATE expenses SET status = ?, reject_reason = ? WHERE id = ?", status, reason, id);
		this.log(user, expense.activity_id, status, reason ? { reason } : {}, { expenseId: id });
		return this.expenseDetail(user, id);
	}

	expenseView(e) {
		return {
			id: e.id,
			activityId: e.activity_id,
			activity: e.activity,
			payerId: e.payer_id,
			payer: e.payer,
			date: e.date,
			category: e.category,
			purpose: e.purpose,
			amount: formatCents(e.amount),
			splitMode: e.split_mode,
			status: e.status,
			rejectReason: e.reject_reason,
			version: e.version,
			shares: this.sharesOf(e.id).map((s) => ({ ...s, amount: formatCents(s.amount) })),
		};
	}

	queryExpenses(where, args) {
		return this.all(
			`SELECT e.*, a.name AS activity, u.name AS payer FROM expenses e
			JOIN activities a ON a.id = e.activity_id JOIN users u ON u.id = e.payer_id
			WHERE ${where.join(" AND ")} ORDER BY e.date DESC, e.id DESC`,
			...args,
		);
	}

	expenseDetail(user, id, httpStatus = 200) {
		this.openExpense(user, id);
		const [expense] = this.queryExpenses(["e.id = ?"], [id]);
		return Response.json(
			{ ...this.expenseView(expense), history: this.eventList("e.expense_id = ?", id) },
			{ status: httpStatus },
		);
	}

	// The page and the CSV both use this, so they always hold the same rows.
	filterExpenses(user, query) {
		const where = ["1 = 1"];
		const args = [];
		const add = (sql, value) => {
			where.push(sql);
			args.push(value);
		};
		if (query.get("activity")) {
			const id = Number(query.get("activity"));
			this.openActivity(user, id);
			add("e.activity_id = ?", id);
		} else if (user.role !== "admin") {
			add("e.activity_id IN (SELECT activity_id FROM members WHERE user_id = ?)", user.id);
		}
		if (query.get("from")) add("e.date >= ?", date(query.get("from")));
		if (query.get("to")) add("e.date <= ?", date(query.get("to")));
		if (query.get("category")) {
			if (!Object.hasOwn(CATEGORIES, query.get("category"))) throw new ApiError("INVALID_CATEGORY");
			add("e.category = ?", query.get("category"));
		}
		if (query.get("status")) {
			if (!Object.hasOwn(STATUSES, query.get("status"))) throw new ApiError("INVALID_STATUS");
			add("e.status = ?", query.get("status"));
		}
		return this.queryExpenses(where, args);
	}

	listExpenses(user, query) {
		const rows = this.filterExpenses(user, query);
		const approved = rows.filter((e) => e.status === "approved").reduce((sum, e) => sum + e.amount, 0);
		return Response.json({ expenses: rows.map((e) => this.expenseView(e)), approvedTotal: formatCents(approved) });
	}

	exportCsv(user, query) {
		const rows = this.filterExpenses(user, query).map((row) => {
			const e = this.expenseView(row);
			return [
				e.id,
				e.activity,
				e.date,
				CATEGORIES[e.category],
				e.purpose,
				e.payer,
				e.amount,
				e.shares.map((s) => `${s.name}: ${s.amount}`).join("; "),
				STATUSES[e.status],
				e.rejectReason,
			];
		});
		const header = [
			"编号 / Mã",
			"活动 / Hoạt động",
			"日期 / Ngày",
			"类别 / Loại",
			"用途 / Mục đích",
			"垫付人 / Người ứng",
			"金额 / Số tiền",
			"分摊 / Phần chịu",
			"状态 / Trạng thái",
			"驳回原因 / Lý do từ chối",
		];
		return new Response(toCsv([header, ...rows]), {
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": 'attachment; filename="expenses.csv"',
				"Cache-Control": "no-store",
			},
		});
	}

	// ---- Repayments: bookkeeping only, no money moves ----

	registerPayment(user, activityId, body) {
		this.requireMember(user, activityId);
		if (!Number.isSafeInteger(body.toId) || body.toId === user.id || !this.isMember(activityId, body.toId)) {
			throw new ApiError("INVALID_RECIPIENT");
		}
		const amount = parseCents(body.amount);
		if (amount === null) throw new ApiError("INVALID_AMOUNT");
		const pending = this.paymentsOf(activityId, "pending");
		if (amount > maxPayment(this.balances(activityId), user.id, body.toId, pending)) throw new ApiError("OVERPAYMENT");
		const paymentId = this.insert(
			"INSERT INTO payments (activity_id, from_id, to_id, amount, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
			activityId,
			user.id,
			body.toId,
			amount,
			Date.now(),
		);
		this.logPayment(user, activityId, paymentId, "payment_registered");
		return Response.json({ id: paymentId, activity: this.activityDetail(user, activityId) }, { status: 201 });
	}

	logPayment(user, activityId, paymentId, action) {
		const p = this.one(
			`SELECT p.amount, f.name AS sender, t.name AS recipient FROM payments p
			JOIN users f ON f.id = p.from_id JOIN users t ON t.id = p.to_id WHERE p.id = ?`,
			paymentId,
		);
		this.log(user, activityId, action, { from: p.sender, to: p.recipient, amount: formatCents(p.amount) }, { paymentId });
	}

	resolvePayment(user, id, status) {
		const payment = Number.isSafeInteger(id) && this.one("SELECT * FROM payments WHERE id = ?", id);
		if (!payment) throw new ApiError("FORBIDDEN");
		this.requireMember(user, payment.activity_id);
		const owner = status === "cancelled" ? payment.from_id : payment.to_id;
		if (owner !== user.id) throw new ApiError("FORBIDDEN");
		// Doing the same thing twice (double click, retry) succeeds without changing anything again.
		if (payment.status !== status) {
			if (payment.status !== "pending") throw new ApiError("PAYMENT_CLOSED");
			if (
				status === "confirmed" &&
				payment.amount > maxPayment(this.balances(payment.activity_id), payment.from_id, payment.to_id)
			) {
				throw new ApiError("OVERPAYMENT");
			}
			this.run("UPDATE payments SET status = ? WHERE id = ?", status, id);
			this.logPayment(user, payment.activity_id, id, `payment_${status}`);
		}
		return Response.json(this.activityDetail(user, payment.activity_id));
	}
}
