import { useCallback, useEffect, useMemo, useState } from "react";
import { App, Button, Empty, Modal, Segmented, Table, Tabs, Tag } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DownloadOutlined } from "@ant-design/icons";
import { getAllGaitStepData, getGaitImuPage, type GaitImuRow, type GaitStepRow } from "../api/gait";
import { saveBlob, writeXlsx } from "../members/xlsx";
import { num } from "./reportModel";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const FOOT_LABEL = (role?: number) => (role === 0 ? "左脚" : role === 1 ? "右脚" : "-");
const FOOT_TAG = (role?: number) => (
  <Tag color={role === 0 ? "blue" : role === 1 ? "cyan" : undefined}>{FOOT_LABEL(role)}</Tag>
);

type FootFilter = "all" | "0" | "1";

/** 单步步态明细 + 原始 IMU 数据只读查看与 Excel 导出弹窗 */
export function StepDataModal({
  segmentId,
  title,
  initialTab = "steps",
  open,
  onClose,
}: {
  segmentId: string;
  title?: string;
  initialTab?: "steps" | "imu";
  open: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [tab, setTab] = useState<"steps" | "imu">(initialTab);
  const [foot, setFoot] = useState<FootFilter>("all");

  // 单步步态
  const [steps, setSteps] = useState<GaitStepRow[]>();
  const [stepLoading, setStepLoading] = useState(false);

  // IMU 原始数据（分页按需取）
  const [imuRows, setImuRows] = useState<GaitImuRow[]>([]);
  const [imuTotal, setImuTotal] = useState(0);
  const [imuPage, setImuPage] = useState(1);
  const [imuPageSize, setImuPageSize] = useState(50);
  const [imuLoading, setImuLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setFoot("all");
      setImuPage(1);
    }
  }, [open, initialTab, segmentId]);

  useEffect(() => {
    if (!open || !segmentId) return;
    let dead = false;
    setStepLoading(true);
    setSteps(undefined);
    getAllGaitStepData(segmentId).then(
      (rows) => !dead && setSteps(rows),
      (e) => {
        if (dead) return;
        setSteps([]);
        message.error(`加载单步步态失败：${errText(e)}`);
      },
    ).finally(() => !dead && setStepLoading(false));
    return () => {
      dead = true;
    };
  }, [open, segmentId, message]);

  const loadImu = useCallback(
    async (page: number, size: number, f: FootFilter) => {
      if (!segmentId) return;
      setImuLoading(true);
      try {
        const role = f === "0" ? 0 : f === "1" ? 1 : undefined;
        const r = await getGaitImuPage(segmentId, page, size, role);
        setImuRows(r.rows);
        setImuTotal(r.total);
      } catch (e) {
        message.error(`加载 IMU 数据失败：${errText(e)}`);
      } finally {
        setImuLoading(false);
      }
    },
    [segmentId, message],
  );

  useEffect(() => {
    if (!open || tab !== "imu") return;
    loadImu(imuPage, imuPageSize, foot);
  }, [open, tab, imuPage, imuPageSize, foot, loadImu]);

  const shownSteps = useMemo(() => {
    const list = steps ?? [];
    return foot === "all" ? list : list.filter((r) => String(r.role) === foot);
  }, [steps, foot]);

  const stepSummary = useMemo(() => {
    const list = steps ?? [];
    const left = list.filter((r) => r.role === 0).length;
    const right = list.filter((r) => r.role === 1).length;
    const lens = list.map((r) => r.strideLength).filter((v): v is number => v != null && Number.isFinite(v));
    const heights = list.map((r) => r.stepHeight).filter((v): v is number => v != null && Number.isFinite(v));
    const avgLen = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length / 10 : undefined;
    const avgH = heights.length ? heights.reduce((a, b) => a + b, 0) / heights.length : undefined;
    return { total: list.length, left, right, avgLen, avgH };
  }, [steps]);

  function exportExcel() {
    if (tab === "steps") {
      if (!shownSteps.length) return void message.warning("没有可导出的单步数据");
      const rows = [
        [
          "序号",
          "脚别",
          "步数序号",
          "绝对时间",
          "步幅(cm)",
          "步幅时间(ms)",
          "步速(m/s)",
          "步高(cm)",
          "支撑相(%)",
          "摆动相(%)",
          "步进角(°)",
          "内/外翻角(°)",
          "摆动幅度(cm)",
          "冲击加速度(m/s²)",
          "推进加速度(m/s²)",
          "抬起时间(ms)",
          "落下时间(ms)",
          "离地时间(ms)",
          "着地时间(ms)",
        ],
        ...shownSteps.map((r, i) => [
          String(i + 1),
          FOOT_LABEL(r.role),
          num(r.stepId, 0),
          r.timestamp ?? "",
          r.strideLength != null ? num(r.strideLength / 10, 1) : "",
          num(r.strideTime, 0),
          r.stepSpeed != null ? num(r.stepSpeed / 1000, 2) : "",
          num(r.stepHeight, 1),
          num(r.stancePhase, 1),
          num(r.swingPhase, 1),
          num(r.stepAngle, 1),
          num(r.rotationAngle, 1),
          num(r.swingAmplitude, 1),
          num(r.impactAccel, 2),
          num(r.pushAccel, 2),
          num(r.liftTime, 0),
          num(r.fallTime, 0),
          num(r.launchTime, 0),
          num(r.landTime, 0),
        ]),
      ];
      const blob = writeXlsx([{ name: "单步步态明细", rows, header: true, textColumns: true }]);
      saveBlob(blob, `步态单步明细-${(title || segmentId.slice(0, 8)).replace(/[\\/:*?"<>|]/g, "_")}.xlsx`);
      message.success(`已导出 ${shownSteps.length} 条单步数据`);
    } else {
      if (!imuRows.length) return void message.warning("当前页没有 IMU 数据");
      const rows = [
        ["脚别", "设备时间", "时间戳(μs)", "ax", "ay", "az", "gx", "gy", "gz", "qx", "qy", "qz", "qw", "原始ax", "原始ay", "原始az", "温度(℃)"],
        ...imuRows.map((r) => [
          FOOT_LABEL(r.role),
          r.deviceTime ?? "",
          num(r.timestamp, 0),
          num(r.ax, 4),
          num(r.ay, 4),
          num(r.az, 4),
          num(r.gx, 3),
          num(r.gy, 3),
          num(r.gz, 3),
          num(r.qx, 4),
          num(r.qy, 4),
          num(r.qz, 4),
          num(r.qw, 4),
          num(r.rawAx, 4),
          num(r.rawAy, 4),
          num(r.rawAz, 4),
          num(r.temperature, 1),
        ]),
      ];
      const blob = writeXlsx([{ name: `IMU第${imuPage}页`, rows, header: true, textColumns: true }]);
      saveBlob(blob, `IMU数据-${(title || segmentId.slice(0, 8)).replace(/[\\/:*?"<>|]/g, "_")}-p${imuPage}.xlsx`);
      message.success(`已导出当前页 ${imuRows.length} 条 IMU 数据`);
    }
  }

  const stepCols: ColumnsType<GaitStepRow> = [
    { title: "脚别", dataIndex: "role", width: 72, fixed: "left", render: FOOT_TAG },
    { title: "步序", dataIndex: "stepId", width: 64, fixed: "left" },
    { title: "绝对时间", dataIndex: "timestamp", width: 190 },
    { title: "步幅(cm)", dataIndex: "strideLength", width: 92, render: (v?: number) => (v != null ? num(v / 10, 1) : "-") },
    { title: "步幅时间(ms)", dataIndex: "strideTime", width: 108, render: (v?: number) => num(v, 0) },
    { title: "步速(m/s)", dataIndex: "stepSpeed", width: 92, render: (v?: number) => (v != null ? num(v / 1000, 2) : "-") },
    { title: "步高(cm)", dataIndex: "stepHeight", width: 88, render: (v?: number) => num(v, 1) },
    { title: "支撑相(%)", dataIndex: "stancePhase", width: 92, render: (v?: number) => num(v, 1) },
    { title: "摆动相(%)", dataIndex: "swingPhase", width: 92, render: (v?: number) => num(v, 1) },
    { title: "步进角(°)", dataIndex: "stepAngle", width: 88, render: (v?: number) => num(v, 1) },
    { title: "旋转角(°)", dataIndex: "rotationAngle", width: 88, render: (v?: number) => num(v, 1) },
    { title: "摆动幅度(cm)", dataIndex: "swingAmplitude", width: 108, render: (v?: number) => num(v, 1) },
    { title: "冲击加速度", dataIndex: "impactAccel", width: 102, render: (v?: number) => num(v, 2) },
    { title: "推进加速度", dataIndex: "pushAccel", width: 102, render: (v?: number) => num(v, 2) },
    { title: "抬起/落下(ms)", key: "lf", width: 120, render: (_, r) => `${num(r.liftTime, 0)} / ${num(r.fallTime, 0)}` },
    { title: "离地/着地(ms)", key: "ll", width: 120, render: (_, r) => `${num(r.launchTime, 0)} / ${num(r.landTime, 0)}` },
  ];

  const imuCols: ColumnsType<GaitImuRow> = [
    { title: "脚别", dataIndex: "role", width: 70, fixed: "left", render: FOOT_TAG },
    { title: "设备时间", dataIndex: "deviceTime", width: 190 },
    { title: "时间戳(μs)", dataIndex: "timestamp", width: 110 },
    { title: "加速度 X/Y/Z", key: "a", width: 190, render: (_, r) => `${num(r.ax, 3)}, ${num(r.ay, 3)}, ${num(r.az, 3)}` },
    { title: "角速度 X/Y/Z", key: "g", width: 180, render: (_, r) => `${num(r.gx, 2)}, ${num(r.gy, 2)}, ${num(r.gz, 2)}` },
    { title: "四元数 X/Y/Z/W", key: "q", width: 220, render: (_, r) => `${num(r.qx, 3)}, ${num(r.qy, 3)}, ${num(r.qz, 3)}, ${num(r.qw, 3)}` },
    { title: "原始加速度", key: "ra", width: 180, render: (_, r) => `${num(r.rawAx, 2)}, ${num(r.rawAy, 2)}, ${num(r.rawAz, 2)}` },
    { title: "温度(℃)", dataIndex: "temperature", width: 84, render: (v?: number) => num(v, 1) },
  ];

  return (
    <Modal
      open={open}
      width={1060}
      title={`采集明细：${title || segmentId.slice(0, 8)}`}
      footer={null}
      onCancel={onClose}
      destroyOnHidden
    >
      <div className="gait-modal-toolbar">
        <Segmented
          size="small"
          value={foot}
          onChange={(v) => {
            setFoot(v as FootFilter);
            setImuPage(1);
          }}
          options={[
            { value: "all", label: "全部" },
            { value: "0", label: `左脚${steps ? ` (${stepSummary.left})` : ""}` },
            { value: "1", label: `右脚${steps ? ` (${stepSummary.right})` : ""}` },
          ]}
        />
        {tab === "steps" && stepSummary.total > 0 && (
          <span className="muted small">
            共 {stepSummary.total} 步 · 平均步幅 {num(stepSummary.avgLen, 1)} cm · 平均步高 {num(stepSummary.avgH, 1)} cm
          </span>
        )}
        {tab === "imu" && imuTotal > 0 && <span className="muted small">共 {imuTotal} 帧原始 IMU（分页加载）</span>}
        <span style={{ flex: 1 }} />
        <Button size="small" icon={<DownloadOutlined />} onClick={exportExcel}>
          导出 Excel
        </Button>
      </div>
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as "steps" | "imu")}
        items={[
          {
            key: "steps",
            label: `单步步态明细${steps ? ` (${steps.length})` : ""}`,
            children:
              !stepLoading && !shownSteps.length ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有单步步态数据" />
              ) : (
                <Table<GaitStepRow>
                  size="small"
                  rowKey={(r, i) => `${r.role}-${r.stepId}-${r.timestamp}-${i}`}
                  loading={stepLoading}
                  dataSource={shownSteps}
                  columns={stepCols}
                  scroll={{ x: 1620, y: 420 }}
                  pagination={{ defaultPageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100], hideOnSinglePage: true }}
                />
              ),
          },
          {
            key: "imu",
            label: "原始 IMU 数据",
            children: (
              <Table<GaitImuRow>
                size="small"
                rowKey={(r, i) => `${r.role}-${r.timestamp}-${i}`}
                loading={imuLoading}
                dataSource={imuRows}
                columns={imuCols}
                scroll={{ x: 1240, y: 420 }}
                locale={{ emptyText: "没有 IMU 原始数据" }}
                pagination={{
                  current: imuPage,
                  pageSize: imuPageSize,
                  total: imuTotal,
                  showSizeChanger: true,
                  pageSizeOptions: [20, 50, 100],
                  showTotal: (t) => `共 ${t} 帧`,
                  onChange: (p, s) => {
                    setImuPage(p);
                    setImuPageSize(s);
                  },
                }}
              />
            ),
          },
        ]}
      />
    </Modal>
  );
}
