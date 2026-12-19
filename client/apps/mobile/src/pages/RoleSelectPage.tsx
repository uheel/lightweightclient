import { ArrowRight, CheckCircle2, HeartHandshake, Radio, Wrench } from "lucide-react";
import type { AppRoleMode } from "../storage/installerPrefs";

/** 首次打开 App 的双架构身份选择页：两张卡片本身就预览对应端的设计语言 */
export function RoleSelectPage({ onSelect }: { onSelect: (mode: AppRoleMode) => void }) {
  return (
    <div className="m-role-page">
      <div className="m-role-header">
        <div className="m-role-brand">
          <div className="m-role-logo">
            <Radio size={20} />
          </div>
          <span>雷达快配</span>
        </div>
        <h2>为您切换最顺手的<br />操作界面与引导</h2>
        <p>两种身份拥有不同的空间布局与交互节奏，随时可换</p>
      </div>

      <div className="m-role-cards">
        <button type="button" className="m-role-card simple" onClick={() => onSelect("simple")}>
          <div className="m-role-card-top">
            <div className="m-role-icon simple">
              <HeartHandshake size={24} />
            </div>
            <span className="m-role-pill simple">守护头条 · 四步轻装</span>
          </div>
          <div className="m-role-card-title">
            <b>普通用户 / 家属 / 护理人员</b>
            <ArrowRight size={19} />
          </div>
          <ul className="m-role-bullets">
            <li>
              <CheckCircle2 size={14} /> 守护头条 + 杂志大卡，一眼看懂在床与呼吸心率
            </li>
            <li>
              <CheckCircle2 size={14} /> AirPods 式步进卡栈，一屏一件事不用懂参数
            </li>
            <li>
              <CheckCircle2 size={14} /> 红点调进绿圈震动到位，温暖不冰冷
            </li>
          </ul>
        </button>

        <button type="button" className="m-role-card pro" onClick={() => onSelect("pro")}>
          <div className="m-role-card-top">
            <div className="m-role-icon pro">
              <Wrench size={22} />
            </div>
            <span className="m-role-pill pro">实景分屏 · 极速快配</span>
          </div>
          <div className="m-role-card-title">
            <b>安装 / 运维工程师</b>
            <ArrowRight size={19} />
          </div>
          <ul className="m-role-bullets">
            <li>
              <CheckCircle2 size={14} /> 上半屏常驻暗色实景图与水平仪，改参数当场联动
            </li>
            <li>
              <CheckCircle2 size={14} /> 非对称 Bento 空间网格 + 悬浮快门连拍扫码
            </li>
            <li>
              <CheckCircle2 size={14} /> 三轴数值、批量补发、自定义内网服务器
            </li>
          </ul>
        </button>
      </div>

      <div className="m-role-footer">
        选错也没关系，随时可在登录页或头像设置中切换
      </div>
    </div>
  );
}
