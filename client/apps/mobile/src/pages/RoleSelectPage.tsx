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
        <h2>请选择您的使用身份</h2>
        <p>界面会按使用习惯简化，随时可以切换</p>
      </div>

      <div className="m-role-cards">
        <button type="button" className="m-role-card simple" onClick={() => onSelect("simple")}>
          <div className="m-role-card-top">
            <div className="m-role-icon simple">
              <HeartHandshake size={24} />
            </div>
            <span className="m-role-pill simple">推荐新手</span>
          </div>
          <div className="m-role-card-title">
            <b>普通用户 / 家属 / 护理人员</b>
            <ArrowRight size={19} />
          </div>
          <ul className="m-role-bullets">
            <li>
              <CheckCircle2 size={14} /> 一眼看懂在床、心率与呼吸状态
            </li>
            <li>
              <CheckCircle2 size={14} /> 四步图文引导，不用懂专业参数
            </li>
            <li>
              <CheckCircle2 size={14} /> 扫码即配，调正角度震动提醒
            </li>
          </ul>
        </button>

        <button type="button" className="m-role-card pro" onClick={() => onSelect("pro")}>
          <div className="m-role-card-top">
            <div className="m-role-icon pro">
              <Wrench size={22} />
            </div>
            <span className="m-role-pill pro">专业安装</span>
          </div>
          <div className="m-role-card-title">
            <b>安装 / 运维工程师</b>
            <ArrowRight size={19} />
          </div>
          <ul className="m-role-bullets">
            <li>
              <CheckCircle2 size={14} /> 实时预览监测区域与安装角度
            </li>
            <li>
              <CheckCircle2 size={14} /> 连续扫码快配，快速管理全部设备
            </li>
            <li>
              <CheckCircle2 size={14} /> 支持三轴调角、批量下发与内网服务器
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
