import type { SiteLocale } from '@/lib/seo/site';

/**
 * Every word on /login and /register, in both languages.
 *
 * These routes have no /th twin: they are not indexed and they share one set of providers,
 * so the language travels as `?lang=th` instead, set by the links on the Thai pages.
 */
export const AUTH_COPY = {
  en: {
    login: {
      metadataTitle: 'Sign in',
      skip: 'Skip to sign-in form',
      eyebrow: 'Welcome back',
      heading: 'Sign in to\nAtoAxis.',
      lede: 'Sign in to see today’s total, this month’s projects and how much of it you actually typed.',
      switchPrompt: 'No account yet?',
      switchLabel: 'Create one',
      submit: 'Sign in',
      pending: 'Signing in…',
      done: 'Logged in',
      scene: 'Scene 00 · Welcome back',
    },
    register: {
      metadataTitle: 'Create an account',
      skip: 'Skip to registration form',
      eyebrow: 'First heartbeat',
      heading: 'Start the log.',
      lede: 'A username and a password. No email, no card, and nothing that leaves your editor except metadata.',
      switchPrompt: 'Already have an account?',
      switchLabel: 'Sign in',
      submit: 'Create account',
      pending: 'Creating account…',
      done: 'Account created',
      scene: 'Scene 00 · First day',
    },
    username: 'Username',
    password: 'Password',
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    passwordHint: 'At least 8 characters. No email address and no payment details are asked for.',
    /** The server already answers in English, so its own message is shown. */
    errors: {},
    back: 'Back to atoaxis.com',
    navLabel: 'Account page information',
    links: { about: 'About', contact: 'Contact', privacy: 'Privacy', terms: 'Terms' },
    otherLanguage: 'ภาษาไทย',
    tagline: 'Developer time tracking',
    stream: 'Sample stream',
    promise: ['Every hour,', 'accounted for.'],
    sample: 'Illustrative sample day · not your data',
    facts: [
      ['Never collected', 'File contents, prompts, AI responses'],
      ['Always kept', 'Your complete history, in the base plan'],
      ['Counted apart', 'AI lines, human keystrokes, unattributed'],
    ],
  },
  th: {
    login: {
      metadataTitle: 'เข้าสู่ระบบ',
      skip: 'ข้ามไปที่แบบฟอร์มเข้าสู่ระบบ',
      eyebrow: 'ยินดีต้อนรับกลับมา',
      heading: 'เข้าสู่ระบบ\nAtoAxis',
      lede: 'ดูเวลารวมของวันนี้ โปรเจกต์ของเดือนนี้ และส่วนที่คุณพิมพ์เองจริง ๆ',
      switchPrompt: 'ยังไม่มีบัญชี?',
      switchLabel: 'สร้างบัญชี',
      submit: 'เข้าสู่ระบบ',
      pending: 'กำลังเข้าสู่ระบบ…',
      done: 'เข้าสู่ระบบแล้ว',
      scene: 'ยินดีต้อนรับกลับมา',
    },
    register: {
      metadataTitle: 'สร้างบัญชี',
      skip: 'ข้ามไปที่แบบฟอร์มสร้างบัญชี',
      eyebrow: 'เริ่มต้นใช้งาน',
      heading: 'เริ่มบันทึกเวลา',
      lede: 'ใช้แค่ชื่อผู้ใช้กับรหัสผ่าน ไม่ขออีเมล ไม่ขอบัตร และส่งออกจาก editor เฉพาะข้อมูลประกอบ เช่น ชื่อไฟล์และเวลา ไม่ส่งเนื้อหาโค้ด',
      switchPrompt: 'มีบัญชีแล้ว?',
      switchLabel: 'เข้าสู่ระบบ',
      submit: 'สร้างบัญชี',
      pending: 'กำลังสร้างบัญชี…',
      done: 'สร้างบัญชีแล้ว',
      scene: 'วันแรก',
    },
    username: 'ชื่อผู้ใช้',
    password: 'รหัสผ่าน',
    showPassword: 'แสดงรหัสผ่าน',
    hidePassword: 'ซ่อนรหัสผ่าน',
    passwordHint: 'อย่างน้อย 8 ตัวอักษร ไม่ขออีเมลและข้อมูลการชำระเงิน',
    /** By HTTP status; anything else keeps the server's message. */
    errors: { 401: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง', 409: 'มีคนใช้ชื่อผู้ใช้นี้แล้ว' },
    back: 'กลับไปที่ atoaxis.com',
    navLabel: 'ข้อมูลหน้าบัญชี',
    links: {
      about: 'เกี่ยวกับเรา',
      contact: 'ติดต่อ',
      privacy: 'ความเป็นส่วนตัว',
      terms: 'ข้อกำหนด',
    },
    otherLanguage: 'English',
    tagline: 'บันทึกเวลาเขียนโค้ด',
    stream: 'ตัวอย่างข้อมูล',
    promise: ['ทุกชั่วโมงที่เขียนโค้ด', 'ไม่หายไปไหน'],
    sample: 'วันตัวอย่าง ไม่ใช่ข้อมูลของคุณ',
    facts: [
      ['ไม่เคยเก็บ', 'เนื้อหาไฟล์ prompt และคำตอบของ AI'],
      ['เก็บไว้เสมอ', 'ประวัติทั้งหมดของคุณ ในแผนเดียว'],
      ['นับแยกกัน', 'งานของ AI งานที่คุณพิมพ์ และงานที่ยังไม่ทราบว่าใครเขียน'],
    ],
  },
} as const;

export function authLocale(lang: null | string | undefined): SiteLocale {
  return lang === 'th' ? 'th' : 'en';
}
