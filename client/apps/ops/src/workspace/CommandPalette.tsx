import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Input, Modal, Spin, type InputRef } from "antd";
import {
  AlertOutlined,
  ApartmentOutlined,
  CompassOutlined,
  FundProjectionScreenOutlined,
  HddOutlined,
  HomeOutlined,
  MedicineBoxOutlined,
  RocketOutlined,
  SearchOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UsergroupAddOutlined,
} from "@ant-design/icons";
import type { Session } from "@radar/core";
import { getMembers, type MemberRow } from "../api/member";
import { useGuide } from "../guide/GuideContext";
import { useSetupWizard } from "../setup/SetupContext";
import { ItemIcon } from "./icons";
import { MODULES, moduleAllowed, type ModuleKey } from "./modules";
import { isLink, useNames, type ItemKey } from "./names";
import { matchPerm } from "./Perm";

/** 常用模块拼音 / 缩写别名，方便运维直接敲键盘直达 */
const ALIASES: Partial<Record<ModuleKey, string>> = {
  monitor: "jk jiankong zhishou 监控 值守",
  devices: "sb shebei leida radar 设备 雷达",
  spaces: "ly louyu loudong fangjian chuangwei 楼宇 楼栋 房间 床位",
  delivery: "ss ys kc jf da xm shishi yanshou kancha jiaofu dangan 实施 验收 勘察 交付 档案 项目",
  rooms: "fj zd zhenduan buzhi 房间 诊断 布置",
  scenes: "cj plgj changjing 场景 批量告警",
  members: "lz zhangzhe laoren ruzhu 长者 老人 入住",
  caregivers: "hg huli banzu 护工 护理 班组",
  alerts: "gj gaojing jilu 告警 记录",
  processTypes: "cl chuli leixing 处理 类型",
  realtime: "ts tuisong signalr 推送 实时",
  settings: "sz shezhi logo pinpai 系统 设置 品牌 手表",
  menus: "cd caidan 菜单",
  dataWall: "mq moqiang kanban 魔墙 看板",
  wallSettings: "mqsz 魔墙设置",
  gaitSensors: "bt cgq 步态 传感器",
  gaitUsers: "bt yh 步态 用户",
  gaitRecords: "bt cj jl 步态 采集 记录",
};

interface CmdItem {
  id: string;
  group: "快捷指令" | "模块" | "设备" | "房间" | "长者";
  title: string;
  sub?: string;
  badge?: string;
  icon: ReactNode;
  run: () => void;
}

const ENTITY_LIMIT = 8;

/** 顶栏触发按钮（窄屏自动缩为图标按钮） */
export function CommandTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="cmd-trigger" onClick={onClick} title="全局搜索与快捷跳转（Ctrl+K）">
      <SearchOutlined />
      <span className="cmd-trigger-text">搜索</span>
      <kbd className="cmd-kbd">Ctrl K</kbd>
    </button>
  );
}

/**
 * Ctrl+K 全局命令面板：
 * - 搜索有权限的模块（含自定义菜单名、拼音缩写、链接模块）；
 * - 快捷指令（进监控模式、查看离线设备/待处理告警、触发全院房间诊断、打开快速开始、切换机构）；
 * - 搜索当前机构实体：雷达（名称/SN/房间）、房间（复用 GuideContext 缓存），以及输入 ≥2 字时按需检索长者（姓名/手机号）。
 */
export function CommandPalette({
  s,
  open,
  onClose,
  onOpen,
}: {
  s: Session;
  open: boolean;
  onClose: () => void;
  onOpen: (k: ItemKey | "home") => void;
}) {
  const guide = useGuide();
  const setup = useSetupWizard();
  const names = useNames();
  const inputRef = useRef<InputRef>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [members, setMembers] = useState<MemberRow[] | null>(null);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const memberFetchStarted = useRef(false);

  // 切换机构时清空按需拉取的长者缓存
  useEffect(() => {
    setMembers(null);
    memberFetchStarted.current = false;
  }, [s.orgId]);

  // 打开面板时聚焦输入框；若工作台还没拉过轻量数据（楼栋/房间/雷达），顺手补拉一次
  useEffect(() => {
    if (!open) return;
    setQ("");
    setIdx(0);
    requestAnimationFrame(() => inputRef.current?.focus());
    if (guide && !guide.data && !guide.loading) guide.refresh(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 输入 ≥2 个字符且有长者模块权限时，防抖按需拉取一次长者列表并缓存
  const canMembers = moduleAllowed(s, "members");
  useEffect(() => {
    if (!open || !canMembers || members !== null || memberFetchStarted.current) return;
    if (q.trim().length < 2) return;
    const t = setTimeout(() => {
      if (memberFetchStarted.current) return;
      memberFetchStarted.current = true;
      setLoadingMembers(true);
      getMembers()
        .then(setMembers, () => setMembers([]))
        .finally(() => setLoadingMembers(false));
    }, 200);
    return () => clearTimeout(t);
  }, [open, q, canMembers, members]);

  const items = useMemo<CmdItem[]>(() => {
    const kw = q.trim().toLowerCase();
    const match = (...fields: (string | undefined)[]) => !kw || fields.some((f) => f?.toLowerCase().includes(kw));
    const out: CmdItem[] = [];

    // 1. 快捷指令
    const actions: (CmdItem & { keys: string })[] = [
      ...(moduleAllowed(s, "monitor")
        ? [
            {
              id: "act:monitor",
              group: "快捷指令" as const,
              title: "进入实时监控（全屏值守）",
              sub: "全屏查看全部房间实时状态与告警",
              icon: <FundProjectionScreenOutlined />,
              keys: "jk jiankong monitor 实时 监控 全屏 值守",
              run: () => onOpen("monitor"),
            },
          ]
        : []),
      ...(moduleAllowed(s, "devices")
        ? [
            ...(setup
              ? [
                  {
                    id: "act:setup-wizard",
                    group: "快捷指令" as const,
                    title: "一键配置新雷达",
                    sub: "从添加、配网检测到区域与告警启用，全自动引导完成",
                    icon: <RocketOutlined />,
                    keys: "yijian peizhi peiwang xiangdao wizard 一键 自动 配置 配网 向导 新雷达",
                    run: () => setup.openNew(),
                  },
                ]
              : []),
            {
              id: "act:offline",
              group: "快捷指令" as const,
              title: "查看离线雷达",
              sub: "打开设备管理并筛选离线雷达",
              icon: <HddOutlined />,
              keys: "lx lixian offline 离线 设备 雷达",
              run: () => guide?.go({ nav: "devices", filter: "offline" }),
            },
          ]
        : []),
      ...(moduleAllowed(s, "alerts")
        ? [
            {
              id: "act:alerts",
              group: "快捷指令" as const,
              title: "查看待处理告警",
              sub: "打开告警记录并筛选未处理",
              icon: <AlertOutlined />,
              keys: "gj weichuli pending 待处理 告警",
              run: () => guide?.go({ nav: "alerts", filter: "pending" }),
            },
          ]
        : []),
      ...(moduleAllowed(s, "members") && matchPerm(s, "BASIC_INFO_MEMBER:update")
        ? [
            {
              id: "act:batch-relatives",
              group: "快捷指令" as const,
              title: "批量管理亲友（添加 / 删除）",
              sub: "按机构或床位范围批量添加、解除长者亲友关系",
              icon: <UsergroupAddOutlined />,
              keys: "qy qinyou piliang 亲友 批量 添加 删除 解除 绑定",
              run: () => guide?.go({ nav: "members", action: "batch-relatives" }),
            },
          ]
        : []),
      ...(moduleAllowed(s, "rooms")
        ? [
            {
              id: "act:diagnose",
              group: "快捷指令" as const,
              title: "执行房间全院体检",
              sub: "打开房间诊断并开始批量核对布置与下发状态",
              icon: <MedicineBoxOutlined />,
              keys: "tj zhenduan diagnose 体检 诊断 房间 全院",
              run: () => guide?.go({ nav: "rooms", action: "diagnose" }),
            },
          ]
        : []),
      {
        id: "act:guide",
        group: "快捷指令",
        title: "打开快速开始清单",
        sub: "查看机构上线配置步骤与检查进度",
        icon: <CompassOutlined />,
        keys: "ks guide 快速 开始 清单 上线",
        run: () => guide?.setOpen(true),
      },
      {
        id: "act:org",
        group: "快捷指令",
        title: "切换机构",
        sub: `当前：${s.orgName}`,
        icon: <ApartmentOutlined />,
        keys: "jg org qiehuan 切换 机构 组织",
        run: () => {
          requestAnimationFrame(() => {
            const el = document.querySelector<HTMLElement>(".shell-org .ant-select-selector, .shell-org input");
            el?.focus();
            el?.click();
          });
        },
      },
      {
        id: "act:home",
        group: "快捷指令",
        title: "回到工作台",
        sub: "快捷键 Ctrl+1",
        icon: <ThunderboltOutlined />,
        keys: "gzt home 工作台 首页",
        run: () => onOpen("home"),
      },
    ];
    for (const a of actions) {
      if (match(a.title, a.sub, a.keys)) out.push(a);
    }

    // 2. 模块跳转（按当前机构权限过滤，含内置模块与链接模块）
    const seen = new Set<ItemKey>();
    const allModules: ItemKey[] = [
      ...(Object.keys(MODULES) as ModuleKey[]).filter((k) => moduleAllowed(s, k)),
      ...(names.raw.links ?? []).map((l) => l.key),
    ];
    for (const k of allModules) {
      if (seen.has(k)) continue;
      seen.add(k);
      const label = names.module(k);
      const def = isLink(k) ? undefined : MODULES[k];
      if (!match(label, def?.label, def?.desc, isLink(k) ? undefined : ALIASES[k])) continue;
      out.push({
        id: `mod:${k}`,
        group: "模块",
        title: label,
        sub: isLink(k) ? names.link(k)?.url : def?.desc,
        icon: <ItemIcon k={k} />,
        run: () => onOpen(k),
      });
    }

    // 以下实体仅在有关键词时展示，避免空输入时列表过长
    if (kw) {
      const data = guide?.data;
      // 3. 雷达设备
      if (data?.radars.length && moduleAllowed(s, "devices")) {
        let count = 0;
        for (const r of data.radars) {
          if (!match(r.deviceName, r.sn, r.roomName, r.realName)) continue;
          out.push({
            id: `dev:${r.id}`,
            group: "设备",
            title: r.deviceName || r.sn,
            sub: [r.sn, r.roomName || "未绑定房间", r.realName].filter(Boolean).join(" · "),
            badge: r.isDisabled ? "停用" : r.isOnline ? "在线" : "离线",
            icon: <HddOutlined />,
            run: () => guide?.go({ nav: "devices", id: r.id }),
          });
          if (++count >= ENTITY_LIMIT) break;
        }
      }

      // 4. 房间
      if (data?.rooms.length && moduleAllowed(s, "rooms")) {
        let count = 0;
        for (const rm of data.rooms) {
          if (!match(rm.roomName, rm.buildingName, rm.floorName)) continue;
          out.push({
            id: `room:${rm.id}`,
            group: "房间",
            title: rm.roomName,
            sub: [rm.buildingName, rm.floorName].filter(Boolean).join(" · ") || "房间诊断",
            icon: <HomeOutlined />,
            run: () => guide?.go({ nav: "rooms", id: rm.id }),
          });
          if (++count >= ENTITY_LIMIT) break;
        }
      }

      // 5. 长者（按需缓存）
      if (members?.length && canMembers) {
        let count = 0;
        for (const m of members) {
          if (!match(m.realName, m.phoneNumber)) continue;
          const gender = m.gender === 1 ? "男" : m.gender === 2 ? "女" : undefined;
          out.push({
            id: `mem:${m.id}`,
            group: "长者",
            title: m.realName,
            sub: [gender, m.age ? `${m.age} 岁` : undefined, m.phoneNumber].filter(Boolean).join(" · ") || "长者档案",
            icon: <TeamOutlined />,
            run: () => guide?.go({ nav: "members", id: m.id }),
          });
          if (++count >= ENTITY_LIMIT) break;
        }
      }
    }

    return out;
  }, [q, s, names, guide, members, canMembers, onOpen]);

  useEffect(() => {
    setIdx((cur) => (items.length ? Math.min(cur, items.length - 1) : 0));
  }, [items.length]);

  function exec(item?: CmdItem) {
    if (!item) return;
    onClose();
    item.run();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!items.length) return;
      const next = (idx + 1) % items.length;
      setIdx(next);
      requestAnimationFrame(() => listRef.current?.querySelector(`[data-cmd="${next}"]`)?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      const next = (idx - 1 + items.length) % items.length;
      setIdx(next);
      requestAnimationFrame(() => listRef.current?.querySelector(`[data-cmd="${next}"]`)?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "Enter") {
      e.preventDefault();
      exec(items[idx]);
    }
  }

  // 按 group 分段展示，保留全局扁平索引
  const grouped = useMemo(() => {
    const sections: { group: CmdItem["group"]; rows: { item: CmdItem; flatIndex: number }[] }[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const last = sections[sections.length - 1];
      if (last && last.group === item.group) last.rows.push({ item, flatIndex: i });
      else sections.push({ group: item.group, rows: [{ item, flatIndex: i }] });
    }
    return sections;
  }, [items]);

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={580}
      className="cmd-modal"
      styles={{ body: { padding: 0 } }}
      destroyOnHidden
    >
      <div className="cmd-box" onKeyDown={onKeyDown}>
        <div className="cmd-input-wrap">
          <Input
            ref={inputRef}
            variant="borderless"
            size="large"
            allowClear
            prefix={<SearchOutlined style={{ color: "var(--rc-text-muted)" }} />}
            placeholder="搜索模块、设备名 / SN、房间、长者或快捷指令…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
          />
          {loadingMembers && <Spin size="small" />}
        </div>
        <div className="cmd-list" ref={listRef} role="listbox" aria-label="全局搜索结果">
          {!items.length ? (
            <div className="cmd-empty">没有找到与「{q}」匹配的内容</div>
          ) : (
            grouped.map((sec) => (
              <div key={sec.group} className="cmd-sec">
                <div className="cmd-sec-title">{sec.group}</div>
                {sec.rows.map(({ item, flatIndex }) => (
                  <button
                    key={item.id}
                    type="button"
                    data-cmd={flatIndex}
                    role="option"
                    aria-selected={flatIndex === idx}
                    className={`cmd-item${flatIndex === idx ? " on" : ""}`}
                    onMouseEnter={() => setIdx(flatIndex)}
                    onClick={() => exec(item)}
                  >
                    <span className="cmd-item-icon">{item.icon}</span>
                    <span className="cmd-item-main">
                      <b>{item.title}</b>
                      {item.sub && <small>{item.sub}</small>}
                    </span>
                    {item.badge && <span className={`cmd-badge${item.badge === "在线" ? " ok" : item.badge === "离线" ? " off" : ""}`}>{item.badge}</span>}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
        <div className="cmd-foot">
          <span>↑↓ 选择 · Enter 直达 · Esc 关闭</span>
          {!q.trim() && <span>输入 ≥2 个字可同时搜长者</span>}
        </div>
      </div>
    </Modal>
  );
}
