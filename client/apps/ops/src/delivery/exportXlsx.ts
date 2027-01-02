import {
  DELIVERY_CONCLUSION_META,
  PROJECT_STAGE_META,
  SURVEY_CONCLUSION_META,
  type DeliveryProject,
  type DerivedProjectPoint,
  type FieldSurveySummary,
  type PointAcceptanceSummary,
  type ProjectAcceptanceSummary,
  type ProjectPointStats,
} from "@radar/setup/api/delivery";
import type { Building, Floor } from "@radar/setup/api/space";
import { saveBlob, writeXlsx, type SheetSpec } from "../members/xlsx";
import {
  formatDateTime,
  formatPlace,
  formatProjectScope,
  mountTypeLabel,
  networkLabel,
  powerLabel,
  sanitizeFileName,
  sceneLabel,
} from "./labels";

export interface DeliveryExportInput {
  orgName: string;
  /** 为空表示导出全机构全部实施交付档案 */
  project?: DeliveryProject;
  projects: DeliveryProject[];
  spaces?: { buildings: Building[]; floors: Floor[] };
  surveys: FieldSurveySummary[];
  /** 单项目模式下的聚合点位（含待验收与已验收）；全机构模式下为空数组 */
  projectPoints?: DerivedProjectPoint[];
  /** 点位验收摘要（全机构模式为全部，单项目模式为未归入活跃设备清单的历史/补充点位） */
  pointAcceptances: PointAcceptanceSummary[];
  projectAcceptances: ProjectAcceptanceSummary[];
  stats?: ProjectPointStats;
}

/** 构造 4 张工作表的实施交付台账（纯函数，便于单测验证） */
export function buildDeliveryWorkbookSheets(input: DeliveryExportInput): SheetSpec[] {
  const projById = new Map(input.projects.map((p) => [p.id, p]));
  const paByProj = new Map(input.projectAcceptances.map((a) => [a.projectId, a]));

  // Sheet 1: 项目概况
  const overviewTargets = input.project ? [input.project] : input.projects;
  const overviewRows: string[][] = [
    ["项目编码", "项目名称", "所属机构", "覆盖范围", "当前阶段", "联系人", "联系电话", "现场地址", "勘察记录数", "点位验收进度", "总验收编号", "总验收结论", "更新时间", "备注"],
  ];
  if (overviewTargets.length) {
    for (const p of overviewTargets) {
      const pa = paByProj.get(p.id);
      const srvCount = input.surveys.filter((s) => s.projectId === p.id).length;
      const progressText =
        input.project && input.project.id === p.id && input.stats
          ? `${input.stats.passedPoints} / ${input.stats.totalPoints}（${input.stats.completionRate}%）`
          : pa
            ? `${pa.passedPoints} / ${pa.totalPoints}`
            : `${input.pointAcceptances.filter((a) => a.projectId === p.id && a.passed).length} 处已通过`;
      overviewRows.push([
        p.code,
        p.name,
        p.orgName || input.orgName,
        formatProjectScope(p, input.spaces),
        PROJECT_STAGE_META[p.stage].label,
        p.contactName || "",
        p.contactPhone || "",
        p.address || "",
        String(srvCount),
        progressText,
        pa?.reportNo || "",
        pa ? DELIVERY_CONCLUSION_META[pa.result].label : "待总验收",
        formatDateTime(p.updatedAt),
        p.remarks || "",
      ]);
    }
  } else {
    overviewRows.push([
      "—",
      `${input.orgName}（全机构档案）`,
      input.orgName,
      "全机构范围",
      "—",
      "",
      "",
      "",
      String(input.surveys.length),
      `${input.pointAcceptances.filter((a) => a.passed).length} / ${input.pointAcceptances.length} 已通过`,
      "",
      input.projectAcceptances.length ? `${input.projectAcceptances.length} 份已归档` : "待总验收",
      "",
      "",
    ]);
  }

  // Sheet 2: 现场勘察记录
  const surveyRows: string[][] = [
    ["档案编号", "所属项目", "位置", "空间场景", "推荐安装", "推荐高度(m)", "供电条件", "网络类型", "干扰源数", "勘察结论", "照片数", "勘察人", "勘察时间"],
    ...input.surveys.map((s) => [
      s.recordNo,
      projById.get(s.projectId)?.name ?? s.projectId,
      formatPlace(s),
      sceneLabel(s.scenePreset),
      mountTypeLabel(s.mountType),
      s.recommendedMountHeightM != null ? String(s.recommendedMountHeightM) : "",
      powerLabel(s.powerCondition),
      networkLabel(s.networkType),
      String(s.interferenceCount),
      SURVEY_CONCLUSION_META[s.conclusion].label,
      String(s.photoCount),
      s.surveyorName,
      formatDateTime(s.surveyedAt),
    ]),
  ];

  // Sheet 3: 点位验收明细
  const pointRows: string[][] = [
    ["位置", "设备名称", "雷达 SN", "在线状态", "验收状态", "验收单号", "倾角核验", "照片数", "所属项目", "实施人", "客户签收人", "验收时间"],
  ];
  const coveredAccIds = new Set<string>();
  for (const pt of input.projectPoints ?? []) {
    const acc = pt.acceptance;
    if (acc) coveredAccIds.add(acc.id);
    const prjName =
      (acc?.projectId && projById.get(acc.projectId)?.name) ||
      input.project?.name ||
      "";
    pointRows.push([
      formatPlace(pt),
      pt.deviceName || acc?.deviceName || "",
      pt.sn || acc?.sn || "",
      pt.sn ? (pt.online ? "在线" : "离线") : "未装机",
      acc ? DELIVERY_CONCLUSION_META[acc.result].label : "待验收",
      acc?.reportNo || "",
      acc?.anglePass === true ? "达标" : acc?.anglePass === false ? "超差" : "—",
      String(acc?.photoCount ?? 0),
      prjName,
      acc?.installerName || "",
      acc?.customerName || "",
      acc ? formatDateTime(acc.acceptedAt) : "",
    ]);
  }
  for (const acc of input.pointAcceptances) {
    if (coveredAccIds.has(acc.id)) continue;
    pointRows.push([
      formatPlace(acc),
      acc.deviceName || "",
      acc.sn || "",
      "—",
      DELIVERY_CONCLUSION_META[acc.result].label,
      acc.reportNo,
      acc.anglePass === true ? "达标" : acc.anglePass === false ? "超差" : "—",
      String(acc.photoCount),
      (acc.projectId && projById.get(acc.projectId)?.name) || "未归属项目",
      acc.installerName,
      acc.customerName || "",
      formatDateTime(acc.acceptedAt),
    ]);
  }

  // Sheet 4: 项目总验收
  const paRows: string[][] = [
    ["总验收编号", "所属项目", "验收结论", "总点位数", "已验收数", "通过点位数", "完成率", "附件照片数", "实施负责人", "客户签收人", "验收时间"],
    ...input.projectAcceptances.map((a) => {
      const rate = a.totalPoints > 0 ? `${Math.round((a.passedPoints / a.totalPoints) * 100)}%` : "0%";
      return [
        a.reportNo,
        projById.get(a.projectId)?.name ?? a.projectId,
        DELIVERY_CONCLUSION_META[a.result].label,
        String(a.totalPoints),
        String(a.acceptedPoints),
        String(a.passedPoints),
        rate,
        String(a.photoCount),
        a.installerName,
        a.customerName,
        formatDateTime(a.acceptedAt),
      ];
    }),
  ];

  return [
    {
      name: "项目概况",
      rows: overviewRows,
      widths: [18, 22, 18, 20, 14, 12, 15, 24, 12, 18, 18, 14, 18, 24],
      header: true,
      textColumns: true,
    },
    {
      name: "现场勘察记录",
      rows: surveyRows,
      widths: [18, 18, 22, 14, 10, 12, 16, 14, 10, 14, 10, 12, 18],
      header: true,
      textColumns: true,
    },
    {
      name: "点位验收明细",
      rows: pointRows,
      widths: [22, 18, 18, 10, 14, 18, 10, 10, 18, 12, 12, 18],
      header: true,
      textColumns: true,
    },
    {
      name: "项目总验收",
      rows: paRows,
      widths: [18, 22, 14, 10, 10, 12, 10, 12, 14, 14, 18],
      header: true,
      textColumns: true,
    },
  ];
}

export function exportDeliveryWorkbook(input: DeliveryExportInput): string {
  const sheets = buildDeliveryWorkbookSheets(input);
  const blob = writeXlsx(sheets);
  const dateTag = new Date().toISOString().slice(0, 10);
  const title = input.project ? `${input.project.name}-实施验收台账` : `${input.orgName}-全机构实施验收台账`;
  const fileName = `${sanitizeFileName(title)}-${dateTag}.xlsx`;
  saveBlob(blob, fileName);
  return fileName;
}
