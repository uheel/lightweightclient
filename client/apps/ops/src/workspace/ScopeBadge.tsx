import type { ReactNode } from "react";
import { Popover } from "antd";
import { QuestionCircleOutlined } from "@ant-design/icons";

/** 配置作用域小徽标：明确区分“全机构生效（存平台）”与“仅本机生效（存本机）” */
export function ScopeBadge({ scope }: { scope: "org" | "local" }) {
  return (
    <span className={`scope-badge ${scope}`} title={scope === "org" ? "保存在平台，当前机构所有账号同步生效" : "仅保存在当前电脑，不影响机构内其他成员"}>
      {scope === "org" ? "全机构生效" : "仅本机生效"}
    </span>
  );
}

/** 折叠冗长平台机制说明的 ? 帮助浮层 */
export function HelpTip({ content, title }: { content: ReactNode; title?: string }) {
  return (
    <Popover
      title={title}
      content={<div className="help-tip-body">{content}</div>}
      trigger={["hover", "click"]}
      placement="bottomLeft"
    >
      <button type="button" className="help-tip-btn" aria-label={title ?? "查看说明"}>
        <QuestionCircleOutlined />
      </button>
    </Popover>
  );
}
