import { setPlatformTimeZone } from "./time";

/**
 * 登录会话。token 只保存在内存里，关闭应用即失效；
 * 服务器地址和用户名记在 localStorage，方便下次登录。
 *
 * 例外：在浏览器里调试（vite 开发服务器、localhost，不在 Tauri 里）时，会话另存一份在 sessionStorage，
 * 改代码触发页面整体刷新时不用重新登录。只在当前标签页有效，关掉标签页就没了。客户端（Tauri）里不存。
 */
export interface Session {
  server: string;
  token: string;
  userId: string;
  userName: string;
  realName?: string;
  nickName?: string;
  isSa: boolean;
  isAdmin: boolean;
  /** 当前机构（请求头 orgid / orgtype） */
  orgId: string;
  orgType: number;
  orgName: string;
  /** 登录时所在的机构 */
  rawOrgId: string;
  /** 当前机构在平台上的生效时区（来自 /sapi/org 的 effectiveTimeZoneId，规范化为 IANA 或 UTC±HH:mm） */
  timeZone?: string;
  /** /sapi/permission/resources 返回的权限 key（已按 orgId:userId:key 做过 md5） */
  resources: string[];
}

type Listener = (s: Session | null, reason?: "expired") => void;

const DEV_KEY = "RC_DEV_SESSION";
const devPersist =
  typeof window !== "undefined" &&
  !("__TAURI_INTERNALS__" in window) &&
  ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

function loadDev(): Session | null {
  if (!devPersist) return null;
  try {
    const s = sessionStorage.getItem(DEV_KEY);
    return s ? (JSON.parse(s) as Session) : null;
  } catch {
    return null;
  }
}

function saveDev(s: Session | null) {
  if (!devPersist) return;
  try {
    if (s) sessionStorage.setItem(DEV_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(DEV_KEY);
  } catch {
    /* 存不了就和客户端一样，刷新后重新登录 */
  }
}

export interface SessionStorageAdapter {
  load(): Promise<Session | null> | Session | null;
  save(s: Session | null): Promise<void> | void;
}

let persistentAdapter: SessionStorageAdapter | null = null;

function persistSession(s: Session | null) {
  if (!persistentAdapter) return;
  try {
    const r = persistentAdapter.save(s);
    if (r && typeof (r as Promise<void>).catch === "function") {
      (r as Promise<void>).catch(() => {});
    }
  } catch {
    /* 忽略持久化失败 */
  }
}

/** 仅由手机端调用，启用持久登录态；桌面端不调用，保持 token 仅存内存 */
export async function configureSessionStorage(adapter: SessionStorageAdapter): Promise<Session | null> {
  persistentAdapter = adapter;
  try {
    const loaded = await adapter.load();
    if (loaded && loaded.token && loaded.server && loaded.orgId) {
      current = loaded;
      setPlatformTimeZone(loaded.timeZone);
      for (const l of listeners) l(current);
      return current;
    }
  } catch {
    /* 忽略读取失败 */
  }
  return current;
}

let current: Session | null = loadDev();
if (current?.timeZone) setPlatformTimeZone(current.timeZone);
const listeners = new Set<Listener>();

function emit(reason?: "expired") {
  setPlatformTimeZone(current?.timeZone);
  saveDev(current);
  persistSession(current);
  for (const l of listeners) l(current, reason);
}

export const session = {
  get: () => current,
  set(s: Session | null) {
    current = s;
    emit();
  },
  update(patch: Partial<Session>) {
    if (!current) return;
    current = { ...current, ...patch };
    emit();
  },
  expire() {
    current = null;
    emit("expired");
  },
  subscribe(l: Listener) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

const PREFS_KEY = "RC_LOGIN_PREFS";
const MAX_RECENT_SERVERS = 8;

export interface LoginPrefs {
  server: string;
  username: string;
  /** 最近登录过的自定义服务器地址（不含预设，按最近使用排序） */
  recentServers?: string[];
}

export function loadPrefs(): Partial<LoginPrefs> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") as Partial<LoginPrefs>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function savePrefs(p: Partial<LoginPrefs>) {
  try {
    const next = { ...loadPrefs(), ...p };
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    /* 忽略 */
  }
}

/** 记录一条最近使用的自定义服务器地址，返回去重并截断后的新列表 */
export function addRecentServer(url: string): string[] {
  const cur = loadPrefs().recentServers ?? [];
  const next = [url, ...cur.filter((x) => x !== url)].slice(0, MAX_RECENT_SERVERS);
  savePrefs({ recentServers: next });
  return next;
}

/** 从最近使用的自定义服务器列表里删掉一条，返回更新后的列表 */
export function removeRecentServer(url: string): string[] {
  const cur = loadPrefs().recentServers ?? [];
  const next = cur.filter((x) => x !== url);
  savePrefs({ recentServers: next });
  return next;
}
