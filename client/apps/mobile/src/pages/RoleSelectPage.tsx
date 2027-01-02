import { ArrowRight, CheckCircle2, HeartHandshake, Wrench } from "lucide-react";
import { APP_NAME, BrandLogo } from "../components/BrandLogo";
import type { AppRoleMode } from "../storage/installerPrefs";

/** 首次打开 App 的双架构身份选择页：两张卡片本身就预览对应端的设计语言 */
export function RoleSelectPage({ onSelect }: { onSelect: (mode: AppRoleMode) => void }) {
  return (
    <div className="m-role-page">
      <div className="m-role-header">
        <div className="m-role-brand">
          <div className="m-role-logo">
            <BrandLogo size={34} />
          </div>
          <span>{APP_NAME}</span>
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
            <span className="m-role-pill simple">日常看护</span>
          </div>
          <div className="m-role-card-title">
            <b>普通用户 / 家属 / 护理人员</b>
            <ArrowRight size={19} />
          </div>
          <ul className="m-role-bullets">
            <li>
              <CheckCircle2 size={14} /> 卡片滑动切房，一屏看清状态、体征与平面图
            </li>
            <li>
              <CheckCircle2 size={14} /> 查看昨夜睡眠摘要与守护动态，支持列表/卡片切换
            </li>
            <li>
              <CheckCircle2 size={14} /> 随时开启或关闭设备上已配置的告警提醒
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
