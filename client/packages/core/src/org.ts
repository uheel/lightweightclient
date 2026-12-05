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

/**
 * 当前账号可以切换到的机构（网页端顶栏机构切换器用的也是这个接口）。
 * 不用 /sapi/org/tree：它只返回请求头 orgid 那个机构往下的子树，切到末端机构后就只剩一个节点，切不回去了。
 */
export async function getOrgTree() {
  return (await api.get<OrgNode[]>("/sapi/org/permission-tree")).data ?? [];
}

/**
 * 读取指定机构在平台上的生效时区（GET /sapi/org?id=，字段 effectiveTimeZoneId）。
 * 失败（例如账号无机构管理权限返回 403）或未配置时返回 undefined，调用方再回退到默认平台时区。
 */
export async function fetchOrgTimeZone(orgId: string, o?: Pick<RequestOptions, "server" | "token" | "org">): Promise<string | undefined> {
  if (!orgId) return undefined;
  try {
    const res = await api.get<Record<string, unknown>>("/sapi/org", { ...o, params: { id: orgId } });
    return extractTimeZone(res.data);
  } catch {
    return undefined;
  }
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
    if (n.value === value) return n;
    const c = n.children && findOrg(n.children, value);
    if (c) return c;
  }
}

/**
 * 切换当前机构：之后所有请求的 orgid / orgtype 请求头随之改变。
 * 权限 key 是按 orgId:userId 计算的，时区按机构生效，切换时一起重新获取。
 */
export async function switchOrg(node: OrgNode) {
  const s = session.get();
  if (!s || node.value === s.orgId) return;
  const org = { orgId: node.value, orgType: Number(node.orgType) };
  const [resources, tz] = await Promise.all([
    api
      .get<string[]>("/sapi/permission/resources", { org })
      .then((r) => r.data ?? s.resources)
      .catch(() => s.resources),
    fetchOrgTimeZone(node.value, { org }),
  ]);
  session.update({ ...org, orgName: node.title, resources, timeZone: tz ?? DEFAULT_PLATFORM_TIME_ZONE });
}
