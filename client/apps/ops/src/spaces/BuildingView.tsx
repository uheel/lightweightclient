import { Button, Dropdown, Empty } from "antd";
import { AppstoreAddOutlined, DeleteOutlined, MoreOutlined, OrderedListOutlined, PlusOutlined } from "@ant-design/icons";
import type { Building, Floor } from "../api/space";
import { PermButton, usePerm } from "../workspace/Perm";
import EditableText from "./EditableText";
import type { Tally } from "./model";
import { Crumbs, Occupancy } from "./SpaceShared";

/** 第二级：楼栋里的楼层卡片（高层在前） */
export default function BuildingView({
  building,
  floors,
  floorTally,
  onPickList,
  onPickFloor,
  onRename,
  onAddFloors,
  onAddRooms,
  onSortBeds,
  onBatchDelete,
  onDelete,
}: {
  building: Building;
  floors: Floor[];
  floorTally: (f: Floor) => Tally;
  onPickList: () => void;
  onPickFloor: (id: string) => void;
  onRename: (name: string) => Promise<void>;
  onAddFloors: () => void;
  onAddRooms: () => void;
  onSortBeds?: () => void;
  onBatchDelete?: () => void;
  onDelete: () => void;
}) {
  const ts = floors.map(floorTally);
  const sum = (k: "rooms" | "beds") => ts.reduce((n, t) => n + t[k], 0);
  const people = ts.reduce((n, t) => n + t.occupied.length, 0);
  const { allowed: canAddFloor } = usePerm("BASIC_INFO_FLOOR:add");
  const { allowed: canDelBuilding } = usePerm("BASIC_INFO_BUILDING:delete");
  return (
    <div className="space-view">
      <div className="space-head">
        <Crumbs items={[{ label: "楼宇", onClick: onPickList }]} />
        <EditableText key={building.id} value={building.buildingName} onSave={onRename} className="space-title" />
        <span className="muted small">
          {floors.length} 层 · {sum("rooms")} 间 · {sum("beds")} 床 · {people} 人入住
        </span>
        <span className="grow" />
        {onBatchDelete && (
          <PermButton perm={["BASIC_INFO_FLOOR:delete", "BASIC_INFO_ROOM:delete", "BASIC_INFO_BED:delete"]} danger icon={<DeleteOutlined />} onClick={onBatchDelete}>
            批量删除
          </PermButton>
        )}
        {onSortBeds && (
          <PermButton perm="BASIC_INFO_BED:update" icon={<OrderedListOutlined />} onClick={onSortBeds}>
            实时监护排序
          </PermButton>
        )}
        {floors.length > 0 && (
          <PermButton perm="BASIC_INFO_ROOM:add" icon={<AppstoreAddOutlined />} onClick={onAddRooms}>
            批量加房间
          </PermButton>
        )}
        <PermButton perm="BASIC_INFO_FLOOR:add" type="primary" icon={<PlusOutlined />} onClick={onAddFloors}>
          加楼层
        </PermButton>
        <Dropdown menu={{ items: [{ key: "del", label: "删除楼栋", danger: true, disabled: !canDelBuilding, icon: <DeleteOutlined />, onClick: onDelete }] }} trigger={["click"]}>
          <Button icon={<MoreOutlined />} />
        </Dropdown>
      </div>
      <div className="space-scroll">
        {floors.length ? (
          <div className="space-cards floors">
            {[...floors].reverse().map((f, i) => {
              const t = ts[floors.length - 1 - i]!;
              return (
                <button key={f.id} className="space-card floor" onClick={() => onPickFloor(f.id)}>
                  <span className="space-floor-no">{f.floorNumber ?? "–"}</span>
                  <span className="space-card-body">
                    <b>{f.floorName}</b>
                    <span className="muted small">
                      {t.rooms} 间 · {t.beds} 床{t.radars ? ` · ${t.radars} 台雷达` : ""}
                    </span>
                    <Occupancy t={t} />
                  </span>
                </button>
              );
            })}
            {canAddFloor && (
              <button className="space-card floor add" onClick={onAddFloors}>
                <PlusOutlined /> 加楼层
              </button>
            )}
          </div>
        ) : (
          <Empty style={{ marginTop: 80 }} description="这栋楼还没有楼层">
            <PermButton perm="BASIC_INFO_FLOOR:add" type="primary" icon={<PlusOutlined />} onClick={onAddFloors}>
              加楼层
            </PermButton>
          </Empty>
        )}
      </div>
    </div>
  );
}
