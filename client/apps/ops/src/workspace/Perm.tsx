import type { ReactNode } from "react";
import { Button, Tooltip, type ButtonProps } from "antd";
import { hasAnyPermission, hasPermission, isOrgAdmin, session, type Session } from "@radar/core";

export type PermRule =
  | string
  | readonly string[]
  | "orgAdmin"
  | { orgAdmin?: boolean; anyOf?: readonly string[] };

/** 基于指定 session 判断权限规则（超管自动放行） */
export function matchPerm(s: Session | null | undefined, rule?: PermRule): boolean {
  if (!rule) return true;
  if (!s) return false;
  if (s.isSa) return true;
  if (rule === "orgAdmin") return isOrgAdmin(s);
  if (typeof rule === "string") return hasPermission(s, rule);
  if (Array.isArray(rule)) return hasAnyPermission(s, rule);
  const obj = rule as { orgAdmin?: boolean; anyOf?: readonly string[] };
  if (obj.orgAdmin && isOrgAdmin(s)) return true;
  if (obj.anyOf?.length && hasAnyPermission(s, obj.anyOf)) return true;
  return false;
}

/** 判断当前登录会话是否满足指定权限规则（超管自动放行） */
export function checkPerm(rule?: PermRule): boolean {
  return matchPerm(session.get(), rule);
}

export function usePerm(rule?: PermRule, denyReason?: string) {
  const allowed = checkPerm(rule);
  const obj = typeof rule === "object" && !Array.isArray(rule) ? (rule as { orgAdmin?: boolean; anyOf?: readonly string[] }) : undefined;
  const adminOnly = rule === "orgAdmin" || (!!obj?.orgAdmin && !obj.anyOf?.length);
  const reason = allowed ? undefined : (denyReason ?? (adminOnly ? "仅机构管理员或超管可修改" : "当前账号无此操作权限"));
  return { allowed, reason };
}

/** 带权限校验的按钮：无权时置灰并用 Tooltip 提示原因（不静默消失导致操作困惑） */
export function PermButton({
  perm,
  denyReason,
  disabled,
  title,
  ...rest
}: ButtonProps & { perm?: PermRule; denyReason?: string }) {
  const { allowed, reason } = usePerm(perm, denyReason);
  const btn = <Button {...rest} disabled={disabled || !allowed} title={allowed ? title : undefined} />;
  return allowed ? btn : <Tooltip title={reason}>{btn}</Tooltip>;
}

/** 通用只读说明徽标：给仅管理员可改的设置卡片提示原因 */
export function ReadOnlyHint({ reason = "仅机构管理员或超管可修改" }: { reason?: ReactNode }) {
  return <span className="perm-ro-hint">{reason}</span>;
}
