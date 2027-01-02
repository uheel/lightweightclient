import type { ReactNode } from "react";
import { AlertOutlined, AuditOutlined, ControlOutlined, DashboardOutlined, DeploymentUnitOutlined, FundProjectionScreenOutlined, HddOutlined, HomeOutlined, MedicineBoxOutlined, MenuOutlined, ProfileOutlined, RadarChartOutlined, SolutionOutlined, NotificationOutlined, SettingOutlined, TagsOutlined, TeamOutlined, UserOutlined } from "@ant-design/icons";
import { RES, type Session } from "@radar/core";
import type { NavKey } from "../guide/steps";
import { matchPerm, type PermRule } from "./Perm";

/** 工作台上的模块。"monitor" 不开标签，而是打开全屏的监控模式 */
export type ModuleKey = NavKey | "monitor";

export interface ModuleDef {
  key: ModuleKey;
  /** 方块和标签上的名字 */
  label: string;
  icon: ReactNode;
  desc: string;
  /** 图标底色 / 图标色 */
  tint: string;
  color: string;
}

export const MODULES: Record<ModuleKey, ModuleDef> = {
  monitor: { key: "monitor", label: "实时监控", icon: <FundProjectionScreenOutlined />, desc: "全屏值守：房间状态与告警", tint: "#EEF1FF", color: "#3B4FD8" },
  alerts: { key: "alerts", label: "告警记录", icon: <AlertOutlined />, desc: "查询与处理告警", tint: "#FDECEC", color: "#C93A3A" },
  processTypes: { key: "processTypes", label: "处理类型", icon: <TagsOutlined />, desc: "处理告警时可选的类型", tint: "#FDECEC", color: "#C93A3A" },
  devices: { key: "devices", label: "设备管理", icon: <HddOutlined />, desc: "添加、配置、安装校准", tint: "#EEF1FF", color: "#3B4FD8" },
  spaces: { key: "spaces", label: "楼宇管理", icon: <HomeOutlined />, desc: "楼栋、楼层、房间与床位", tint: "#E8F6EE", color: "#17794A" },
  delivery: { key: "delivery", label: "实施验收", icon: <AuditOutlined />, desc: "现场勘察、点位验收与项目归档", tint: "#E6F4F1", color: "#0F766E" },
  scenes: { key: "scenes", label: "批量告警", icon: <DeploymentUnitOutlined />, desc: "按场景批量配置设备", tint: "#F3ECFD", color: "#7B4BD6" },
  members: { key: "members", label: "长者档案", icon: <TeamOutlined />, desc: "长者信息、入住与床位", tint: "#FFF4E0", color: "#9A5B00" },
  caregivers: { key: "caregivers", label: "护理班组", icon: <SolutionOutlined />, desc: "护理员、护理组与负责的设备", tint: "#FFF4E0", color: "#9A5B00" },
  rooms: { key: "rooms", label: "房间诊断", icon: <MedicineBoxOutlined />, desc: "逐间检查布置与设备", tint: "#E6F3F7", color: "#1E83A3" },
  settings: { key: "settings", label: "系统设置", icon: <SettingOutlined />, desc: "名称和 Logo、告警弹窗、推送到护工手表", tint: "#F1F2F7", color: "#5B6078" },
  menus: { key: "menus", label: "菜单设置", icon: <MenuOutlined />, desc: "工作台类别和模块的名字、顺序、隐藏", tint: "#F1F2F7", color: "#5B6078" },
  dataWall: { key: "dataWall", label: "数据魔墙", icon: <DashboardOutlined />, desc: "全房间实时：呼吸、心率、睡眠、有人无人", tint: "#E7F6F3", color: "#0F8A72" },
  wallSettings: { key: "wallSettings", label: "魔墙设置", icon: <ControlOutlined />, desc: "轮播，页面的显示、顺序和停留时间", tint: "#E7F6F3", color: "#0F8A72" },
  gaitSensors: { key: "gaitSensors", label: "步态传感器", icon: <RadarChartOutlined />, desc: "传感器、绑定用户、设备状态", tint: "#E8F3FF", color: "#1668BD" },
  gaitUsers: { key: "gaitUsers", label: "用户管理", icon: <UserOutlined />, desc: "步态用户档案与健康评估", tint: "#E8F3FF", color: "#1668BD" },
  gaitRecords: { key: "gaitRecords", label: "采集记录", icon: <ProfileOutlined />, desc: "采集记录、步态报告与 PDF", tint: "#E8F3FF", color: "#1668BD" },
  realtime: { key: "realtime", label: "实时推送", icon: <NotificationOutlined />, desc: "平台推送消息（调试用）", tint: "#F1F2F7", color: "#5B6078" },
};

export type GroupKey = "duty" | "dashboard" | "gait" | "deploy" | "debug" | "alarm" | "system";

/** 工作台的分组（类别）和顺序；key 用来存自定义名字，别改。保留旧 debug 键在类型里兼容历史配置 */
export const GROUPS: { key: GroupKey; title: string; keys: ModuleKey[] }[] = [
  { key: "duty", title: "日常值守", keys: ["monitor"] },
  { key: "deploy", title: "基础管理", keys: ["devices", "spaces", "delivery", "members", "caregivers"] },
  { key: "alarm", title: "告警管理", keys: ["scenes", "alerts", "processTypes"] },
  { key: "gait", title: "步态分析", keys: ["gaitSensors", "gaitUsers", "gaitRecords"] },
  { key: "system", title: "排查与系统", keys: ["rooms", "realtime", "menus", "settings"] },
  // 数据魔墙为临时展示模块，保持独立分组零耦合，方便后续整块下线
  { key: "dashboard", title: "数据看板", keys: ["dataWall", "wallSettings"] },
];

/**
 * 按平台 /sapi/permission/resource-tree 核对后的模块可见性（超管 isSa 自动全放行）：
 * - 所有业务模块均校验末端菜单/查看编码（不放父节点），避免同分组下子权限串权；
 * - settings 含本机告警弹窗开关，所有登录账号可见，机构级配置卡片在页内按管理员/主题/项目权限控制；
 * - realtime 为只读 SignalR 调试视图；dataWall/wallSettings 为临时模块保持现状。
 */
const MODULE_PERMISSION: Partial<Record<ModuleKey, PermRule>> = {
  monitor: RES.monitoring,
  alerts: RES.alert,
  processTypes: RES.alertProcessType,
  devices: RES.device,
  spaces: RES.spaces,
  delivery: RES.rooms,
  rooms: RES.rooms,
  scenes: RES.scenes,
  members: RES.member,
  caregivers: RES.caregiver,
  menus: { orgAdmin: true, anyOf: RES.menuConfig },
  gaitSensors: RES.gaitSensor,
  gaitUsers: RES.gaitUser,
  gaitRecords: RES.gaitRecord,
};

export function moduleAllowed(s: Session | null, k: ModuleKey) {
  return matchPerm(s, MODULE_PERMISSION[k]);
}
