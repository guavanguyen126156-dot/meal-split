// code: [HTTP status, Chinese, Vietnamese]
const ERRORS = {
	INVALID_JSON: [400, "请求格式不正确", "Dữ liệu gửi lên không hợp lệ"],
	NOT_FOUND: [404, "接口不存在", "Không tìm thấy API"],
	BAD_ORIGIN: [403, "请求来源不允许", "Nguồn yêu cầu không được phép"],
	UNAUTHENTICATED: [401, "请先登录", "Vui lòng đăng nhập"],
	FORBIDDEN: [403, "没有权限", "Bạn không có quyền"],
	BAD_LOGIN: [401, "用户名或密码错误", "Sai tên đăng nhập hoặc mật khẩu"],
	TOO_MANY_ATTEMPTS: [429, "尝试次数过多，请 15 分钟后再试", "Thử quá nhiều lần, vui lòng đợi 15 phút"],
	SETUP_DONE: [409, "管理员已创建", "Quản trị viên đã được tạo"],
	SETUP_UNAVAILABLE: [503, "服务器尚未配置初始化码", "Máy chủ chưa có mã khởi tạo"],
	BAD_SETUP_CODE: [403, "初始化码错误", "Sai mã khởi tạo"],
	BAD_INVITE: [410, "邀请链接无效或已过期", "Link mời không hợp lệ hoặc đã hết hạn"],
	INVALID_USERNAME: [400, "用户名须为 2–32 位字母、数字、点、横线或下划线", "Tên đăng nhập gồm 2–32 chữ không dấu, số, dấu chấm, gạch ngang hoặc gạch dưới"],
	INVALID_NAME: [400, "名称须为 1–60 个字符", "Tên phải có 1–60 ký tự"],
	INVALID_PASSWORD: [400, "密码须为 10–200 个字符", "Mật khẩu phải có 10–200 ký tự"],
	WRONG_PASSWORD: [403, "当前密码错误", "Mật khẩu hiện tại không đúng"],
	USERNAME_TAKEN: [409, "用户名已存在", "Tên đăng nhập đã tồn tại"],
	INVALID_MEMBER: [400, "只能添加普通成员", "Chỉ thêm được tài khoản thành viên"],
	MEMBER_IN_USE: [409, "该成员已有账目，不能移除", "Thành viên này đã có trong sổ, không thể xóa"],
	INVALID_DATE: [400, "日期不正确", "Ngày không hợp lệ"],
	INVALID_CATEGORY: [400, "类别不正确", "Loại chi phí không hợp lệ"],
	INVALID_STATUS: [400, "状态不正确", "Trạng thái không hợp lệ"],
	INVALID_PURPOSE: [400, "用途须为 1–200 个字符", "Mục đích phải có 1–200 ký tự"],
	INVALID_AMOUNT: [400, "金额必须大于 0，最多两位小数，且不超过 10 亿", "Số tiền phải lớn hơn 0, tối đa 2 chữ số thập phân và không quá 1 tỷ"],
	NO_PARTICIPANTS: [400, "至少选择一位分摊人", "Phải chọn ít nhất một người chịu phí"],
	INVALID_PARTICIPANT: [400, "分摊人必须是活动成员且不能重复", "Người chịu phí phải là thành viên và không được trùng"],
	INVALID_SHARE: [400, "每人分摊金额必须大于 0，最多两位小数", "Phần của mỗi người phải lớn hơn 0, tối đa 2 chữ số thập phân"],
	SHARES_MISMATCH: [400, "分摊合计与总金额不符", "Tổng các phần không khớp với số tiền"],
	INVALID_REASON: [400, "请填写驳回原因（最多 500 字）", "Phải ghi lý do từ chối (tối đa 500 ký tự)"],
	NOT_PENDING: [409, "该费用已处理或已更新，请刷新", "Khoản này đã được xử lý hoặc đã thay đổi, hãy tải lại"],
	NOT_EDITABLE: [409, "只有被驳回的费用可以修改重提", "Chỉ khoản bị từ chối mới được sửa và gửi lại"],
	INVALID_RECIPIENT: [400, "收款人不正确", "Người nhận không hợp lệ"],
	OVERPAYMENT: [409, "还款超过当前可还金额", "Số tiền trả vượt quá số còn nợ"],
	PAYMENT_CLOSED: [409, "该还款已处理", "Khoản trả này đã được xử lý"],
};

export class ApiError extends Error {
	constructor(code) {
		super(code);
		this.code = code;
	}
}

export function errorResponse(code) {
	const [status, zh, vi] = ERRORS[code];
	return Response.json({ error: { code, zh, vi } }, { status });
}
