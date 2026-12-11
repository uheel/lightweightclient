import { useState } from "react";
import { Button, Dropdown, Spin } from "antd";
import { AppstoreAddOutlined, DeleteOutlined, HomeOutlined, MoreOutlined, OrderedListOutlined, PictureOutlined, PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import { fileUrl } from "../api/files";
import type { Building } from "../api/space";
import { GuideEmpty } from "../guide/GuideEmpty";
import { ModuleName } from "../workspace/ModuleName";
import { PermButton, usePerm } from "../workspace/Perm";
import type { Tally } from "./model";
import { BuildingArt, Occupancy } from "./SpaceShared";

/** 第一级：楼栋卡片 */
export default function BuildingsView({
  buildings,
  loading,
  total,
  tally,
  onPick,
  onAdd,
  onAddRooms,
  onSortBeds,
  onBatchDelete,
  onRefresh,
  onDelete,
  images,
  uploading,
  onPickImage,
  onRemoveImage,
}: {
  buildings: Building[];
  loading: boolean;
  total: { rooms: number; beds: number };
  tally: (b: Building) => Tally;
  onPick: (id: string) => void;
  onAdd: () => void;
  onAddRooms?: () => void;
  onSortBeds?: () => void;
  onBatchDelete?: () => void;
  onRefresh: () => void;
  onDelete: (b: Building) => void;
  images: Record<string, string>;
  uploading?: string;
  onPickImage: (b: Building) => void;
  onRemoveImage: (b: Building) => void;
}) {
  // 图片被别人在平台文件管理里删掉了（404）：这一页里退回示意图
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const { allowed: canAddBuilding } = usePerm("BASIC_INFO_BUILDING:add");
  const { allowed: canUpdateBuilding } = usePerm("BASIC_INFO_BUILDING:update");
  const { allowed: canDelBuilding } = usePerm("BASIC_INFO_BUILDING:delete");
  return (
    <div className="space-view">
      <div className="space-head">
        <span className="space-title"><ModuleName k="spaces" /></span>
        <span className="muted small">
          {buildings.length} 栋 · {total.rooms} 间 · {total.beds} 床
        </span>
        <span className="grow" />
        <Button type="text" icon={<ReloadOutlined />} onClick={onRefresh} title="刷新" />
        {onBatchDelete && (
          <PermButton perm={["BASIC_INFO_BUILDING:delete", "BASIC_INFO_FLOOR:delete", "BASIC_INFO_ROOM:delete", "BASIC_INFO_BED:delete"]} danger icon={<DeleteOutlined />} onClick={onBatchDelete}>
            批量删除
          </PermButton>
        )}
        {onSortBeds && (
          <PermButton perm="BASIC_INFO_BED:update" icon={<OrderedListOutlined />} onClick={onSortBeds}>
            实时监护排序
          </PermButton>
        )}
        {onAddRooms && (
          <PermButton perm="BASIC_INFO_ROOM:add" icon={<AppstoreAddOutlined />} onClick={onAddRooms}>
            批量加房间
          </PermButton>
        )}
        <PermButton perm="BASIC_INFO_BUILDING:add" type="primary" icon={<PlusOutlined />} onClick={onAdd}>
          新建楼栋
        </PermButton>
      </div>
      <div className="space-scroll">
        {loading && !buildings.length ? (
          <Spin style={{ display: "block", margin: 80 }} />
        ) : buildings.length ? (
          <div className="space-cards">
            {buildings.map((b) => {
              const t = tally(b);
              const img = images[b.id];
              const shown = img && !broken.has(img) ? img : undefined;
              return (
                <div key={b.id} className="space-card" role="button" tabIndex={0} onClick={() => onPick(b.id)} onKeyDown={(e) => e.key === "Enter" && onPick(b.id)}>
                  <div className="space-card-art">
                    {shown ? (
                      <img className="space-card-photo" src={fileUrl(shown, 800)} alt="" draggable={false} onError={() => setBroken((s) => new Set(s).add(shown))} />
                    ) : (
                      <BuildingArt floors={t.floors} />
                    )}
                    {uploading === b.id && <Spin className="space-card-busy" />}
                    <span onClick={(e) => e.stopPropagation()}>
                      <Dropdown
                        menu={{
                          items: [
                            { key: "img", label: img ? "更换图片" : "上传图片", icon: <PictureOutlined />, disabled: !canUpdateBuilding || uploading === b.id, onClick: () => onPickImage(b) },
                            ...(img ? [{ key: "noimg", label: "去掉图片", disabled: !canUpdateBuilding, onClick: () => onRemoveImage(b) }] : []),
                            { type: "divider" as const },
                            { key: "del", label: "删除楼栋", danger: true, disabled: !canDelBuilding, icon: <DeleteOutlined />, onClick: () => onDelete(b) },
                          ],
                        }}
                        trigger={["click"]}
                      >
                        <Button className="space-card-more" size="small" type="text" icon={<MoreOutlined />} />
                      </Dropdown>
                    </span>
                  </div>
                  <div className="space-card-body">
                    <b>{b.buildingName}</b>
                    <span className="muted small">
                      {t.floors} 层 · {t.rooms} 间 · {t.beds} 床{t.radars ? ` · ${t.radars} 台雷达` : ""}
                    </span>
                    <Occupancy t={t} />
                  </div>
                </div>
              );
            })}
            {canAddBuilding && (
              <button className="space-card add" onClick={onAdd}>
                <PlusOutlined /> 新建楼栋
              </button>
            )}
          </div>
        ) : (
          <GuideEmpty
            icon={<HomeOutlined />}
            title="先建一栋楼"
            desc="雷达、床位、长者都挂在房间上。顺序是：新建楼栋 → 批量加楼层 → 批量加房间（支持编号规则、跳过含 4、多规格分组，每间可以带几张床）。"
          >
            <PermButton perm="BASIC_INFO_BUILDING:add" type="primary" icon={<PlusOutlined />} onClick={onAdd}>
              新建楼栋
            </PermButton>
          </GuideEmpty>
        )}
      </div>
    </div>
  );
}
