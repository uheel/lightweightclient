import { useEffect, useState, type ReactNode } from "react";
import { Button, Dropdown, Empty, InputNumber } from "antd";
import { DeleteOutlined, MoreOutlined, OrderedListOutlined, PlusOutlined } from "@ant-design/icons";
import type { Room } from "../api/room";
import type { BedRow, Building, Floor } from "../api/space";
import { PermButton, usePerm } from "../workspace/Perm";
import EditableText from "./EditableText";
import type { Tally } from "./model";
import { Crumbs, occupied } from "./SpaceShared";

/** 第三级：楼层里的房间格子 + 选中房间的面板 */
export default function FloorView({
  building,
  floor,
  rooms,
  bedsOf,
  radarsOf,
  tally,
  selRoom,
  onPickRoom,
  onPickList,
  onPickBuilding,
  onRename,
  onNumber,
  onAddRooms,
  onSortBeds,
  onBatchDelete,
  onDelete,
  panel,
}: {
  building: Building;
  floor: Floor;
  rooms: Room[];
  bedsOf: (roomId: string) => BedRow[];
  radarsOf: (roomId: string) => number;
  tally: Tally;
  selRoom?: string;
  onPickRoom: (id: string) => void;
  onPickList: () => void;
  onPickBuilding: () => void;
  onRename: (name: string) => Promise<void>;
  onNumber: (n: number) => void;
  onAddRooms: () => void;
  onSortBeds?: () => void;
  onBatchDelete?: () => void;
  onDelete: () => void;
  panel?: ReactNode;
}) {
  const [num, setNum] = useState<number | null>(floor.floorNumber ?? 0);
  useEffect(() => setNum(floor.floorNumber ?? 0), [floor.floorNumber]);
  const commitNum = () => (num === null ? setNum(floor.floorNumber ?? 0) : onNumber(num));
  const { allowed: canAddRoom } = usePerm("BASIC_INFO_ROOM:add");
  const { allowed: canUpdateFloor } = usePerm("BASIC_INFO_FLOOR:update");
  const { allowed: canDelFloor } = usePerm("BASIC_INFO_FLOOR:delete");

  return (
    <div className="space-view">
      <div className="space-head">
        <Crumbs
          items={[
            { label: "楼宇", onClick: onPickList },
            { label: building.buildingName, onClick: onPickBuilding },
          ]}
        />
        <EditableText value={floor.floorName} onSave={onRename} className="space-title" />
        <span className="space-num muted small">
          楼层号
          <InputNumber size="small" min={-5} max={99} disabled={!canUpdateFloor} value={num} onChange={setNum} onBlur={commitNum} onPressEnter={commitNum} style={{ width: 56 }} />
        </span>
        <span className="muted small">
          {tally.rooms} 间 · {tally.beds} 床 · {tally.occupied.length} 人入住
        </span>
        <span className="grow" />
        {onBatchDelete && (
          <PermButton perm={["BASIC_INFO_ROOM:delete", "BASIC_INFO_BED:delete"]} danger icon={<DeleteOutlined />} onClick={onBatchDelete}>
            批量删除
          </PermButton>
        )}
        {onSortBeds && (
          <PermButton perm="BASIC_INFO_BED:update" icon={<OrderedListOutlined />} onClick={onSortBeds}>
            实时监护排序
          </PermButton>
        )}
        <PermButton perm="BASIC_INFO_ROOM:add" type="primary" icon={<PlusOutlined />} onClick={onAddRooms}>
          批量加房间
        </PermButton>
        <Dropdown menu={{ items: [{ key: "del", label: "删除楼层", danger: true, disabled: !canDelFloor, icon: <DeleteOutlined />, onClick: onDelete }] }} trigger={["click"]}>
          <Button icon={<MoreOutlined />} />
        </Dropdown>
      </div>
      <div className="space-body">
        <div className="space-scroll">
          {rooms.length ? (
            <div className="space-grid">
              {rooms.map((r) => {
                const beds = bedsOf(r.id);
                const radars = radarsOf(r.id);
                return (
                  <button key={r.id} className={`space-room${selRoom === r.id ? " on" : ""}`} onClick={() => onPickRoom(r.id)}>
                    <span className="space-room-head">
                      <b>{r.roomName}</b>
                      <span className="muted small">{r.roomWidth && r.roomLong ? `${r.roomWidth}×${r.roomLong} m` : ""}</span>
                    </span>
                    <span className="space-room-beds">
                      {beds.length === 0 && <span className="muted small">没有床位</span>}
                      {beds.slice(0, 6).map((b) => (
                        <span
                          key={b.id}
                          className={`space-bed${occupied(b) ? " on" : ""}`}
                          title={`${b.bedName}${b.bedNumber !== undefined && b.bedNumber !== null ? ` · 床位号 ${b.bedNumber}` : ""}`}
                        >
                          {occupied(b) ? b.realName ?? "已住" : "空"}
                        </span>
                      ))}
                      {beds.length > 6 && <span className="muted small">+{beds.length - 6}</span>}
                    </span>
                    <span className="space-room-foot muted small">{radars ? `${radars} 台雷达` : "无雷达"}</span>
                  </button>
                );
              })}
              {canAddRoom && (
                <button className="space-room add" onClick={onAddRooms}>
                  <PlusOutlined /> 批量加房间
                </button>
              )}
            </div>
          ) : (
            <Empty style={{ marginTop: 80 }} description="这层还没有房间">
              <PermButton perm="BASIC_INFO_ROOM:add" type="primary" icon={<PlusOutlined />} onClick={onAddRooms}>
                批量加房间
              </PermButton>
            </Empty>
          )}
        </div>
        {panel}
      </div>
    </div>
  );
}
