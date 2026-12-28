import type { AdmissionErrorCode, IdentityErrorCode, LinkErrorCode } from "../protocol";
import type { ActionCallStatus } from "../actions/action-runner";

export interface Strings {
  title: string;
  greeting: string;
  greetingBody: string;
  placeholder: string;
  send: string;
  stop: string;
  newChat: string;
  close: string;
  open: string;
  thinking: string;
  thoughtFor: (s: number) => string;
  reasoning: string;
  toolRunning: string;
  toolDone: string;
  toolError: string;
  args: string;
  result: string;
  online: string;
  /** Header status while the backend config is loading, and the retry button while it retries. */
  connecting: string;
  /** Header status and panel title when the backend config could not be loaded. */
  unavailable: string;
  unavailableBody: string;
  retry: string;
  poweredBy: string;
  /** Call to action shown after the badge when the embed asks for one (`brandingCta`). */
  brandingCta: { remix: string; try: string };
  conversationBusy: string;
  resultBusy: string;
  errorGeneric: string;
  stopped: string;
  actionStatus: Record<ActionCallStatus | "cancelled", string>;
  actionFallback: string;
  domTarget: string;
  domText: string;
  domActionLabels: Record<string, string>;
  confirmTitle: string;
  confirmChange: string;
  confirmRisk: string;
  confirmDetails: string;
  confirmActionFallback: string;
  confirmDestructive: string;
  allow: string;
  deny: string;
  actionLimit: (n: number) => string;
  /** Shown for the typed identity errors of a signed-in chat. */
  identityErrors: Record<IdentityErrorCode, string>;
  /** Shown when the gateway refuses a message (policy, rate limit, reserved challenge). */
  admissionErrors: Record<AdmissionErrorCode, string>;
  /** Visible countdown while sending is paused after a rate limit. */
  cooldown: (seconds: number) => string;
  /** Announced (aria-live) when the pause starts and when it ends. */
  cooldownStart: (seconds: number) => string;
  cooldownOver: string;
  /** Shown when starting a link fails for a reason other than an identity error. */
  linkErrors: Record<LinkErrorCode, string>;
  linkIntro: string;
  linkContinueOn: (channel: string) => string;
  linkExpires: (minutes: number) => string;
  linkNoTargets: string;
  jobAccess: string;
  jobAccessOpened: string;
  jobAccessUnavailable: string;
  jobAccessPopupBlocked: string;
  jobAccessPopupClosed: string;
  memberLink: string;
  memberLinkInstructions: string;
  memberLinkCode: string;
  memberLinkSubmit: string;
  memberLinkCancel: string;
  memberLinkSuccess: string;
  memberLinkError: string;
  memberLinkSignIn: string;
  memberLinkPrivate: string;
  /** The one test message the widget sends when the control plane checks the install (`?dewee_check=`). */
  installCheck: string;
  pageShare: string;
  pageChanged: string;
  pageUnavailable: string;
  credential: { open: string; cancel: string; continue: string; unavailable: string; intro: string; required: string; optional: string; expires: string; status: Record<"pending" | "applying" | "resolved" | "cancelled" | "expired" | "failed", string> };
  /** Human takeover: the button, the status line (also announced), and the label of a staff reply. */
  handoff: {
    request: string;
    requesting: string;
    waiting: string;
    active: string;
    unattended: string;
    returned: string;
    held: string;
    failed: string;
    limited: string;
    unavailable: string;
    staff: string;
  };
  /**
   * Business requests ("call me back") and their receipts. A receipt's state is the business's, never
   * the conversation's: `received`, `inProgress` and `waiting` never read as done.
   */
  workRequests: {
    /** The entry button. */
    entry: string;
    /** Next to the entry when nobody would answer now. */
    offHours: string;
    intro: string;
    method: string;
    methods: Record<"phone" | "zalo" | "email", string>;
    contact: Record<"phone" | "zalo" | "email", string>;
    purpose: string;
    /** The consent checkbox; names what the contact is for. */
    consent: (title: string) => string;
    submit: string;
    cancel: string;
    close: string;
    errors: Record<"contact_method" | "contact_value_phone" | "contact_value_email" | "purpose" | "consent", string>;
    sending: string;
    checking: string;
    unconfirmed: string;
    /** The outcome is unknown and checking it failed too: only "check again" is offered. */
    unchecked: string;
    /** The visitor must sign in again; the request is kept. */
    signIn: string;
    /** The form could not open (no visitor session). */
    openFailed: string;
    checkAgain: string;
    sendAgain: string;
    failed: string;
    invalid: string;
    unavailable: string;
    limited: string;
    conflict: string;
    /** Announced once the server stored the request. */
    recorded: (code: string) => string;
    receipts: string;
    due: string;
    /** The due time in the business's own time zone, when it differs from the visitor's. */
    dueLocal: (time: string, zone: string) => string;
    contactHint: string;
    note: string;
    states: Record<"received" | "in_progress" | "waiting" | "resolved" | "cancelled" | "updated", string>;
    /** Announced when a receipt's state changed. */
    changed: (code: string, state: string) => string;
  };
}

const en: Strings = {
  title: "Assistant",
  greeting: "Hi there 👋",
  greetingBody: "Ask me anything. I can look things up and use tools to help you.",
  placeholder: "Type a message…",
  send: "Send",
  stop: "Stop",
  newChat: "New conversation",
  close: "Close chat",
  open: "Open chat",
  thinking: "Thinking…",
  thoughtFor: (s) => `Thought for ${s}s`,
  reasoning: "Reasoning",
  toolRunning: "running",
  toolDone: "done",
  toolError: "error",
  args: "Arguments",
  result: "Result",
  online: "Online",
  connecting: "Connecting…",
  unavailable: "Chat is unavailable",
  unavailableBody: "We could not connect right now. Please try again in a moment.",
  retry: "Try again",
  poweredBy: "Powered by",
  brandingCta: { remix: "Remix this workflow", try: "Try it yourself" },
  conversationBusy: "Dewee is finishing the previous reply. Please send this message again in a moment.",
  resultBusy: "Dewee is still busy. Check the action above before asking to continue.",
  errorGeneric: "Something went wrong. Please try again.",
  stopped: "Stopped.",
  actionStatus: { pending: "Waiting", "awaiting-confirmation": "Needs approval", running: "In progress", done: "Done", denied: "Declined", cancelled: "Cancelled", error: "Failed", unknown: "Not confirmed" },
  actionFallback: "Page action",
  domTarget: "On this page",
  domText: "New text",
  domActionLabels: { "page.snapshot": "View page", "page.scroll": "Scroll page", "page.click": "Click on page", "page.fill": "Fill in field" },
  confirmTitle: "Allow this action?",
  confirmChange: "Change",
  confirmRisk: "Hard to undo",
  confirmDetails: "Technical details",
  confirmActionFallback: "Review this action",
  confirmDestructive: "This can't be undone.",
  allow: "Allow",
  deny: "Cancel",
  actionLimit: (n) => `Stopped after ${n} automatic action rounds. Send a message to continue.`,
  identityErrors: {
    IDENTITY_REQUIRED: "Please sign in to chat.",
    IDENTITY_LINK_REQUIRED: "Link your chat account to continue.",
    IDENTITY_CONFLICT: "This chat account is already linked to another user. Unlink it there first.",
    LINK_EXPIRED: "Your session expired. Send your message again.",
    LINK_REVOKED: "Your access has ended. Sign in again to continue.",
    PERMISSION_DENIED: "You don't have access to this.",
    SOURCE_UNAVAILABLE: "We couldn't check your sign-in right now. Please try again shortly.",
  },
  admissionErrors: {
    POLICY_DENIED: "This message can't be sent. Try shortening or rephrasing it.",
    RATE_LIMITED: "You're sending messages too quickly.",
    CHALLENGE_REQUIRED: "Extra verification is needed. Please try again later.",
  },
  cooldown: (s) => `You can send again in ${s}s`,
  cooldownStart: (s) => `Sending is paused. You can send again in ${s} second${s === 1 ? "" : "s"}.`,
  cooldownOver: "You can send messages again.",
  linkErrors: {
    idempotency_key_reused: "This link request was already used. Please try again.",
    link_in_progress: "A link is already in progress. Use the code you got, or wait for it to expire.",
    linking_unavailable: "Linking is not available right now. Please try again later.",
  },
  linkIntro: "Send this code in a direct message from the chat account you want to link:",
  linkContinueOn: (channel) => `Continue on ${channel}`,
  linkExpires: (m) => `The code expires in ${m} min.`,
  linkNoTargets: "No chat app is set up for linking yet.",
  jobAccess: "Job access",
  memberLink: "Link workspace account",
  memberLinkInstructions: "In your workspace, open My linked accounts and start linking. Enter the code here, then return there to confirm.",
  memberLinkCode: "Verification code",
  memberLinkSubmit: "Verify code",
  memberLinkCancel: "Cancel",
  memberLinkSuccess: "Code verified. Return to My linked accounts in your workspace to confirm.",
  memberLinkError: "The code could not be verified. Check it or start again in your workspace.",
  memberLinkSignIn: "Sign in to this website, then choose Link workspace account again.",
  memberLinkPrivate: "Enter your verification code only in the Link workspace account form, not in chat or shared page content.",
  installCheck: "Install check: please reply to confirm this chat works.",
  jobAccessOpened: "Job access opened in a new window. Review and confirm any permissions there.",
  jobAccessUnavailable: "Job access could not be opened. Sign in again or retry.",
  jobAccessPopupBlocked: "Allow popups for this site, then choose Job access again.",
  jobAccessPopupClosed: "The window was closed. Choose Job access again to retry.",
  pageShare: "Share this page with the assistant for this message",
  pageChanged: "The page changed. Review it and choose to share again before sending.",
  pageUnavailable: "Page details are unavailable. You can send without them.",
  credential: { open: "Open secure form", cancel: "Cancel request", continue: "Continue conversation", unavailable: "Could not open or update the request. Please try again.", intro: "Enter credentials only on the authenticated Dewee form.", required: "required", optional: "optional", expires: "Expires", status: { pending: "Waiting for you", applying: "Processing", resolved: "Completed", cancelled: "Cancelled", expired: "Expired", failed: "Failed" } },
  handoff: {
    request: "Talk to a person",
    requesting: "Contacting support staff…",
    waiting: "Waiting for a support staff member to join…",
    active: "You're chatting with support staff.",
    unattended: "No one is available right now. The assistant will keep helping you.",
    returned: "The assistant is back in the conversation.",
    held: "Message sent. Support staff will see it.",
    failed: "We couldn't reach support staff. Please try again.",
    limited: "You've asked several times already. Please wait a few minutes and try again.",
    unavailable: "Talking to a person isn't available right now.",
    staff: "Support staff",
  },
  workRequests: {
    entry: "Request a callback",
    offHours: "No one is available right now. You can ask us to call you back.",
    intro: "Leave your details and we'll contact you. You can keep chatting either way.",
    method: "How should we contact you?",
    methods: { phone: "Phone", zalo: "Zalo", email: "Email" },
    contact: { phone: "Phone number", zalo: "Zalo number", email: "Email address" },
    purpose: "What is it about?",
    consent: (title) => `I agree to be contacted at these details only for this request (${title}).`,
    submit: "Send request",
    cancel: "Cancel",
    close: "Close",
    errors: {
      contact_method: "Choose how we should contact you.",
      contact_value_phone: "Enter a phone number with 6 to 15 digits.",
      contact_value_email: "Enter a valid email address.",
      purpose: "Tell us briefly what it is about (up to 500 characters).",
      consent: "Tick the box to let us contact you for this request.",
    },
    sending: "Sending your request…",
    checking: "Checking whether your request was received…",
    unconfirmed: "We couldn't confirm that your request was received. Check again, or send it again: it won't be sent twice.",
    unchecked: "We couldn't confirm yet that your request was received. Check again in a moment.",
    signIn: "Please sign in again to send this request. What you entered is not sent until then.",
    openFailed: "The form couldn't open. Please try again.",
    checkAgain: "Check again",
    sendAgain: "Send again",
    failed: "Your request wasn't sent. Please try again.",
    invalid: "Your request wasn't sent. Check the details and try again.",
    unavailable: "This request can't be sent here right now.",
    limited: "You've sent several requests already. Please wait a while and try again.",
    conflict: "A request was already sent with other details. Your new details weren't sent.",
    recorded: (code) => `Request received. Your code is ${code}.`,
    receipts: "Your requests",
    due: "We'll reply by",
    dueLocal: (time, zone) => `${time} ${zone} time`,
    contactHint: "Contact",
    note: "Note",
    states: { received: "Received", in_progress: "In progress", waiting: "On hold", resolved: "Resolved", cancelled: "Cancelled", updated: "Updated" },
    changed: (code, state) => `Request ${code}: ${state}`,
  },
};

const vi: Strings = {
  title: "Trợ lý",
  greeting: "Xin chào 👋",
  greetingBody: "Bạn cần hỏi gì cứ nhắn nhé. Mình có thể tra cứu và dùng công cụ để hỗ trợ bạn.",
  placeholder: "Nhập tin nhắn…",
  send: "Gửi",
  stop: "Dừng",
  newChat: "Cuộc trò chuyện mới",
  close: "Đóng khung chat",
  open: "Mở khung chat",
  thinking: "Đang suy nghĩ…",
  thoughtFor: (s) => `Đã suy nghĩ ${s} giây`,
  reasoning: "Suy luận",
  toolRunning: "đang chạy",
  toolDone: "xong",
  toolError: "lỗi",
  args: "Tham số",
  result: "Kết quả",
  online: "Đang trực tuyến",
  connecting: "Đang kết nối…",
  unavailable: "Tạm thời gián đoạn",
  unavailableBody: "Hiện chưa kết nối được. Bạn thử lại sau ít phút nhé.",
  retry: "Thử lại",
  poweredBy: "Vận hành bởi",
  brandingCta: { remix: "Tùy biến quy trình này", try: "Tự mình dùng thử" },
  conversationBusy: "Dewee đang trả lời tin trước. Bạn chờ một chút rồi gửi lại nhé.",
  resultBusy: "Dewee vẫn đang bận. Bạn xem kết quả ở trên trước khi yêu cầu tiếp tục nhé.",
  errorGeneric: "Có lỗi xảy ra. Bạn thử lại giúp mình nhé.",
  stopped: "Đã dừng.",
  actionStatus: { pending: "Đang chờ", "awaiting-confirmation": "Chờ xác nhận", running: "Đang thực hiện", done: "Đã xong", denied: "Đã từ chối", cancelled: "Đã hủy", error: "Không thành công", unknown: "Chưa rõ kết quả" },
  actionFallback: "Thao tác trên trang",
  domTarget: "Mục trên trang",
  domText: "Nội dung mới",
  domActionLabels: { "page.snapshot": "Xem trang", "page.scroll": "Cuộn trang", "page.click": "Bấm trên trang", "page.fill": "Điền thông tin" },
  confirmTitle: "Cho phép thao tác này?",
  confirmChange: "Thay đổi",
  confirmRisk: "Khó hoàn tác",
  confirmDetails: "Chi tiết kỹ thuật",
  confirmActionFallback: "Xem lại thao tác",
  confirmDestructive: "Thao tác này không thể hoàn tác.",
  allow: "Cho phép",
  deny: "Hủy",
  actionLimit: (n) => `Đã dừng sau ${n} lượt thao tác tự động. Gửi tin nhắn để tiếp tục.`,
  identityErrors: {
    IDENTITY_REQUIRED: "Bạn đăng nhập để trò chuyện nhé.",
    IDENTITY_LINK_REQUIRED: "Bạn cần liên kết tài khoản chat để tiếp tục.",
    IDENTITY_CONFLICT: "Tài khoản chat này đã liên kết với người dùng khác. Hãy hủy liên kết ở đó trước.",
    LINK_EXPIRED: "Phiên đăng nhập đã hết hạn. Bạn gửi lại tin nhắn giúp mình nhé.",
    LINK_REVOKED: "Quyền truy cập của bạn đã kết thúc. Hãy đăng nhập lại để tiếp tục.",
    PERMISSION_DENIED: "Bạn không có quyền thực hiện việc này.",
    SOURCE_UNAVAILABLE: "Hiện chưa kiểm tra được đăng nhập của bạn. Bạn thử lại sau ít phút nhé.",
  },
  admissionErrors: {
    POLICY_DENIED: "Không gửi được tin nhắn này. Bạn thử rút gọn hoặc diễn đạt lại nhé.",
    RATE_LIMITED: "Bạn đang gửi tin nhắn hơi nhanh.",
    CHALLENGE_REQUIRED: "Cần xác minh thêm. Bạn thử lại sau nhé.",
  },
  cooldown: (s) => `Bạn có thể gửi lại sau ${s} giây`,
  cooldownStart: (s) => `Tạm dừng gửi tin nhắn. Bạn có thể gửi lại sau ${s} giây.`,
  cooldownOver: "Bạn có thể gửi tin nhắn tiếp rồi.",
  linkErrors: {
    idempotency_key_reused: "Yêu cầu liên kết này đã được dùng. Bạn thử lại nhé.",
    link_in_progress: "Đang có một liên kết chưa hoàn tất. Hãy dùng mã đã nhận hoặc chờ mã hết hạn.",
    linking_unavailable: "Hiện chưa thể liên kết. Bạn thử lại sau nhé.",
  },
  linkIntro: "Gửi mã này trong tin nhắn riêng từ tài khoản chat bạn muốn liên kết:",
  linkContinueOn: (channel) => `Tiếp tục trên ${channel}`,
  linkExpires: (m) => `Mã hết hạn sau ${m} phút.`,
  linkNoTargets: "Chưa có ứng dụng chat nào được thiết lập để liên kết.",
  jobAccess: "Quyền công việc",
  memberLink: "Liên kết tài khoản workspace",
  memberLinkInstructions: "Trong workspace, mở Tài khoản đã liên kết và bắt đầu liên kết. Nhập mã tại đây, sau đó quay lại để xác nhận.",
  memberLinkCode: "Mã xác minh",
  memberLinkSubmit: "Xác minh mã",
  memberLinkCancel: "Hủy",
  memberLinkSuccess: "Đã xác minh mã. Hãy quay lại Tài khoản đã liên kết trong workspace để xác nhận.",
  memberLinkError: "Không xác minh được mã. Hãy kiểm tra hoặc bắt đầu lại trong workspace.",
  memberLinkSignIn: "Hãy đăng nhập vào website, rồi chọn Liên kết tài khoản workspace lần nữa.",
  memberLinkPrivate: "Chỉ nhập mã xác minh vào biểu mẫu Liên kết tài khoản workspace, không đưa vào chat hoặc nội dung trang chia sẻ.",
  installCheck: "Kiểm tra cài đặt: vui lòng trả lời để xác nhận khung chat này hoạt động.",
  jobAccessOpened: "Đã mở cửa sổ quyền công việc. Hãy xem lại và xác nhận quyền tại đó.",
  jobAccessUnavailable: "Chưa mở được quyền công việc. Hãy đăng nhập lại hoặc thử lại.",
  jobAccessPopupBlocked: "Cho phép cửa sổ bật lên cho trang này rồi chọn Quyền công việc lần nữa.",
  jobAccessPopupClosed: "Cửa sổ đã đóng. Chọn Quyền công việc lần nữa để thử lại.",
  pageShare: "Chia sẻ trang này với trợ lý trong tin nhắn này",
  pageChanged: "Trang đã thay đổi. Hãy xem lại và chọn chia sẻ trước khi gửi.",
  pageUnavailable: "Không thể đọc nội dung trang. Bạn vẫn có thể gửi tin nhắn.",
  credential: { open: "Mở biểu mẫu bảo mật", cancel: "Hủy yêu cầu", continue: "Tiếp tục trò chuyện", unavailable: "Chưa thể mở hoặc cập nhật yêu cầu. Bạn thử lại nhé.", intro: "Chỉ nhập thông tin xác thực trên biểu mẫu Dewee sau khi đăng nhập.", required: "bắt buộc", optional: "tùy chọn", expires: "Hết hạn", status: { pending: "Đang chờ bạn", applying: "Đang xử lý", resolved: "Đã hoàn tất", cancelled: "Đã hủy", expired: "Đã hết hạn", failed: "Không thành công" } },
  handoff: {
    request: "Gặp nhân viên hỗ trợ",
    requesting: "Đang liên hệ nhân viên hỗ trợ…",
    waiting: "Đang chờ nhân viên hỗ trợ tham gia…",
    active: "Bạn đang trò chuyện với nhân viên hỗ trợ.",
    unattended: "Hiện chưa có nhân viên trực. Trợ lý sẽ tiếp tục hỗ trợ bạn.",
    returned: "Trợ lý đã quay lại cuộc trò chuyện.",
    held: "Đã gửi tin nhắn. Nhân viên hỗ trợ sẽ xem tin nhắn này.",
    failed: "Chưa liên hệ được nhân viên hỗ trợ. Bạn thử lại nhé.",
    limited: "Bạn đã yêu cầu nhiều lần. Vui lòng chờ vài phút rồi thử lại.",
    unavailable: "Hiện chưa thể gặp nhân viên hỗ trợ.",
    staff: "Nhân viên hỗ trợ",
  },
  workRequests: {
    entry: "Nhờ gọi lại",
    offHours: "Hiện chưa có ai trực. Bạn có thể nhờ chúng tôi gọi lại.",
    intro: "Để lại thông tin, chúng tôi sẽ liên hệ bạn. Bạn vẫn chat tiếp bình thường.",
    method: "Liên hệ bạn qua đâu?",
    methods: { phone: "Điện thoại", zalo: "Zalo", email: "Email" },
    contact: { phone: "Số điện thoại", zalo: "Số Zalo", email: "Địa chỉ email" },
    purpose: "Bạn cần hỗ trợ việc gì?",
    consent: (title) => `Tôi đồng ý được liên hệ qua thông tin trên, chỉ cho yêu cầu này (${title}).`,
    submit: "Gửi yêu cầu",
    cancel: "Hủy",
    close: "Đóng",
    errors: {
      contact_method: "Bạn chọn cách liên hệ nhé.",
      contact_value_phone: "Nhập số điện thoại có từ 6 đến 15 chữ số.",
      contact_value_email: "Nhập địa chỉ email hợp lệ.",
      purpose: "Ghi ngắn gọn việc cần hỗ trợ (tối đa 500 ký tự).",
      consent: "Đánh dấu ô đồng ý để chúng tôi liên hệ bạn cho yêu cầu này.",
    },
    sending: "Đang gửi yêu cầu…",
    checking: "Đang kiểm tra yêu cầu đã được nhận chưa…",
    unconfirmed: "Chưa xác nhận được yêu cầu đã tới nơi. Bạn bấm Kiểm tra lại hoặc Gửi lại: yêu cầu sẽ không bị gửi trùng.",
    unchecked: "Chưa xác nhận được yêu cầu đã tới nơi. Bạn bấm Kiểm tra lại sau giây lát nhé.",
    signIn: "Bạn đăng nhập lại để gửi yêu cầu này nhé. Thông tin chưa được gửi đi.",
    openFailed: "Chưa mở được biểu mẫu. Bạn thử lại nhé.",
    checkAgain: "Kiểm tra lại",
    sendAgain: "Gửi lại",
    failed: "Yêu cầu chưa được gửi. Bạn thử lại nhé.",
    invalid: "Yêu cầu chưa được gửi. Bạn xem lại thông tin rồi thử lại nhé.",
    unavailable: "Hiện chưa gửi được yêu cầu này ở đây.",
    limited: "Bạn đã gửi khá nhiều yêu cầu. Vui lòng chờ một lúc rồi thử lại.",
    conflict: "Đã có yêu cầu gửi với thông tin khác. Thông tin mới của bạn chưa được gửi.",
    recorded: (code) => `Đã nhận yêu cầu. Mã của bạn là ${code}.`,
    receipts: "Yêu cầu của bạn",
    due: "Phản hồi trước",
    dueLocal: (time, zone) => `${time} giờ ${zone}`,
    contactHint: "Liên hệ",
    note: "Ghi chú",
    states: { received: "Đã nhận", in_progress: "Đang xử lý", waiting: "Đang tạm chờ", resolved: "Đã giải quyết", cancelled: "Đã hủy", updated: "Đã cập nhật" },
    changed: (code, state) => `Yêu cầu ${code}: ${state}`,
  },
};

export const locales: Record<string, Strings> = { en, vi };

export function pickStrings(locale?: string): Strings {
  const l = (locale || (typeof document !== "undefined" ? document.documentElement.lang : "") || (typeof navigator !== "undefined" ? navigator.language : "") || "en").toLowerCase();
  return l.startsWith("vi") ? vi : en;
}

export const icons = {
  jobAccess: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 8 4v5c0 5-8 9-8 9s-8-4-8-9V7l8-4Z"/><path d="m8 12 3 3 5-6"/></svg>`,
  action: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>`,
  chat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8.5 8.5 0 0 1-12.4 7.6L3 21l1.4-5.1A8.5 8.5 0 1 1 21 12Z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  down: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  newChat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.4 3.6a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  send: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  stop: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>`,
  brain: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24A2.5 2.5 0 0 1 9.5 2Z"/><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24A2.5 2.5 0 0 0 14.5 2Z"/></svg>`,
  tool: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/></svg>`,
};
