import { SERVERS } from "@radar/core";
import type { LinkKey } from "./names";
import { readJson, STORAGE_KEYS, writeJson } from "./storage";

/**
 * 链接模块标签右键操作总线（独立于 LinkPage，确保 LinkPage 可以正常按需拆包）
 */
const actions = new EventTarget();

export function linkAction(k: LinkKey, action: "reload" | "window") {
  actions.dispatchEvent(new CustomEvent(action, { detail: k }));
}

export function onLinkAction(action: "reload" | "window", handler: (k: LinkKey) => void) {
  const fn = (e: Event) => handler((e as CustomEvent<LinkKey>).detail);
  actions.addEventListener(action, fn);
  return () => actions.removeEventListener(action, fn);
}

function readTrusted(): string[] {
  const raw = readJson<unknown>(STORAGE_KEYS.trustedLinkOrigins, []);
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function writeTrusted(list: string[]) {
  writeJson(STORAGE_KEYS.trustedLinkOrigins, list);
}

export function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** 是否属于当前登录的平台服务器或内置官方平台域名 */
export function isPlatformOrigin(url: string, currentServer?: string): boolean {
  const target = originOf(url);
  if (!target) return false;
  const known = new Set<string>();
  for (const s of SERVERS) {
    const o = originOf(s.value);
    if (o) known.add(o);
  }
  if (currentServer) {
    const o = originOf(currentServer);
    if (o) known.add(o);
  }
  return known.has(target);
}

/** 是否已在本地外链信任白名单中 */
export function isTrustedLinkOrigin(url: string): boolean {
  const target = originOf(url);
  return !!target && readTrusted().includes(target);
}

/** 将外链来源加入本地信任白名单 */
export function trustLinkOrigin(url: string) {
  const target = originOf(url);
  if (!target) return;
  const cur = readTrusted();
  if (!cur.includes(target)) writeTrusted([...cur, target]);
}
