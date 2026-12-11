import { useEffect, useState } from "react";
import { Button, InputNumber, Popconfirm, Select, Space, Tooltip } from "antd";
import { CloseOutlined, DeleteOutlined, DisconnectOutlined, FormatPainterOutlined, PlusOutlined } from "@ant-design/icons";
import type { Radar, RoomDevice } from "../api/device";
import { getRoomDesign, radarElements, roomSize, type Room, type RoomDesign } from "../api/room";
import type { BedRow } from "../api/space";
import RoomPlan from "../rooms/RoomPlan";
import DecorDialog from "../rooms/furniture/DecorDialog";
import { isDecor } from "../rooms/furniture/catalog";
import { useRefreshOn, type Topic } from "../workspace/dataChange";
import { PermButton, usePerm } from "../workspace/Perm";
import EditableText from "./EditableText";

const occupied = (b: BedRow) => b.bedStatus === 2 || !!b.realName;

/** 楼宇页右侧的房间面板：改名、改尺寸、装修（摆家具）、管床位（空床直接办入住、给床位绑本房间的设备），看绑了哪些雷达 */
const DESIGN: Topic[] = ["design"];

export default function RoomPanel({
  room,
  place,
  beds,
  radars,
  roomDevices,
  onClose,
  onRename,
  onResize,
  onAddBed,
  onRenameBed,
  onSetBedNumber,
  onDeleteBed,
  onBatchDeleteBeds,
  onCheckIn,
  onBindBedDevice,
  onUnbindBedDevice,
  onDelete,
}: {
  room: Room;
  place: string;
  beds: BedRow[];
  radars: Radar[];
  /** 房间里的设备和它们绑的床位（/api/room/radars），还没取到时为 undefined */
  roomDevices?: RoomDevice[];
  onClose: () => void;
  onRename: (name: string) => Promise<void>;
  onResize: (width: number, long: number) => Promise<void>;
  onAddBed: () => Promise<void>;
  onRenameBed: (b: BedRow, name: string) => Promise<void>;
  onSetBedNumber: (b: BedRow, bedNumber: number) => Promise<void>;
  onDeleteBed: (b: BedRow) => Promise<void>;
  onBatchDeleteBeds?: () => void;
  onCheckIn: (b: BedRow) => void;
  onBindBedDevice: (b: BedRow, deviceId: string) => Promise<void>;
  onUnbindBedDevice: (b: BedRow, d: RoomDevice) => Promise<void>;
  onDelete: () => void;
}) {
  const [w, setW] = useState(room.roomWidth ?? 4);
  const [l, setL] = useState(room.roomLong ?? 4);
  const [busy, setBusy] = useState<string>();
  const { allowed: canEditRoom } = usePerm("BASIC_INFO_ROOM:update");
  const { allowed: canDelBed } = usePerm("BASIC_INFO_BED:delete");
  const { allowed: canBindBed } = usePerm(["BASIC_INFO_BED:update", "DEVICE_RADAR_MANAGE:update"]);
  useEffect(() => {
    setW(room.roomWidth ?? 4);
    setL(room.roomLong ?? 4);
  }, [room.id, room.roomWidth, room.roomLong]);
  const sizeChanged = w !== (room.roomWidth ?? 4) || l !== (room.roomLong ?? 4);
  // 装修预览用的房间布置：换房间、改尺寸后重取
  const [design, setDesign] = useState<RoomDesign | null>();
  const [decor, setDecor] = useState(false);
  useEffect(() => {
    let live = true;
    setDesign(undefined);
    getRoomDesign(room.id).then(
      (d) => live && setDesign(d ?? null),
      () => live && setDesign(null),
    );
    return () => {
      live = false;
    };
  }, [room.id, room.roomWidth, room.roomLong]);
  // 房间诊断、设备管理里改了布置（放雷达、装修）：不清空预览，重取后换上
  useRefreshOn(DESIGN, () => getRoomDesign(room.id).then((d) => setDesign(d ?? null), () => {}));
  const furnitureCount = design ? (design.elements ?? []).filter(isDecor).length : 0;

  const wrap = (key: string, fn: () => Promise<void>) => async () => {
    setBusy(key);
    try {
      await fn();
    } catch {
      // 错误由调用方提示
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <aside className="space-panel">
      <div className="space-panel-head">
        <EditableText key={room.id} value={room.roomName} onSave={onRename} className="space-panel-title" />
        <Button type="text" size="small" icon={<CloseOutlined />} onClick={onClose} title="关闭" />
      </div>
      <div className="muted small">{place}</div>

      <h3>尺寸</h3>
      <Space size={6} wrap>
        宽
        <InputNumber size="small" min={1} max={50} step={0.1} disabled={!canEditRoom} value={w} onChange={(v) => v !== null && setW(v)} style={{ width: 72 }} />
        长
        <InputNumber size="small" min={1} max={50} step={0.1} disabled={!canEditRoom} value={l} onChange={(v) => v !== null && setL(v)} style={{ width: 72 }} />
        <span className="muted small">米</span>
        {sizeChanged && (
          <PermButton perm="BASIC_INFO_ROOM:update" size="small" type="primary" loading={busy === "size"} onClick={wrap("size", () => onResize(w, l))}>
            保存
          </PermButton>
        )}
      </Space>
      <div className="muted small space-hint">只改房间外框，里面的家具和区域位置不动</div>

      <h3>
        装修 {design && <span className="muted">{furnitureCount ? `${furnitureCount} 件家具` : "还没摆家具"}</span>}
      </h3>
      <button type="button" className="space-decor" disabled={!canEditRoom} onClick={() => canEditRoom && setDecor(true)} title={canEditRoom ? "打开装修，在房间里摆床、沙发、马桶等家具" : "当前账号无房间编辑权限"}>
        {design ? (
          <RoomPlan
            design={design}
            size={roomSize(design, room)}
            radars={radarElements(design).map((e) => ({ sn: e.sn ?? e.id ?? "", label: "", config: e.qingLanConfig, element: e }))}
            className="space-decor-plan"
          />
        ) : (
          <span className="muted small">{design === null ? "房间布置读不到" : "加载中…"}</span>
        )}
      </button>
      <PermButton perm="BASIC_INFO_ROOM:update" size="small" icon={<FormatPainterOutlined />} onClick={() => setDecor(true)}>
        装修
      </PermButton>
      {decor && <DecorDialog room={room} design={design ?? undefined} onClose={() => setDecor(false)} onSaved={setDesign} />}

      <h3>
        床位 <span className="muted">{beds.length}</span>
      </h3>
      <ul className="space-beds-list" data-spot="beds" data-room={room.id}>
        {beds.map((b) => {
          const onBed = roomDevices?.filter((d) => d.bedId === b.id) ?? [];
          const free = roomDevices?.filter((d) => !d.bedId) ?? [];
          return (
            <li key={b.id} className="space-bed-row">
              <div className="space-bed-line">
                <EditableText value={b.bedName} onSave={(v) => onRenameBed(b, v)} className="grow" />
                <BedNumberPill bed={b} onSave={(n) => onSetBedNumber(b, n)} />
                {occupied(b) ? (
                  <span className="space-who">{b.realName ?? "已入住"}</span>
                ) : (
                  <PermButton perm={["BASIC_INFO_MEMBER:update", "BASIC_INFO_MEMBER:bed-adjust"]} type="link" size="small" className="space-checkin" onClick={() => onCheckIn(b)}>
                    入住
                  </PermButton>
                )}
                {occupied(b) ? (
                  <Tooltip title="有人入住，先办理退住再删">
                    <Button type="text" size="small" icon={<DeleteOutlined />} disabled />
                  </Tooltip>
                ) : (
                  <Popconfirm
                    title={`删除床位"${b.bedName}"？`}
                    description={b.deviceCount ? `会解绑 ${b.deviceCount} 台设备` : undefined}
                    okText="删除"
                    okButtonProps={{ danger: true }}
                    disabled={!canDelBed}
                    onConfirm={() => onDeleteBed(b)}
                  >
                    <PermButton perm="BASIC_INFO_BED:delete" type="text" size="small" icon={<DeleteOutlined />} title="删除床位" />
                  </Popconfirm>
                )}
              </div>
              <div className="space-bed-line small">
                {onBed.map((d) => (
                  <span key={d.deviceId} className="space-bed-dev">
                    {d.deviceName || d.sn}
                    {canBindBed && (
                      <Popconfirm title={`从床位上解绑"${d.deviceName || d.sn}"？`} description="设备仍留在这个房间" okText="解绑" onConfirm={() => onUnbindBedDevice(b, d)}>
                        <DisconnectOutlined className="space-bed-x" title="从床位解绑" />
                      </Popconfirm>
                    )}
                  </span>
                ))}
                {onBed.length === 0 &&
                  (roomDevices === undefined ? null : free.length ? (
                    <Select
                      size="small"
                      variant="borderless"
                      className="space-bed-pick"
                      placeholder="+ 绑床位设备"
                      value={null}
                      disabled={!canBindBed}
                      loading={busy === `dev-${b.id}`}
                      popupMatchSelectWidth={false}
                      onChange={(v: string) => v && wrap(`dev-${b.id}`, () => onBindBedDevice(b, v))()}
                      options={free.map((d) => ({ value: d.deviceId, label: `${d.deviceName || d.sn} · ${d.sn.slice(-6)}` }))}
                    />
                  ) : (
                    <span className="muted">没有床位设备</span>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>
      <Space size={6} wrap>
        <PermButton perm="BASIC_INFO_BED:add" size="small" icon={<PlusOutlined />} loading={busy === "bed"} onClick={wrap("bed", onAddBed)}>
          加一张床
        </PermButton>
        {onBatchDeleteBeds && beds.filter((b) => !occupied(b)).length >= 2 && (
          <PermButton perm="BASIC_INFO_BED:delete" size="small" danger icon={<DeleteOutlined />} onClick={onBatchDeleteBeds}>
            批量删空床
          </PermButton>
        )}
      </Space>

      <h3>
        雷达 <span className="muted">{radars.length}</span>
      </h3>
      {radars.length ? (
        <ul className="space-radars">
          {radars.map((d) => (
            <li key={d.id}>
              <i className={`dot ${d.isDisabled ? "disabled" : d.isOnline ? "online" : "offline"}`} />
              <span className="grow">{d.deviceName}</span>
              <span className="mono muted">{d.sn}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="muted small">还没绑雷达，到"设备"页给雷达选安装位置</div>
      )}

      <div className="grow" />
      <PermButton perm="BASIC_INFO_ROOM:delete" danger icon={<DeleteOutlined />} onClick={onDelete} className="space-panel-del">
        删除房间
      </PermButton>
    </aside>
  );
}

/** 床位号原地编辑徽标：影响平台「实时监护」排序与卡片显示 */
function BedNumberPill({ bed, onSave }: { bed: BedRow; onSave: (n: number) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState<number | null>(bed.bedNumber && bed.bedNumber > 0 ? bed.bedNumber : null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editing) setVal(bed.bedNumber && bed.bedNumber > 0 ? bed.bedNumber : null);
  }, [bed.bedNumber, editing]);

  async function commit() {
    if (busy) return;
    if (val === null || !Number.isInteger(val) || val < 1 || val === bed.bedNumber) {
      setEditing(false);
      setVal(bed.bedNumber && bed.bedNumber > 0 ? bed.bedNumber : null);
      return;
    }
    setBusy(true);
    try {
      await onSave(val);
      setEditing(false);
    } catch {
      // 错误由调用方提示，留在输入框便于改号重试
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <InputNumber
        size="small"
        autoFocus
        min={1}
        max={999999}
        precision={0}
        disabled={busy}
        placeholder="床位号"
        style={{ width: 70 }}
        value={val}
        onChange={setVal}
        onPressEnter={commit}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setEditing(false);
            setVal(bed.bedNumber && bed.bedNumber > 0 ? bed.bedNumber : null);
          }
        }}
      />
    );
  }

  const has = bed.bedNumber !== undefined && bed.bedNumber !== null;
  const isZero = bed.bedNumber === 0;
  const tip = isZero
    ? "床位号为 0，平台实时监护卡片会多显示一个 0；点击修改为正整数"
    : has
      ? `床位号 ${bed.bedNumber}（决定平台实时监护顺序，点击修改）`
      : "未设床位号（点击设置，或使用顶部「实时监护排序」批量重排）";

  return (
    <Tooltip title={tip}>
      <button
        type="button"
        className={`space-bed-no mono${isZero ? " bad" : has ? "" : " unset"}`}
        onClick={() => {
          setVal(bed.bedNumber && bed.bedNumber > 0 ? bed.bedNumber : null);
          setEditing(true);
        }}
      >
        {has ? `#${bed.bedNumber}` : "无号"}
      </button>
    </Tooltip>
  );
}
