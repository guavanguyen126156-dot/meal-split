// ---- Small helpers ----

const $ = (id) => document.getElementById(id);

// Builds elements. Text always goes in as text nodes, never as HTML.
function h(tag, props = {}, ...children) {
	const el = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (value === undefined || value === null || value === false) continue;
		if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
		else if (key === "class") el.className = value;
		else if (key in el && key !== "list" && key !== "form") el[key] = value;
		else el.setAttribute(key, value);
	}
	el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
	return el;
}

let lang = localStorage.getItem("lang") ?? (navigator.language.startsWith("zh") ? "zh" : "vi");
const t = (zh, vi) => (lang === "zh" ? zh : vi);

class ApiFailure extends Error {
	constructor(error) {
		super(error[lang]);
		this.code = error.code;
	}
}

async function api(method, path, body) {
	let response;
	try {
		response = await fetch(`/api/${path}`, {
			method,
			headers: body ? { "Content-Type": "application/json" } : {},
			body: body && JSON.stringify(body),
		});
	} catch {
		throw new ApiFailure({ code: "OFFLINE", zh: "无法连接服务器，请重试", vi: "Không kết nối được máy chủ, vui lòng thử lại" });
	}
	const data = await response.json().catch(() => null);
	if (response.ok && data) return data;
	const error = data?.error ?? { code: "SERVER", zh: "服务器出错，请重试", vi: "Máy chủ gặp lỗi, vui lòng thử lại" };
	if (error.code === "UNAUTHENTICATED" && me) {
		me = null;
		render();
	}
	throw new ApiFailure(error);
}

let toastTimer;
function toast(message) {
	$("toast").textContent = message;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => ($("toast").textContent = ""), 3500);
}

// Runs an action with the button disabled, so a double click cannot send it twice.
async function busy(button, action, errorBox) {
	button.disabled = true;
	if (errorBox) errorBox.textContent = "";
	try {
		await action();
	} catch (error) {
		if (!(error instanceof ApiFailure)) throw error;
		if (errorBox) errorBox.textContent = error.message;
		else toast(error.message);
	} finally {
		button.disabled = false;
	}
}

const action = (label, run, cls) => h("button", { type: "button", class: cls, onclick: (e) => busy(e.currentTarget, run) }, label);

function form(fields, submitLabel, onSubmit, extra) {
	const error = h("p", { class: "error", role: "alert" });
	const submit = h("button", { type: "submit" }, submitLabel);
	return h(
		"form",
		{
			noValidate: true,
			onsubmit: (event) => {
				event.preventDefault();
				busy(submit, () => onSubmit(Object.fromEntries(new FormData(event.currentTarget))), error);
			},
		},
		fields,
		error,
		h("div", { class: "actions" }, extra, submit),
	);
}

const field = (label, props) => h("label", {}, label, h("input", { type: "text", autocomplete: "off", ...props }));

function select(label, name, options, value) {
	const el = h("select", { name }, options.map(([v, text]) => h("option", { value: v }, text)));
	el.value = value ?? options[0][0];
	return h("label", {}, label, el);
}

function openDialog(...content) {
	const dialog = $("dialog");
	dialog.replaceChildren(...content.filter(Boolean));
	if (!dialog.open) dialog.showModal();
	dialog.scrollTop = 0;
}
const closeDialog = () => $("dialog").close();
const closeButton = (label = t("关闭", "Đóng")) => h("button", { type: "button", class: "plain", onclick: closeDialog }, label);

const table = (head, rows) =>
	h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, head)), h("tbody", {}, rows)));
const th = (label, cls) => h("th", { class: cls }, label);
const td = (content, cls) => h("td", { class: cls }, content);

const money = (value) => (value.startsWith("-") ? `-¥${value.slice(1)}` : `¥${value}`);
const cents = (value) => {
	const m = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(value.trim());
	return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
};
const fromCents = (c) => `${Math.floor(c / 100)}.${String(c % 100).padStart(2, "0")}`;
const time = (ms) => new Date(ms).toLocaleString(lang === "zh" ? "zh-CN" : "vi-VN", { dateStyle: "short", timeStyle: "short" });
function today() {
	const d = new Date();
	return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const categories = () => [
	["meal", t("餐费", "Ăn uống")],
	["transport", t("车费", "Đi lại")],
	["lodging", t("住宿", "Chỗ ở")],
	["ticket", t("门票", "Vé")],
	["supplies", t("物资", "Vật dụng")],
	["other", t("其他", "Khác")],
];
const categoryName = (code) => categories().find(([c]) => c === code)[1];
const statuses = () => ({
	pending: t("待审批", "Chờ duyệt"),
	approved: t("已批准", "Đã duyệt"),
	rejected: t("已驳回", "Bị từ chối"),
});
const paymentStatuses = () => ({
	pending: t("待收款人确认", "Chờ người nhận xác nhận"),
	confirmed: t("已确认", "Đã xác nhận"),
	declined: t("收款人未收到", "Người nhận báo chưa nhận"),
	cancelled: t("已取消", "Đã hủy"),
});
const status = (code, names) => h("span", { class: `status ${code}` }, names[code]);

// ---- Signing in ----

let me = null;
let setupNeeded = false;
let inviteToken = null;

const passwordField = (label, name, autocomplete) => field(label, { type: "password", name, autocomplete });

function repeatOk(data) {
	if (data.password !== data.repeat) {
		throw new ApiFailure({ code: "REPEAT", zh: "两次输入的密码不一致", vi: "Hai lần nhập mật khẩu không giống nhau" });
	}
}

function signedIn({ user }) {
	me = user;
	setupNeeded = false;
	if (location.hash) location.hash = "";
	render();
}

const newPasswordFields = () => [
	passwordField(t("设置密码（至少 10 位）", "Đặt mật khẩu (ít nhất 10 ký tự)"), "password", "new-password"),
	passwordField(t("再次输入密码", "Nhập lại mật khẩu"), "repeat", "new-password"),
];

function setupView() {
	return [
		h("h1", {}, t("创建管理员", "Tạo quản trị viên")),
		h("div", { class: "card" },
			form(
				[
					passwordField(t("初始化码", "Mã khởi tạo"), "code", "off"),
					field(t("用户名", "Tên đăng nhập"), { name: "username", autocomplete: "username", autocapitalize: "none" }),
					field(t("显示名称", "Tên hiển thị"), { name: "name" }),
					...newPasswordFields(),
				],
				t("创建并登录", "Tạo và đăng nhập"),
				async (data) => {
					repeatOk(data);
					signedIn(await api("POST", "setup", data));
				},
			),
		),
	];
}

function loginView() {
	return [
		h("h1", {}, t("登录", "Đăng nhập")),
		h("div", { class: "card" },
			form(
				[
					field(t("用户名", "Tên đăng nhập"), { name: "username", autocomplete: "username", autocapitalize: "none" }),
					passwordField(t("密码", "Mật khẩu"), "password", "current-password"),
				],
				t("登录", "Đăng nhập"),
				async (data) => signedIn(await api("POST", "login", data)),
			),
		),
		h("p", { class: "muted" }, t("没有账号或忘记密码？请向管理员索取邀请链接。", "Chưa có tài khoản hoặc quên mật khẩu? Hãy xin link mời từ quản trị viên.")),
	];
}

async function inviteView() {
	const token = inviteToken;
	let user;
	try {
		user = await api("POST", "invite/check", { token });
	} catch (error) {
		inviteToken = null;
		return [h("p", { class: "error" }, error.message), h("a", { href: "/team" }, t("返回登录", "Về trang đăng nhập"))];
	}
	return [
		h("h1", {}, t(`${user.name}，请设置密码`, `${user.name}, hãy đặt mật khẩu`)),
		h("div", { class: "card" },
			h("p", {}, t("用户名：", "Tên đăng nhập: "), h("strong", {}, user.username)),
			form(newPasswordFields(), t("保存并登录", "Lưu và đăng nhập"), async (data) => {
				repeatOk(data);
				const result = await api("POST", "invite/accept", { token, password: data.password });
				inviteToken = null;
				signedIn(result);
			}),
		),
	];
}

function passwordDialog() {
	openDialog(
		h("h2", {}, t("修改密码", "Đổi mật khẩu")),
		form(
			[passwordField(t("当前密码", "Mật khẩu hiện tại"), "current", "current-password"), ...newPasswordFields()],
			t("保存", "Lưu"),
			async (data) => {
				repeatOk(data);
				await api("POST", "password", { current: data.current, next: data.password });
				closeDialog();
				toast(t("密码已修改，其他设备已退出", "Đã đổi mật khẩu, các thiết bị khác đã đăng xuất"));
			},
			closeButton(t("取消", "Hủy")),
		),
	);
}

// ---- Activities ----

async function activitiesView() {
	const { activities } = await api("GET", "activities");
	return [
		h("div", { class: "row spread" },
			h("h1", {}, t("活动", "Hoạt động")),
			me.role === "admin" && h("button", { type: "button", id: "new-activity", onclick: newActivityDialog }, t("新建活动", "Tạo hoạt động")),
		),
		activities.length
			? table(
					[th(t("活动", "Hoạt động")), th(t("成员", "Thành viên"), "num"), th(t("待审批", "Chờ duyệt"), "num"), th(t("已批准合计", "Tổng đã duyệt"), "num")],
					activities.map((a) =>
						h("tr", {},
							td(h("a", { href: `#activity/${a.id}` }, a.name)),
							td(String(a.members), "num"),
							td(String(a.pending), a.pending ? "num pending" : "num"),
							td(money(a.total), "num"),
						),
					),
				)
			: h("p", { class: "muted" },
					me.role === "admin"
						? t("还没有活动。先新建一个，再添加成员。", "Chưa có hoạt động nào. Hãy tạo một hoạt động rồi thêm thành viên.")
						: t("您还没有加入任何活动。请联系管理员添加。", "Bạn chưa tham gia hoạt động nào. Hãy nhờ quản trị viên thêm vào."),
				),
	];
}

function newActivityDialog() {
	openDialog(
		h("h2", {}, t("新建活动", "Tạo hoạt động")),
		form(
			[field(t("活动名称", "Tên hoạt động"), { name: "name", maxLength: 60 })],
			t("创建", "Tạo"),
			async (data) => {
				const { id } = await api("POST", "activities", data);
				closeDialog();
				location.hash = `activity/${id}/members`;
			},
			closeButton(t("取消", "Hủy")),
		),
	);
}

async function activityView(id, tab = "expenses") {
	const activity = await api("GET", `activities/${id}`);
	const tabs = [
		["expenses", t("费用", "Chi phí")],
		["settlement", t("结算", "Thanh toán")],
		["history", t("历史", "Lịch sử")],
		["members", t("成员", "Thành viên")],
	];
	const body = { expenses: expensesTab, settlement: settlementTab, history: historyTab, members: membersTab }[tab] ?? expensesTab;
	return [
		h("h1", {}, activity.name),
		h("nav", { class: "tabs" }, tabs.map(([key, label]) => h("a", { href: `#activity/${id}/${key}`, "aria-current": key === tab && "page" }, label))),
		await body(activity),
	];
}

const names = (activity) => new Map(activity.members.map((m) => [m.id, m.name]));

async function expensesTab(activity) {
	const { expenses, approvedTotal } = await api("GET", `expenses?activity=${activity.id}`);
	const canSubmit = activity.members.some((m) => m.id === me.id);
	return h("section", {},
		h("div", { class: "row spread" },
			h("p", {}, t("已批准合计：", "Tổng đã duyệt: "), h("strong", { id: "approved-total" }, money(approvedTotal))),
			canSubmit && h("button", { type: "button", id: "new-expense", onclick: () => expenseDialog(activity) }, t("提交费用", "Khai chi phí")),
		),
		expenses.length
			? expenseTable(expenses)
			: h("p", { class: "muted" }, t("还没有费用。", "Chưa có khoản chi nào.")),
	);
}

function expenseTable(expenses, withActivity = false) {
	return table(
		[
			th(t("日期", "Ngày")),
			withActivity && th(t("活动", "Hoạt động")),
			th(t("类别", "Loại")),
			th(t("用途", "Mục đích")),
			th(t("垫付人", "Người ứng")),
			th(t("金额", "Số tiền"), "num"),
			th(t("状态", "Trạng thái")),
		],
		expenses.map((e) =>
			h("tr", { "data-expense": e.id },
				td(e.date, "nowrap"),
				withActivity && td(e.activity),
				td(categoryName(e.category), "nowrap"),
				td([
					h("button", { type: "button", class: "link", onclick: () => showExpense(e.id).catch((x) => toast(x.message)) }, e.purpose),
					e.rejectReason && h("div", { class: "rejected" }, t("原因：", "Lý do: "), e.rejectReason),
				]),
				td(e.payer),
				td(money(e.amount), "num"),
				td(status(e.status, statuses())),
			),
		),
	);
}

const sharesText = (shares) => shares.map((s) => `${s.name} ${money(s.amount)}`).join(t("，", ", "));

async function showExpense(id) {
	const e = await api("GET", `expenses/${id}`);
	const refresh = async () => {
		await Promise.all([showExpense(id), render()]);
	};
	const buttons = [];
	if (me.role === "admin" && e.status === "pending") {
		buttons.push(
			h("button", { type: "button", id: "reject", class: "danger", onclick: () => rejectDialog(e) }, t("驳回", "Từ chối")),
			h("button", {
				type: "button",
				id: "approve",
				onclick: (event) =>
					busy(event.currentTarget, async () => {
						await api("POST", `expenses/${id}/approve`, { version: e.version });
						await refresh();
					}),
			}, t("批准", "Duyệt")),
		);
	}
	if (e.payerId === me.id && e.status === "rejected") {
		buttons.push(
			h("button", {
				type: "button",
				id: "edit",
				onclick: (event) => busy(event.currentTarget, async () => expenseDialog(await api("GET", `activities/${e.activityId}`), e)),
			}, t("修改重提", "Sửa và gửi lại")),
		);
	}
	const line = (label, value) => [h("dt", {}, label), h("dd", {}, value)];
	openDialog(
		h("h2", {}, e.purpose),
		h("dl", {},
			line(t("状态", "Trạng thái"), status(e.status, statuses())),
			e.rejectReason && line(t("驳回原因", "Lý do từ chối"), e.rejectReason),
			line(t("金额", "Số tiền"), money(e.amount)),
			line(t("垫付人", "Người ứng"), e.payer),
			line(t("日期", "Ngày"), e.date),
			line(t("类别", "Loại"), categoryName(e.category)),
			line(t("分摊", "Phần chịu"), sharesText(e.shares)),
		),
		h("h2", {}, t("审批历史", "Lịch sử duyệt")),
		eventList(e.history),
		h("div", { class: "actions" }, closeButton(), buttons),
	);
}

function rejectDialog(e) {
	openDialog(
		h("h2", {}, t("驳回：", "Từ chối: "), e.purpose),
		form(
			[h("label", {}, t("驳回原因", "Lý do từ chối"), h("textarea", { name: "reason", rows: 3, maxLength: 500 }))],
			t("确认驳回", "Xác nhận từ chối"),
			async (data) => {
				await api("POST", `expenses/${e.id}/reject`, { version: e.version, reason: data.reason });
				await Promise.all([showExpense(e.id), render()]);
			},
			closeButton(t("取消", "Hủy")),
		),
	);
}

function expenseDialog(activity, old) {
	const shareOf = new Map(old?.shares.map((s) => [s.userId, s.amount]));
	const people = activity.members.map((m) => {
		const check = h("input", { type: "checkbox", checked: old ? shareOf.has(m.id) : true, "data-user": m.id });
		const amount = h("input", {
			type: "text",
			inputMode: "decimal",
			"aria-label": t(`${m.name} 分摊金额`, `Phần của ${m.name}`),
			value: old?.splitMode === "custom" ? (shareOf.get(m.id) ?? "") : "",
			"data-share": m.id,
		});
		const preview = h("output");
		return { id: m.id, check, amount, preview, row: h("div", { class: "person" }, h("label", { class: "choice" }, check, m.name), amount, preview) };
	});
	const total = h("input", { type: "text", name: "amount", inputMode: "decimal", autocomplete: "off", placeholder: "0.00", value: old?.amount ?? "" });
	const mode = (value, label) =>
		h("label", { class: "choice" }, h("input", { type: "radio", name: "splitMode", value, checked: (old?.splitMode ?? "equal") === value }), label);
	const note = h("p", { class: "muted", id: "split-note" });

	const el = form(
		[
			field(t("日期", "Ngày"), { type: "date", name: "date", value: old?.date ?? today() }),
			select(t("类别", "Loại"), "category", categories(), old?.category),
			field(t("用途", "Mục đích"), { name: "purpose", maxLength: 200, value: old?.purpose ?? "" }),
			h("label", {}, t("您垫付的金额（元）", "Số tiền bạn đã ứng (tệ)"), total),
			h("fieldset", {},
				h("legend", {}, t("分摊方式", "Cách chia")),
				mode("equal", t("均分", "Chia đều")),
				mode("custom", t("指定每人金额", "Nhập phần từng người")),
			),
			h("fieldset", {}, h("legend", {}, t("分摊人", "Người chịu phí")), people.map((p) => p.row), note),
		],
		old ? t("重新提交", "Gửi lại") : t("提交审批", "Gửi duyệt"),
		async (data) => {
			const body = {
				...data,
				shares: people.filter((p) => p.check.checked).map((p) => ({ userId: p.id, amount: p.amount.value })),
			};
			if (old) await api("PUT", `expenses/${old.id}`, body);
			else await api("POST", `activities/${activity.id}/expenses`, body);
			closeDialog();
			toast(t("已提交，等待管理员审批", "Đã gửi, chờ quản trị viên duyệt"));
			await render();
		},
		closeButton(t("取消", "Hủy")),
	);

	// Only a preview: the server works out and checks the real amounts.
	function preview() {
		const custom = el.elements.splitMode.value === "custom";
		const chosen = people.filter((p) => p.check.checked);
		const sum = cents(total.value);
		for (const p of people) {
			p.amount.hidden = !custom || !p.check.checked;
			p.preview.hidden = custom && p.check.checked;
			p.preview.textContent = "";
		}
		note.textContent = "";
		note.className = "muted";
		if (!sum || !chosen.length) return;
		if (custom) {
			const parts = chosen.reduce((acc, p) => acc + (cents(p.amount.value) ?? 0), 0);
			note.textContent = t(`已分摊 ¥${fromCents(parts)} / ¥${fromCents(sum)}`, `Đã chia ¥${fromCents(parts)} / ¥${fromCents(sum)}`);
			if (parts !== sum) note.className = "rejected";
		} else {
			chosen.forEach((p, i) => {
				p.preview.textContent = `¥${fromCents(Math.floor(sum / chosen.length) + (i < sum % chosen.length ? 1 : 0))}`;
			});
		}
	}
	el.addEventListener("input", preview);
	openDialog(h("h2", {}, old ? t("修改重提", "Sửa và gửi lại") : t("提交费用", "Khai chi phí")), old && h("p", { class: "rejected" }, t("驳回原因：", "Lý do từ chối: "), old.rejectReason), el);
	preview();
}

// ---- Settlement ----

function settlementTab(activity) {
	const name = names(activity);
	const net = (value) => {
		if (value === "0.00") return money(value);
		return value.startsWith("-")
			? h("span", { class: "minus" }, t("应付 ", "Phải trả "), money(value.slice(1)))
			: h("span", { class: "plus" }, t("应收 ", "Được nhận "), money(value));
	};
	const update = (path) => async () => {
		await api("POST", path, {});
		await render();
	};
	return h("section", {},
		h("p", {}, t("已批准费用合计：", "Tổng chi phí đã duyệt: "), h("strong", { id: "total" }, money(activity.total))),
		table(
			[
				th(t("成员", "Thành viên")),
				th(t("当前余额", "Số dư hiện tại"), "num"),
				th(t("已垫付", "Đã ứng"), "num"),
				th(t("应分摊", "Phần phải chịu"), "num"),
				th(t("已还", "Đã trả"), "num"),
				th(t("已收", "Đã nhận"), "num"),
			],
			activity.balances.map((b) =>
				h("tr", { "data-balance": b.userId },
					td(name.get(b.userId)),
					td(net(b.net), "num"), // next to the name, so a phone shows it without scrolling
					td(money(b.paid), "num"),
					td(money(b.share), "num"),
					td(money(b.sent), "num"),
					td(money(b.received), "num"),
				),
			),
		),
		h("h2", {}, t("谁付给谁", "Ai trả cho ai")),
		activity.transfers.length
			? h("ul", { class: "lines card", id: "transfers" },
					activity.transfers.map((x) =>
						h("li", {}, h("strong", {}, name.get(x.fromId)), t(" 付给 ", " trả cho "), h("strong", {}, name.get(x.toId)), ` ${money(x.amount)}`),
					),
				)
			: h("p", { class: "muted", id: "transfers" }, t("已全部结清。", "Không còn ai nợ ai.")),
		activity.payable.length > 0 && [
			h("h2", {}, t("登记还款", "Ghi nhận đã trả")),
			h("div", { class: "card" },
				h("p", { class: "muted" }, t("仅记账，不会实际转账。收款人确认后才更新余额。", "Chỉ ghi sổ, không chuyển tiền thật. Số dư chỉ đổi khi người nhận xác nhận.")),
				paymentForm(activity, name),
			),
		],
		h("h2", {}, t("还款记录", "Các lần trả")),
		activity.payments.length
			? table(
					[th(t("时间", "Thời gian")), th(t("付款人", "Người trả")), th(t("收款人", "Người nhận")), th(t("金额", "Số tiền"), "num"), th(t("状态", "Trạng thái")), th("")],
					activity.payments.map((p) =>
						h("tr", { "data-payment": p.id },
							td(time(p.createdAt), "nowrap"),
							td(name.get(p.fromId)),
							td(name.get(p.toId)),
							td(money(p.amount), "num"),
							td(status(p.status, paymentStatuses())),
							td(
								p.status === "pending" &&
									h("div", { class: "row" },
										p.toId === me.id && [
											action(t("确认收到", "Xác nhận đã nhận"), update(`payments/${p.id}/confirm`), "confirm"),
											action(t("未收到", "Chưa nhận"), update(`payments/${p.id}/decline`), "danger"),
										],
										p.fromId === me.id && action(t("取消", "Hủy"), update(`payments/${p.id}/cancel`), "plain"),
									),
							),
						),
					),
				)
			: h("p", { class: "muted" }, t("还没有还款。", "Chưa có lần trả nào.")),
	);
}

function paymentForm(activity, name) {
	// Offer the suggested recipient first, with the suggested amount filled in.
	const suggested = activity.transfers.find((x) => x.fromId === me.id);
	const options = activity.payable.map((p) => [String(p.userId), t(`${name.get(p.userId)}（最多 ${money(p.max)}）`, `${name.get(p.userId)} (tối đa ${money(p.max)})`)]);
	const first = activity.payable.find((p) => p.userId === suggested?.toId) ?? activity.payable[0];
	const amount = field(t("金额（元）", "Số tiền (tệ)"), { name: "amount", inputMode: "decimal", value: first.max });
	const to = select(t("收款人", "Người nhận"), "toId", options, String(first.userId));
	to.addEventListener("change", (event) => {
		amount.querySelector("input").value = activity.payable.find((p) => String(p.userId) === event.target.value).max;
	});
	return form([to, amount], t("登记还款", "Ghi nhận đã trả"), async (data) => {
		await api("POST", `activities/${activity.id}/payments`, { toId: Number(data.toId), amount: data.amount });
		toast(t("已登记，等待收款人确认", "Đã ghi, chờ người nhận xác nhận"));
		await render();
	});
}

// ---- History ----

function describe(e) {
	const d = e.data;
	const flow = () => `${d.from} → ${d.to} ${money(d.amount)}`;
	const entries = {
		activity_created: [t("创建活动", "Tạo hoạt động"), d.name],
		member_added: [t("添加成员", "Thêm thành viên"), d.name],
		member_removed: [t("移除成员", "Xóa thành viên"), d.name],
		submitted: [t("提交费用", "Khai chi phí")],
		resubmitted: [t("修改后重新提交", "Sửa và gửi lại")],
		approved: [t("批准", "Duyệt")],
		rejected: [t("驳回", "Từ chối"), t("原因：", "Lý do: ") + d.reason],
		payment_registered: [t("登记还款", "Ghi nhận đã trả"), () => flow()],
		payment_confirmed: [t("确认收款", "Xác nhận đã nhận"), () => flow()],
		payment_declined: [t("报告未收到", "Báo chưa nhận"), () => flow()],
		payment_cancelled: [t("取消还款", "Hủy lần trả"), () => flow()],
	};
	const [title, detail] = entries[e.action];
	if (d.shares) return [title, `${d.date} · ${categoryName(d.category)} · ${d.purpose} · ${money(d.amount)}（${sharesText(d.shares)}）`];
	return [title, typeof detail === "function" ? detail() : detail];
}

function eventList(events, linkExpenses = false) {
	return h("ul", { class: "lines" },
		events.map((e) => {
			const [title, detail] = describe(e);
			return h("li", { "data-action": e.action },
				h("div", { class: "row spread" }, h("strong", {}, title), h("span", { class: "muted" }, `${e.actor} · ${time(e.createdAt)}`)),
				detail && h("p", {}, detail),
				linkExpenses && e.expenseId && h("p", {}, h("button", { type: "button", class: "link", onclick: () => showExpense(e.expenseId).catch((x) => toast(x.message)) }, t("查看费用", "Xem khoản chi"), ` #${e.expenseId}`)),
			);
		}),
	);
}

const historyTab = (activity) => h("div", { class: "card" }, eventList(activity.events, true));

// ---- Members ----

async function membersTab(activity) {
	const isAdmin = me.role === "admin";
	const others = isAdmin
		? (await api("GET", "users")).users.filter((u) => u.role === "member" && !activity.members.some((m) => m.id === u.id))
		: [];
	return h("section", {},
		activity.members.length
			? h("ul", { class: "lines card" },
					activity.members.map((m) =>
						h("li", { class: "row spread" }, m.name,
							isAdmin && action(t("移除", "Xóa"), async () => {
								await api("DELETE", `activities/${activity.id}/members/${m.id}`);
								await render();
							}, "plain"),
						),
					),
				)
			: h("p", { class: "muted" }, t("还没有成员。", "Chưa có thành viên.")),
		isAdmin && h("h2", {}, t("添加成员", "Thêm thành viên")),
		isAdmin &&
			(others.length
				? h("div", { class: "card" },
						form([select(t("账号", "Tài khoản"), "userId", others.map((u) => [String(u.id), `${u.name} (${u.username})`]))], t("添加", "Thêm"), async (data) => {
							await api("POST", `activities/${activity.id}/members`, { userId: Number(data.userId) });
							await render();
						}),
					)
				: h("p", {}, t("没有可添加的账号。", "Không còn tài khoản nào để thêm. "), h("a", { href: "#users" }, t("创建账号", "Tạo tài khoản")))),
	);
}

// ---- Accounts (admin) ----

function inviteDialog({ user, invite }) {
	const link = `${location.origin}/team#invite=${invite}`;
	openDialog(
		h("h2", {}, t(`${user.name} 的邀请链接`, `Link mời của ${user.name}`)),
		h("p", {}, t("请私下发给本人。链接 7 天内有效，只能使用一次，关闭后不再显示。", "Hãy gửi riêng cho người này. Link có hiệu lực 7 ngày, dùng một lần và không hiện lại sau khi đóng.")),
		h("p", { class: "invite" }, link),
		h("div", { class: "actions" }, closeButton(), action(t("复制链接", "Sao chép link"), async () => {
			await navigator.clipboard.writeText(link);
			toast(t("已复制", "Đã sao chép"));
		})),
	);
}

async function usersView() {
	const { users } = await api("GET", "users");
	return [
		h("div", { class: "row spread" },
			h("h1", {}, t("账号", "Tài khoản")),
			h("button", {
				type: "button",
				id: "new-user",
				onclick: () =>
					openDialog(
						h("h2", {}, t("新建成员账号", "Tạo tài khoản thành viên")),
						form(
							[
								field(t("用户名", "Tên đăng nhập"), { name: "username", autocapitalize: "none", maxLength: 32 }),
								field(t("显示名称", "Tên hiển thị"), { name: "name", maxLength: 60 }),
							],
							t("创建", "Tạo"),
							async (data) => {
								inviteDialog(await api("POST", "users", data));
								await render();
							},
							closeButton(t("取消", "Hủy")),
						),
					),
			}, t("新建账号", "Tạo tài khoản")),
		),
		table(
			[th(t("名称", "Tên")), th(t("用户名", "Tên đăng nhập")), th(t("状态", "Trạng thái")), th("")],
			users.map((u) =>
				h("tr", {},
					td(u.name),
					td(u.username),
					td(u.role === "admin" ? t("管理员", "Quản trị viên") : u.active ? t("已启用", "Đang dùng") : t("等待设置密码", "Chờ đặt mật khẩu")),
					td(u.role === "member" && h("button", { type: "button", class: "plain", onclick: () => (u.active ? resetDialog(u) : reinvite(u).catch((x) => toast(x.message))) }, u.active ? t("重置密码", "Đặt lại mật khẩu") : t("新邀请链接", "Link mời mới"))),
				),
			),
		),
	];
}

async function reinvite(u) {
	inviteDialog(await api("POST", `users/${u.id}/invite`, {}));
	await render();
}

function resetDialog(u) {
	openDialog(
		h("h2", {}, t(`重置 ${u.name} 的密码？`, `Đặt lại mật khẩu của ${u.name}?`)),
		h("p", {}, t("旧密码立即失效，所有设备会退出登录。账目不受影响。", "Mật khẩu cũ mất hiệu lực ngay và mọi thiết bị sẽ bị đăng xuất. Sổ sách không thay đổi.")),
		h("div", { class: "actions" }, closeButton(t("取消", "Hủy")), action(t("重置并生成链接", "Đặt lại và tạo link"), () => reinvite(u), "danger")),
	);
}

// ---- Reports ----

let filters = { activity: "", category: "", status: "", from: "", to: "" };

async function reportsView() {
	const { activities } = await api("GET", "activities");
	const results = h("div");
	const all = t("全部", "Tất cả");
	const bar = h("form", { class: "filters card", onsubmit: (e) => e.preventDefault() },
		select(t("活动", "Hoạt động"), "activity", [["", all], ...activities.map((a) => [String(a.id), a.name])], filters.activity),
		select(t("类别", "Loại"), "category", [["", all], ...categories()], filters.category),
		select(t("状态", "Trạng thái"), "status", [["", all], ...Object.entries(statuses())], filters.status),
		field(t("开始日期", "Từ ngày"), { type: "date", name: "from", value: filters.from }),
		field(t("结束日期", "Đến ngày"), { type: "date", name: "to", value: filters.to }),
	);
	let latest = 0;
	async function load() {
		const mine = ++latest;
		filters = Object.fromEntries(new FormData(bar));
		const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
		try {
			const { expenses, approvedTotal } = await api("GET", `expenses?${query}`);
			if (mine !== latest) return; // a newer filter is already loading
			results.replaceChildren(
				h("div", { class: "row spread" },
					h("p", { id: "report-summary" }, t(`${expenses.length} 笔，已批准合计 `, `${expenses.length} khoản, tổng đã duyệt `), h("strong", {}, money(approvedTotal))),
					h("a", { class: "button plain", id: "export", href: `/api/expenses.csv?${query}`, download: "expenses.csv" }, t("导出 CSV", "Xuất CSV")),
				),
				expenses.length ? expenseTable(expenses, true) : h("p", { class: "muted" }, t("没有符合条件的费用。", "Không có khoản chi nào khớp.")),
			);
		} catch (error) {
			if (mine === latest) results.replaceChildren(h("p", { class: "error" }, error.message));
		}
	}
	bar.addEventListener("change", load);
	await load();
	return [h("h1", {}, t("报表", "Báo cáo")), bar, results];
}

// ---- Page frame and routing ----

function header(route) {
	const link = (hash, label, active) => h("a", { href: `#${hash}`, "aria-current": active && "page" }, label);
	const switchLang = h("button", {
		type: "button",
		class: "link",
		id: "lang",
		onclick: () => {
			lang = lang === "zh" ? "vi" : "zh";
			localStorage.setItem("lang", lang);
			render();
		},
	}, lang === "zh" ? "Tiếng Việt" : "中文");
	$("top").replaceChildren(
		h("div", { class: "bar" },
			h("strong", {}, t("团队费用", "Chi phí nhóm")),
			h("nav", {},
				me && [
					link("", t("活动", "Hoạt động"), route === "" || route === "activity"),
					link("reports", t("报表", "Báo cáo"), route === "reports"),
					me.role === "admin" && link("users", t("账号", "Tài khoản"), route === "users"),
				],
				h("a", { href: "/" }, t("快速分摊", "Chia nhanh")),
			),
			h("span", { class: "who row" },
				me && [
					h("span", { id: "who" }, me.role === "admin" ? `${me.name} (${t("管理员", "Quản trị viên")})` : me.name),
					h("button", { type: "button", class: "link", onclick: passwordDialog }, t("修改密码", "Đổi mật khẩu")),
					h("button", {
						type: "button",
						class: "link",
						id: "logout",
						onclick: (e) =>
							busy(e.currentTarget, async () => {
								await api("POST", "logout", {});
								me = null;
								filters = { activity: "", category: "", status: "", from: "", to: "" };
								location.hash = "";
								await render();
							}),
					}, t("退出", "Đăng xuất")),
				],
				switchLang,
			),
		),
	);
}

let renderCount = 0;
async function render() {
	const mine = ++renderCount;
	const [route, id, tab] = location.hash.slice(1).split("/");
	document.documentElement.lang = lang === "zh" ? "zh-CN" : "vi";
	document.title = t("团队费用", "Chi phí nhóm");
	header(route);
	const signedOut = !me || inviteToken;
	let content;
	try {
		if (inviteToken) content = await inviteView();
		else if (!me) content = setupNeeded ? setupView() : loginView();
		else if (route === "activity") content = await activityView(Number(id), tab);
		else if (route === "reports") content = await reportsView();
		else if (route === "users" && me.role === "admin") content = await usersView();
		else content = await activitiesView();
	} catch (error) {
		if (!(error instanceof ApiFailure)) throw error;
		content = [h("p", { class: "error", role: "alert" }, error.message)];
	}
	if (mine !== renderCount) return; // the user has already moved on
	$("view").className = signedOut ? "narrow" : "";
	$("view").replaceChildren(...content);
}

// Take the invite out of the address bar so it does not stay in the history.
function takeInvite() {
	const match = /^#invite=([0-9a-f]{64})$/.exec(location.hash);
	if (!match) return;
	inviteToken = match[1];
	history.replaceState(null, "", "/team");
}

window.addEventListener("hashchange", () => {
	takeInvite();
	if ($("dialog").open) closeDialog();
	render();
});

takeInvite();
try {
	({ user: me, setupNeeded } = await api("GET", "state"));
	await render();
} catch (error) {
	header("");
	$("view").replaceChildren(h("p", { class: "error" }, error.message));
}
