import { api, ApiError } from "./http";
import { fetchOrgTimeZone } from "./org";
import { normalizeServerUrl, SERVERS } from "./server";
import { loadPrefs, type Session } from "./session";
import { DEFAULT_PLATFORM_TIME_ZONE, extractTimeZone, setPlatformTimeZone } from "./time";

export { SERVERS };

/**
 * 打包版与开发版均支持切换服务器及配置自定义内网地址和端口。
 * 预设列表在打包版中仅保留正式环境，避免暴露内部预发布地址（见 server.ts 的 PRESET_SERVERS）。
 */
export const CAN_PICK_SERVER = true;

/** 登录用的初始服务器：优先使用上次记住的有效服务器，否则默认正式环境 */
export function initialServer() {
  return normalizeServerUrl(loadPrefs().server) || SERVERS[0].value;
}

interface SignInData {
  token: string;
  userId: string;
  userName: string;
  realName?: string;
  nickName?: string;
  isSa?: boolean;
  isAdmin?: boolean;
  orgId: string;
  orgType: number;
  orgName: string;
  effectiveTimeZoneId?: string;
  timeZoneId?: string;
  timeZone?: string;
}

/** 与网页端相同的登录流程：signIn → permission/resources + 读取当前机构时区 */
export async function signIn(server: string, username: string, password: string): Promise<Session> {
  const res = await api.post<SignInData>("/sapi/account/signIn", { username, password }, { server });
  const d = res.data;
  if (!d?.token) throw new ApiError("登录失败，返回数据为空");

  const org = { orgId: d.orgId, orgType: Number(d.orgType) };
  const signInTz = extractTimeZone(d);
  const [perm, orgTz] = await Promise.all([
    api.get<string[]>("/sapi/permission/resources", { server, token: d.token, org }),
    signInTz ? Promise.resolve(signInTz) : fetchOrgTimeZone(d.orgId, { server, token: d.token, org }),
  ]);
  const resources = perm.data ?? [];
  if (!d.isSa && resources.length === 0) throw new ApiError("登录失败，当前账号未初始化权限");

  const timeZone = orgTz ?? DEFAULT_PLATFORM_TIME_ZONE;
  setPlatformTimeZone(timeZone);

  return {
    server,
    token: d.token,
    userId: d.userId,
    userName: d.userName ?? username,
    realName: d.realName,
    nickName: d.nickName,
    isSa: !!d.isSa,
    isAdmin: !!d.isAdmin,
    orgId: d.orgId,
    orgType: Number(d.orgType),
    orgName: d.orgName,
    rawOrgId: d.orgId,
    timeZone,
    resources,
  };
}

export async function signOut() {
  try {
    await api.post("/sapi/account/signOut", undefined, { priority: "high", timeoutMs: 4000 });
  } catch {
    /* token 可能已过期，忽略 */
  }
}
