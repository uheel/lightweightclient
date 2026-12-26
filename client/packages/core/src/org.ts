import { api, type RequestOptions } from "./http";
import { session } from "./session";
import { DEFAULT_PLATFORM_TIME_ZONE, extractTimeZone } from "./time";

export interface OrgNode {
  key: string;
  value: string;
  title: string;
  orgType: number;
  parentKey?: string;
  children?: OrgNode[];
}

let cachedScopeKey = "";
let cachedAllowedTree: OrgNode[] | null = null;

/**
 * 裁剪机构树，只保留登录时所在的本级机构（rootOrgId）及其全部下级机构；
 * 上级机构及其他平级分支一律不返回。
 */
export function scopeOrgTree(nodes: OrgNode[], rootOrgId?: string, allowFallbackAll = false): OrgNode[] {
  if (!rootOrgId) return allowFallbackAll ? nodes : [];
  const root = findOrg(nodes, rootOrgId);
  if (root) return [root];
  return allowFallbackAll ? nodes : [];
}

/**
 * 当前账号可以切换到的机构（只返回登录所在本级及下级机构，不含上级与无关分支）。
 * 底层仍拉 /sapi/org/permission-tree（不用 /sapi/org/tree，避免切到末端机构后切回不了本级），
 * 再按 session.rawOrgId 在前端裁剪到本级及下级。
 */
export async function getOrgTree() {
  const s = session.get();
  const raw = (await api.get<OrgNode[]>("/sapi/org/permission-tree")).data ?? [];
  const rootId = s?.rawOrgId || s?.orgId;
  const scoped = scopeOrgTree(raw, rootId, !!s?.isSa);
  if (s) {
    cachedScopeKey = `${s.server}|${s.userId}|${rootId ?? ""}`;
    cachedAllowedTree = scoped;
  }
  return scoped;
}

async function queryOrgTimeZone(
  orgId: string,
  o?: Pick<RequestOptions, "server" | "token" | "org">,
): Promise<{ ok: boolean; timeZone?: string }> {
  if (!orgId) return { ok: false };
  try {
    const res = await api.get<Record<string, unknown>>("/sapi/org", { ...o, params: { id: orgId } });
    return { ok: true, timeZone: extractTimeZone(res.data) };
  } catch {
    return { ok: false };
  }
}

/**
 * 读取指定机构在平台上的生效时区（GET /sapi/org?id=，字段 effectiveTimeZoneId）。
 * 失败（例如账号无机构管理权限返回 403）或未配置时返回 undefined，调用方再回退到默认平台时区。
 */
export async function fetchOrgTimeZone(orgId: string, o?: Pick<RequestOptions, "server" | "token" | "org">): Promise<string | undefined> {
  return (await queryOrgTimeZone(orgId, o)).timeZone;
}

/** 补拉当前机构时区并同步平台时钟（用于开发模式从 sessionStorage 恢复旧会话时） */
export async function refreshOrgTimeZone() {
  const s = session.get();
  if (!s) return;
  const tz = (await fetchOrgTimeZone(s.orgId)) ?? s.timeZone ?? DEFAULT_PLATFORM_TIME_ZONE;
  if (session.get()?.orgId === s.orgId && session.get()?.timeZone !== tz) {
    session.update({ timeZone: tz });
  }
}

export function findOrg(nodes: OrgNode[], value: string): OrgNode | undefined {
  for (const n of nodes) {
    if (n.value === value || n.key === value) return n;
    const c = n.children && findOrg(n.children, value);
    if (c) return c;
  }
}

/**
 * 切换当前机构：仅允许切换到登录时所在本级机构及下级机构；
 * 之后所有请求的 orgid / orgtype 请求头随之改变。
 * 权限 key 是按 orgId:userId 计算的，时区按机构生效，切换时一起重新获取。
 */
export async function switchOrg(node: OrgNode) {
  const s = session.get();
  if (!s || node.value === s.orgId) return;
  const rootId = s.rawOrgId || s.orgId;
  let rootOrg: { orgId: string; orgType: number } | undefined;
  if (node.value !== rootId) {
    const key = `${s.server}|${s.userId}|${rootId}`;
    const allowed = cachedScopeKey === key && cachedAllowedTree ? cachedAllowedTree : await getOrgTree();
    if (!findOrg(allowed, node.value)) {
      throw new Error("不允许切换到上级或无权限的机构");
    }
    const rootNode = findOrg(allowed, rootId);
    if (rootNode) rootOrg = { orgId: rootId, orgType: Number(rootNode.orgType) };
  }
  const org = { orgId: node.value, orgType: Number(node.orgType) };
  const resolveTz = async () => {
    const direct = await queryOrgTimeZone(node.value, { org });
    if (direct.ok) return direct;
    const viaCurrent = await queryOrgTimeZone(node.value);
    if (viaCurrent.ok) return viaCurrent;
    if (rootOrg && rootOrg.orgId !== s.orgId && rootOrg.orgId !== node.value) {
      return queryOrgTimeZone(node.value, { org: rootOrg });
    }
    return viaCurrent;
  };
  const [resources, tzRes] = await Promise.all([
    api
      .get<string[]>("/sapi/permission/resources", { org })
      .then((r) => r.data ?? s.resources)
      .catch(() => s.resources),
    resolveTz(),
  ]);
  const timeZone = tzRes.ok ? (tzRes.timeZone ?? DEFAULT_PLATFORM_TIME_ZONE) : (s.timeZone ?? DEFAULT_PLATFORM_TIME_ZONE);
  session.update({ ...org, orgName: node.title, resources, timeZone });
}
